"""手动查看场景详情时的剧照后台逐张下载 worker。

每次手动探测生成一个任务代次（gen），新场景会替换状态里的当前任务并拉起自己的短命进程；
旧进程在下一张前检查代次，已过期就退出，不把剩余剧照排在当前场景前面。
"""
import json
import os
import subprocess
import sys
import time

from . import store
from .worker import _WorkerLock

MAX_JOB_LOOPS = store.MAX_SHOTS + 8


def _safe_gen(gen):
    text = "".join(ch for ch in str(gen or "") if ch.isalnum() or ch in "-_")
    return text or "gen"


def _lock_path(data_dir, gen):
    return os.path.join(store.media_dir(data_dir), ".shot-worker-%s.lock" % _safe_gen(gen))


def shot_worker_script_path(plugin_dir):
    primary = os.path.join(plugin_dir, "backend", "media_shot_worker.py")
    if os.path.isfile(primary):
        return primary
    return os.path.join(plugin_dir, "media_shot_worker.py")


def ensure_shot_worker(plugin_dir, data_dir, gen):
    """为当前剧照任务代次按需拉起短命 worker；同代次已有进程时不重复启动。"""
    gen = str(gen or "").strip()
    if not gen:
        return {"started": False, "alive": False, "reason": "missing gen"}
    script = shot_worker_script_path(plugin_dir)
    if not os.path.isfile(script):
        return {"started": False, "alive": False, "reason": "worker script missing"}
    lock = _WorkerLock(_lock_path(data_dir, gen))
    if not lock.acquire():
        return {"started": False, "alive": True}
    lock.release()
    payload = json.dumps(
        {"plugin_dir": str(plugin_dir), "data_dir": str(data_dir), "gen": gen},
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


def _current_job(state, gen):
    job = state.get("shotJob")
    if not isinstance(job, dict):
        return None
    if str(job.get("gen") or "") != gen:
        return None
    return job


def _next_url(state, data_dir, job, now):
    failed = {str(url) for url in job.get("failed") or []}
    for raw in job.get("urls") or []:
        url = str(raw or "").strip()
        if not url or url in failed:
            continue
        if ops_local_ok(state, data_dir, url, now):
            continue
        return url
    return ""


def ops_local_ok(state, data_dir, url, now):
    from . import ops

    return bool(ops._local_shot_rel(state, data_dir, url, now))


def _mark_failed(data_dir, gen, url):
    with store.edit_state(data_dir) as state:
        job = _current_job(state, gen)
        if job is None:
            return
        failed = [str(item) for item in job.get("failed") or []]
        if url not in failed:
            failed.append(url)
        job["failed"] = failed


def _mark_done(data_dir, gen, now):
    with store.edit_state(data_dir) as state:
        job = _current_job(state, gen)
        if job is None:
            return
        job["status"] = "done"
        job["finishedAt"] = now


def _save_download(data_dir, gen, job, url, pair, now):
    from . import ops

    with store.edit_state(data_dir) as state:
        current = _current_job(state, gen)
        if current is None:
            return False
        persist = job.get("persist") is not False
        rel_path = ops._write_shot_file(data_dir, state, url, pair, persist, now)
        if not rel_path:
            failed = [str(item) for item in current.get("failed") or []]
            if url not in failed:
                failed.append(url)
            current["failed"] = failed
            return True
        entry = (state.get("entries") or {}).get(str(current.get("key") or ""))
        if isinstance(entry, dict):
            shots_local = entry.get("shotsLocal")
            if not isinstance(shots_local, dict):
                shots_local = {}
                entry["shotsLocal"] = shots_local
            shots_local[url] = rel_path
        return True


def run(payload):
    data_dir = str(payload.get("data_dir") or "")
    gen = str(payload.get("gen") or "").strip()
    if not data_dir or not gen:
        return 1
    lock = _WorkerLock(_lock_path(data_dir, gen))
    if not lock.acquire():
        return 0
    try:
        from . import ops, rules

        for _ in range(MAX_JOB_LOOPS):
            now = store.now_ms()
            state = store.load_state(data_dir)
            cfg = store.normalize_config(state.get("config"))
            job = _current_job(state, gen)
            if job is None:
                break
            if not cfg["persistent"]:
                with store.edit_state(data_dir) as fresh:
                    if _current_job(fresh, gen) is not None:
                        fresh["shotJob"] = None
                break
            url = _next_url(state, data_dir, job, now)
            if not url:
                _mark_done(data_dir, gen, now)
                break
            # 拉起后任务可能已被新场景替换：下载前再确认一次代次。
            latest = _current_job(store.load_state(data_dir), gen)
            if latest is None:
                break
            policy = rules.shots_policy(url) or {}
            try:
                pair = ops._download_image(url, policy.get("headers") or {})
            except Exception:  # noqa: BLE001
                _mark_failed(data_dir, gen, url)
                continue
            if not _save_download(data_dir, gen, job, url, pair, store.now_ms()):
                break
            # 当前场景可能已经翻走：下一张前会重新检查代次并退出。
            time.sleep(0)
    finally:
        lock.release()
        try:
            os.remove(_lock_path(data_dir, gen))
        except OSError:
            pass
    return 0
