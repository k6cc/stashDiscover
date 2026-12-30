"""Backfill background ticker (daemon worker), started detached by the engine.

Holds daemon.lock (one copy), ticks every DAEMON_INTERVAL seconds, writes a
heartbeat the page reads. Same exit rules as SceneBackfillWorker.py: UI asked
to stop, all automation switches off with nothing in flight for 30 minutes,
or Stash unreachable for five rounds.
"""

import json
import os
import sys
import time
import traceback

_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
if _ROOT not in sys.path:
    sys.path.insert(0, _ROOT)

from backend.backfill import engine as core  # noqa: E402
from backend.backfill import ops as _ops  # noqa: E402,F401  注册源站关联 / 空场景导入钩子

MAX_FAILURES = 5


def log(ctx, msg):
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} {msg}\n"
    try:
        p = os.path.join(core.data_dir(ctx), "worker.log")
        if os.path.isfile(p) and os.path.getsize(p) > 256 * 1024:
            os.replace(p, p + ".1")
        with open(p, "a", encoding="utf-8") as f:
            f.write(line)
    except OSError:
        pass
    print(f"[stashDiscover backfill worker] {msg}", file=sys.stderr, flush=True)


def build_ctx(conn):
    return core.Ctx({"server_connection": conn or {}, "args": {}})


def _stop_requested(ctx, d):
    return core.get_stop(ctx) or (d.get("stopping") and int(d.get("pid") or 0) in (0, os.getpid()))


def main(argv):
    conn = {}
    if len(argv) > 1:
        try:
            conn = json.loads(argv[1])
        except Exception:
            conn = {}
    ctx = build_ctx(conn)
    lock = core.RunLock(core.daemon_lock_path(ctx))
    if not lock.acquire():
        log(ctx, "another worker holds the lock, exiting")
        return
    lock.write_pid(os.getpid())
    log(ctx, f"started pid={os.getpid()} stash={ctx.scheme}://{ctx.host}:{ctx.port}")
    core.set_stop(ctx, False)

    idle_since = 0.0
    failures = 0
    idle_exit = False
    try:
        while True:
            try:
                st = core.load_state(ctx)
                d = st.get("daemon") or {}
                if _stop_requested(ctx, d):
                    log(ctx, "stop requested")
                    break
                ctrl = core.get_control(st)
                busy = any(
                    r.get("status") in ("pushed", "downloaded", "importing")
                    for r in (st.get("scenes") or {}).values()
                )
                idle = (
                    not ctrl["enabled"]
                    or (
                        not any(
                            (
                                ctrl["autoSearch"],
                                ctrl["autoPush"],
                                ctrl["autoImport"],
                                ctrl["autoImportEmpty"],
                            )
                        )
                        and not busy
                        and not core.prefetch_pending(ctx)
                        and not core.link_media_pending(ctx)
                    )
                )
                core.patch_daemon(ctx, {"pid": os.getpid(), "lastTick": int(time.time())})
                ctx.args = {"source": "worker"}
                out = core.do_tick(ctx)
                if (out or {}).get("stopped"):
                    log(ctx, "stop requested during tick")
                    break
                failures = 0
                acts = (out or {}).get("actions") or []
                if acts:
                    log(ctx, "tick: " + ", ".join(acts))
            except Exception as e:  # noqa: BLE001
                failures += 1
                log(ctx, f"tick failed ({failures}/{MAX_FAILURES}): {e}")
                log(ctx, traceback.format_exc()[-800:])
                if failures >= MAX_FAILURES:
                    log(ctx, "Stash unreachable or failing, exiting")
                    break

            if idle:
                if not idle_since:
                    idle_since = time.time()
                elif time.time() - idle_since > core.DAEMON_IDLE_EXIT:
                    log(ctx, "idle with all switches off, exiting")
                    idle_exit = True
                    break
            else:
                idle_since = 0.0

            gap = (
                core.PREFETCH_INTERVAL
                if (core.prefetch_pending(ctx) or core.link_media_pending(ctx))
                else core.DAEMON_INTERVAL
            )
            until = time.time() + gap
            while time.time() < until:
                time.sleep(2)
                try:
                    sd = core.load_state(ctx).get("daemon") or {}
                except Exception:  # noqa: BLE001
                    sd = {}
                if _stop_requested(ctx, sd):
                    break
    finally:
        try:
            d = core.load_state(ctx).get("daemon") or {}
            if int(d.get("pid") or 0) == os.getpid():
                core.patch_daemon(
                    ctx,
                    {"pid": 0, "lastTick": 0, "stoppedAt": int(time.time())},
                    drop=("stopping",),
                )
            if idle_exit:
                core.set_want(ctx, False)
            core.set_stop(ctx, False)
        except Exception as e:  # noqa: BLE001
            log(ctx, "cleanup failed: %s" % e)
        lock.release()


if __name__ == "__main__":
    main(sys.argv)
