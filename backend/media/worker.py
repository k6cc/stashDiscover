"""预取名单的服务端短命 worker：跑完当前名单、暂停或名单失效即退出。"""
import json
import os
import subprocess
import sys
import time

from . import store

PAUSE_GRACE_S = 0.75
WAIT_POLL_S = 0.25
TRAILER_WAIT_ROUNDS = 600
TRAILER_WAIT_S = 1.0


class _WorkerLock:
    """worker 单实例文件锁：拿不到锁说明已有 worker 在跑。"""

    def __init__(self, path):
        self.path = path
        self.fh = None
        self.fcntl = None
        self.msvcrt = None
        try:
            import fcntl as _fcntl  # type: ignore

            self.fcntl = _fcntl
        except ImportError:
            try:
                import msvcrt as _msvcrt  # type: ignore

                self.msvcrt = _msvcrt
            except ImportError:
                pass

    def acquire(self):
        if self.fcntl is None and self.msvcrt is None:  # pragma: no cover - 平台分支
            return True
        fh = open(self.path, "a+b")
        try:
            if os.fstat(fh.fileno()).st_size == 0:
                fh.write(b"\0")
                fh.flush()
            fh.seek(0)
            if self.msvcrt is not None:
                self.msvcrt.locking(fh.fileno(), self.msvcrt.LK_NBLCK, 1)
            else:
                self.fcntl.flock(fh.fileno(), self.fcntl.LOCK_EX | self.fcntl.LOCK_NB)
            self.fh = fh
            return True
        except OSError:
            fh.close()
            return False

    def release(self):
        fh = self.fh
        self.fh = None
        if fh is None:  # pragma: no cover - 平台分支
            return
        try:
            fh.seek(0)
            if self.msvcrt is not None:
                self.msvcrt.locking(fh.fileno(), self.msvcrt.LK_UNLCK, 1)
            else:
                self.fcntl.flock(fh.fileno(), self.fcntl.LOCK_UN)
        except OSError:
            pass
        finally:
            try:
                fh.close()
            except OSError:
                pass


def _lock_path(data_dir):
    return os.path.join(store.media_dir(data_dir), ".prefetch-worker.lock")


def worker_script_path(plugin_dir):
    primary = os.path.join(plugin_dir, "backend", "media_prefetch_worker.py")
    if os.path.isfile(primary):
        return primary
    return os.path.join(plugin_dir, "media_prefetch_worker.py")


def ensure_worker(plugin_dir, data_dir):
    """按需拉起服务端预取 worker；已有实例在跑时不重复启动。"""
    script = worker_script_path(plugin_dir)
    if not os.path.isfile(script):
        return {"started": False, "alive": False, "reason": "worker script missing"}
    probe = _WorkerLock(_lock_path(data_dir))
    if not probe.acquire():
        return {"started": False, "alive": True}
    probe.release()
    payload = json.dumps(
        {"plugin_dir": str(plugin_dir), "data_dir": str(data_dir)},
        ensure_ascii=False,
        separators=(",", ":"),
    )
    kwargs = {
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "cwd": plugin_dir,
        "close_fds": True,
    }
    if os.name == "nt":
        kwargs["creationflags"] = 0x00000008 | 0x08000000
    else:
        kwargs["start_new_session"] = True
    try:
        proc = subprocess.Popen([sys.executable, script, payload], **kwargs)
    except OSError:
        return {"started": False, "alive": False, "reason": "spawn failed"}
    return {"started": True, "alive": True, "pid": proc.pid}


def _ops():
    from . import ops

    return ops


def _load_state(data_dir):
    with store.lock(data_dir):
        return store.load_state(data_dir)


def _prefetch_active(state):
    cfg = store.normalize_config(state.get("config"))
    if not cfg["persistent"] or not cfg["prefetchEnabled"]:
        return None
    prefetch = state.get("prefetch")
    if not isinstance(prefetch, dict):
        return None
    if int(prefetch.get("expiresAt") or 0) <= store.now_ms():
        return None
    return prefetch


def _next_item(prefetch):
    statuses = prefetch.get("statuses") or {}
    for item in prefetch.get("items") or []:
        if not isinstance(item, dict):
            continue
        key = str(item.get("key") or "")
        if key and not str(statuses.get(key) or ""):
            return item
    return None


def has_pending(prefetch):
    return isinstance(prefetch, dict) and _next_item(prefetch) is not None


def _prefetch_options(prefetch):
    options = prefetch.get("options") if isinstance(prefetch.get("options"), dict) else {}
    return {
        "enable_trailer": options.get("enable_trailer") is not False,
        "enable_shots": options.get("enable_shots") is not False,
        "trailer_proxy": str(options.get("trailer_proxy") or "").strip(),
    }


def _ensure_trailer(item, trailer_url, proxy, plugin_dir, data_dir):
    ops = _ops()
    args = {
        "source": str(item.get("source") or ""),
        "scene_id": str(item.get("scene_id") or ""),
        "trailer_url": trailer_url,
        "persist": True,
        "proxy": proxy,
    }
    for _round in range(TRAILER_WAIT_ROUNDS):
        try:
            ensured = ops.media_trailer_ensure(args, plugin_dir, data_dir)
        except Exception:  # noqa: BLE001 - 下载前置检查失败按本条失败处理
            return False
        status = str(ensured.get("status") or "")
        if status == "ok":
            return True
        if status == "error" or status == "none":
            return False
        if status == "ready":
            try:
                result = ops.trailer_fetch_task(args, plugin_dir, data_dir)
            except Exception:  # noqa: BLE001 - 同步下载失败按本条失败处理
                return False
            return result.get("status") == "ok" or result.get("ok") is True
        time.sleep(TRAILER_WAIT_S)
    return False


def step(plugin_dir, data_dir):
    """处理名单里的下一条待处理条目；返回下一步动作给 `run`。"""
    state = _load_state(data_dir)
    cfg = store.normalize_config(state.get("config"))
    prefetch = _prefetch_active(state)
    if prefetch is None:
        return {"action": "idle"}
    if state.get("prefetchPaused") is True:
        return {"action": "paused"}
    item = _next_item(prefetch)
    if item is None:
        return {"action": "idle"}
    key = str(item.get("key") or "")
    options = _prefetch_options(prefetch)
    enable_trailer = options["enable_trailer"]
    enable_shots = options["enable_shots"]
    trailer_proxy = options["trailer_proxy"]
    ops = _ops()
    if not enable_trailer and not enable_shots:
        marked = ops.media_prefetch_mark({"key": key, "status": "skip"}, plugin_dir, data_dir)
        if not marked.get("ok"):
            return {"action": "idle"}
        return {"action": "continue", "key": key, "status": "skip", "cached": True, "wait_ms": 0}

    cached = False
    try:
        probe = ops.media_probe(
            {
                "source": str(item.get("source") or ""),
                "scene_id": str(item.get("scene_id") or ""),
                "links": item.get("links") or [],
                "enable_trailer": enable_trailer,
                "enable_shots": enable_shots,
                "persist": True,
                "prefetch": True,
                "proxy": trailer_proxy if enable_trailer else "",
            },
            plugin_dir,
            data_dir,
        )
        cached = probe.get("cached") is True
        trailer_status = str(probe.get("trailerStatus") or "")
        shots_status = str(probe.get("shotsStatus") or "")
        trailer_ok = enable_trailer and trailer_status == "ok"
        shots_ok = enable_shots and shots_status == "ok"
        had_error = (enable_trailer and trailer_status == "error") or (
            enable_shots and shots_status == "error"
        )
        if cfg["prefetchDownload"] and trailer_ok:
            trailer_url = str(probe.get("trailerUrl") or "")
            if trailer_url and not _ensure_trailer(
                item, trailer_url, trailer_proxy, plugin_dir, data_dir
            ):
                had_error = True
        status = "error" if had_error else ("ok" if trailer_ok or shots_ok else "none")
    except Exception:  # noqa: BLE001 - 单条探测异常标记失败，继续后续条目
        status = "error"
        cached = False

    marked = ops.media_prefetch_mark({"key": key, "status": status}, plugin_dir, data_dir)
    if not marked.get("ok"):
        return {"action": "idle"}
    prefetch_stats = (marked.get("stats") or {}).get("prefetch") or {}
    total = int(prefetch_stats.get("total") or 0)
    done = int(prefetch_stats.get("done") or 0)
    has_more = done < total
    wait_ms = 0
    if not cached and has_more:
        wait_ms = max(1, int(cfg["prefetchIntervalSec"])) * 1000
    return {
        "action": "wait" if wait_ms > 0 else "continue",
        "key": key,
        "status": status,
        "cached": cached,
        "wait_ms": wait_ms,
    }


def _should_stop(data_dir):
    state = _load_state(data_dir)
    if state.get("prefetchPaused") is True:
        return True
    prefetch = _prefetch_active(state)
    if prefetch is None:
        return True
    return _next_item(prefetch) is None


def _wait_or_stop(data_dir, wait_ms):
    deadline = time.time() + max(0, wait_ms) / 1000.0
    while True:
        remaining = deadline - time.time()
        if remaining <= 0:
            return True
        time.sleep(min(WAIT_POLL_S, remaining))
        if _should_stop(data_dir):
            return False


def _pause_grace(data_dir):
    """暂停后短暂等一拍：期间恢复则复用当前 worker，否则退出。"""
    deadline = time.time() + PAUSE_GRACE_S
    while time.time() < deadline:
        time.sleep(0.15)
        state = _load_state(data_dir)
        if state.get("prefetchPaused") is not True:
            return _prefetch_active(state) is not None
    return False


def run(payload):
    plugin_dir = str(payload.get("plugin_dir") or "")
    data_dir = str(payload.get("data_dir") or "")
    if not plugin_dir or not data_dir:
        return 1
    try:
        store.ensure_serve_link(data_dir, plugin_dir)
    except OSError:
        return 0
    lock = _WorkerLock(_lock_path(data_dir))
    if not lock.acquire():
        return 0
    try:
        while True:
            outcome = step(plugin_dir, data_dir)
            action = outcome.get("action")
            if action == "idle":
                break
            if action == "paused":
                if not _pause_grace(data_dir):
                    break
                continue
            if action == "wait":
                if not _wait_or_stop(data_dir, int(outcome.get("wait_ms") or 0)):
                    continue
    finally:
        lock.release()
    return 0
