"""媒体缓存台账：JSON 原子写 + 跨进程锁 + TTL/LRU 清理 + 状态统计。"""
import contextlib
import hashlib
import json
import os
import shutil
import time

PROBE_TTL_MS = 12 * 60 * 60 * 1000
SHORT_TTL_MS = 24 * 60 * 60 * 1000
PERSIST_TTL_MS = 30 * 24 * 60 * 60 * 1000
DAY_MS = 24 * 60 * 60 * 1000
CACHE_TTL_DAYS_MIN = 1
CACHE_TTL_DAYS_MAX = 365
ERROR_TTL_MS = 60 * 60 * 1000
DOWNLOADING_STALE_MS = 10 * 60 * 1000
PREFETCH_TTL_MS = 12 * 60 * 60 * 1000
LOCK_TIMEOUT_S = 8.0
LOCK_POLL_S = 0.05
MAX_SHOTS = 30
MAX_TRAILER_BYTES = 512 * 1024 * 1024
MAX_SHORT_MB = 8192
MAX_PERSIST_MB = 65536

DEFAULT_CONFIG = {
    "persistent": False,
    "shortLimitMb": 512,
    "persistentLimitMb": 4096,
    "cacheTtlDays": 30,
    "prefetchEnabled": False,
    "prefetchDownload": False,
    "prefetchSourceLatest": True,
    "prefetchSourceTrending": True,
    "prefetchSourcePreview": True,
    "prefetchSourceStudios": True,
    "prefetchSourceFollow": True,
    "prefetchLimitLatest": 24,
    "prefetchLimitTrending": 24,
    "prefetchLimitPreview": 24,
    "prefetchLimitStudios": 24,
    "prefetchLimitFollow": 24,
    "followScope": "unread",
    "studioScope": "unread",
    "prefetchIntervalSec": 5,
}


def now_ms():
    return int(time.time() * 1000)


def media_dir(data_dir):
    path = os.path.join(data_dir, "media")
    os.makedirs(path, exist_ok=True)
    return path


def cache_path(data_dir):
    return os.path.join(media_dir(data_dir), "cache.json")


def asset_root(data_dir):
    """下载的预告片 / 剧照文件放在 plugin-data，插件目录只保留可服务的目录链接。"""
    return os.path.join(media_dir(data_dir), "files")


def asset_path(data_dir, rel_path):
    return os.path.join(asset_root(data_dir), rel_path)


def asset_url(rel_path):
    return "/plugin/stashDiscover/assets/cache/media/%s" % rel_path.replace("\\", "/").lstrip("/")


def serve_link_path(plugin_dir):
    return os.path.join(plugin_dir, "assets", "cache", "media")


def _is_dir_link(path):
    if os.path.islink(path):
        return True
    isjunction = getattr(os.path, "isjunction", None)
    return bool(isjunction and isjunction(path))


def _migrate_tree(src, dst):
    for base, _dirs, files in os.walk(src):
        rel = os.path.relpath(base, src)
        out_dir = dst if rel == "." else os.path.join(dst, rel)
        os.makedirs(out_dir, exist_ok=True)
        for name in files:
            source = os.path.join(base, name)
            target = os.path.join(out_dir, name)
            if os.path.exists(target):
                os.remove(source)
            else:
                shutil.move(source, target)


def ensure_serve_link(data_dir, plugin_dir):
    """确保 Stash 静态路由可访问的目录链接指向 plugin-data 下的媒体文件。"""
    target = asset_root(data_dir)
    os.makedirs(target, exist_ok=True)
    if not plugin_dir:
        return target
    link = serve_link_path(plugin_dir)
    if _is_dir_link(link):
        if os.path.realpath(link) == os.path.realpath(target):
            return target
        try:
            if getattr(os.path, "isjunction", lambda _p: False)(link):
                os.rmdir(link)
            else:
                os.unlink(link)
        except OSError:
            try:
                os.rmdir(link)
            except OSError:
                raise
    elif os.path.isdir(link):
        _migrate_tree(link, target)
        shutil.rmtree(link)
    elif os.path.exists(link):
        os.remove(link)
    os.makedirs(os.path.dirname(link), exist_ok=True)
    try:
        if os.name == "nt":
            import _winapi

            _winapi.CreateJunction(target, link)
        else:
            os.symlink(target, link, target_is_directory=True)
    except FileExistsError:
        if _is_dir_link(link) and os.path.realpath(link) == os.path.realpath(target):
            return target
        raise
    return target


def file_id(kind, source_url):
    return hashlib.sha1(("%s:%s" % (kind, source_url)).encode("utf-8")).hexdigest()


def file_name(source_url, ext=".bin"):
    digest = hashlib.sha1(source_url.encode("utf-8")).hexdigest()
    return digest + ext


def link_hash(links):
    rows = []
    for item in links or []:
        url = item.get("url") if isinstance(item, dict) else item
        text = str(url or "").strip()
        if text:
            rows.append(text)
    return hashlib.sha1("\n".join(sorted(rows)).encode("utf-8")).hexdigest()


def normalize_config(raw):
    source = raw if isinstance(raw, dict) else {}
    out = dict(DEFAULT_CONFIG)
    out["persistent"] = source.get("persistent") is True
    try:
        legacy_limit = int(source.get("prefetchLimit", out["prefetchLimitLatest"]))
    except (TypeError, ValueError):
        legacy_limit = out["prefetchLimitLatest"]
    legacy_limit = max(1, min(200, legacy_limit))
    for key, low, high in (
        ("shortLimitMb", 64, MAX_SHORT_MB),
        ("persistentLimitMb", 64, MAX_PERSIST_MB),
        ("cacheTtlDays", CACHE_TTL_DAYS_MIN, CACHE_TTL_DAYS_MAX),
        ("prefetchIntervalSec", 1, 60),
    ):
        try:
            value = int(source.get(key, out[key]))
        except (TypeError, ValueError):
            value = out[key]
        out[key] = max(low, min(high, value))
    for key in (
        "prefetchLimitLatest",
        "prefetchLimitTrending",
        "prefetchLimitPreview",
        "prefetchLimitStudios",
        "prefetchLimitFollow",
    ):
        try:
            value = int(source.get(key, legacy_limit))
        except (TypeError, ValueError):
            value = legacy_limit
        out[key] = max(1, min(200, value))
    out["prefetchEnabled"] = source.get("prefetchEnabled") is True
    out["prefetchDownload"] = source.get("prefetchDownload") is True
    legacy_overview = source.get("prefetchSourceOverview") is not False
    for key in (
        "prefetchSourceLatest",
        "prefetchSourceTrending",
        "prefetchSourcePreview",
        "prefetchSourceStudios",
    ):
        out[key] = source.get(key, legacy_overview) is not False
    out["prefetchSourceFollow"] = source.get("prefetchSourceFollow") is not False
    out["followScope"] = "all" if source.get("followScope") == "all" else "unread"
    out["studioScope"] = (
        source.get("studioScope") if source.get("studioScope") in ("unread", "all", "list") else "unread"
    )
    return out


def empty_state():
    return {
        "version": 1,
        "config": dict(DEFAULT_CONFIG),
        "entries": {},
        "files": {},
        "prefetch": None,
        "prefetchPaused": False,
        "shotJob": None,
    }


def normalize_state(raw):
    if not isinstance(raw, dict):
        return empty_state()
    state = empty_state()
    state["config"] = normalize_config(raw.get("config"))
    entries = raw.get("entries")
    if isinstance(entries, dict):
        state["entries"] = {str(k): v for k, v in entries.items() if isinstance(v, dict)}
    files = raw.get("files")
    if isinstance(files, dict):
        state["files"] = {str(k): v for k, v in files.items() if isinstance(v, dict)}
    prefetch = raw.get("prefetch")
    if isinstance(prefetch, dict):
        prefetch.setdefault("items", [])
        prefetch.setdefault("statuses", {})
        state["prefetch"] = prefetch
    state["prefetchPaused"] = raw.get("prefetchPaused") is True
    shot_job = raw.get("shotJob")
    state["shotJob"] = dict(shot_job) if isinstance(shot_job, dict) else None
    return state


@contextlib.contextmanager
def lock(data_dir):
    """短临界区跨进程锁（fcntl / msvcrt）；失败时降级为无锁。"""
    path = os.path.join(media_dir(data_dir), ".lock")
    fh = None
    fcntl = None
    msvcrt = None
    try:
        import fcntl as _fcntl  # type: ignore
        fcntl = _fcntl
    except ImportError:
        try:
            import msvcrt as _msvcrt  # type: ignore
            msvcrt = _msvcrt
        except ImportError:
            pass
    if fcntl is None and msvcrt is None:
        yield
        return
    try:
        fh = open(path, "a+b")
        if os.fstat(fh.fileno()).st_size == 0:
            fh.write(b"\0")
            fh.flush()
        deadline = time.time() + LOCK_TIMEOUT_S
        while True:
            fh.seek(0)
            try:
                if msvcrt is not None:
                    msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except OSError as exc:
                if time.time() >= deadline:
                    raise ValueError("媒体缓存正在被另一个进程写入，请稍后重试") from exc
                time.sleep(LOCK_POLL_S)
        yield
    finally:
        if fh is not None:
            try:
                fh.seek(0)
                if msvcrt is not None:
                    msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
            try:
                fh.close()
            except OSError:
                pass


def load_state(data_dir):
    path = cache_path(data_dir)
    try:
        with open(path, encoding="utf-8") as handle:
            return normalize_state(json.load(handle))
    except (OSError, ValueError):
        return empty_state()


def save_state(data_dir, state):
    path = cache_path(data_dir)
    tmp = path + ".tmp-%d" % os.getpid()
    text = json.dumps(state, ensure_ascii=False, separators=(",", ":"))
    with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, path)


@contextlib.contextmanager
def edit_state(data_dir):
    with lock(data_dir):
        state = load_state(data_dir)
        yield state
        save_state(data_dir, state)


def _ttl_for_config(cfg, persist=True):
    if persist is False or not cfg["persistent"]:
        return SHORT_TTL_MS
    return int(cfg["cacheTtlDays"]) * DAY_MS


def media_ttl_ms(state, persist=True):
    cfg = normalize_config(state.get("config"))
    return _ttl_for_config(cfg, persist)


def probe_ttl_ms(state, entry=None):
    """探测台账寿命：持久模式跟随文件缓存 TTL，短时模式保持 12h；失败结果最多缓存 12h。"""
    cfg = normalize_config(state.get("config"))
    if not cfg["persistent"]:
        return PROBE_TTL_MS
    ttl = _ttl_for_config(cfg, True)
    if isinstance(entry, dict):
        statuses = (str(entry.get("trailerStatus") or ""), str(entry.get("shotsStatus") or ""))
        if "error" in statuses:
            return min(ttl, PROBE_TTL_MS)
    return ttl


def effective_expiry_ms(state, record):
    """台账记录的实际到期时间：写入时的 expiresAt 与当前模式 TTL 取较小值。"""
    cfg = normalize_config(state.get("config"))
    ttl = _ttl_for_config(cfg)
    fetched = int(record.get("fetchedAt") or 0)
    cap = fetched + ttl if fetched > 0 else 0
    stored = int(record.get("expiresAt") or 0)
    if stored > 0 and cap > 0:
        return min(stored, cap)
    return stored or cap


def _remove_file(data_dir, rel_path):
    if not rel_path:
        return True
    try:
        os.remove(asset_path(data_dir, rel_path))
        return True
    except FileNotFoundError:
        return True
    except OSError:
        # Windows 下正在播放的文件删不掉：保留台账，下次清理再试。
        return False


def clear_all(state, data_dir):
    """删除全部缓存文件、探测台账与预取名单；保留 config 设置。"""
    files = state.get("files") or {}
    removed = 0
    for fid, record in list(files.items()):
        if not isinstance(record, dict):
            files.pop(fid, None)
            continue
        rel_path = str(record.get("relPath") or "")
        if rel_path and not _remove_file(data_dir, rel_path):
            continue
        if rel_path:
            _remove_file(data_dir, rel_path + ".part")
        files.pop(fid, None)
        removed += 1
    state["entries"] = {}
    state["prefetch"] = None
    state["prefetchPaused"] = False
    state["shotJob"] = None
    return {"removed": removed, "freedBytes": 0}


def sweep(state, data_dir, now=None, refresh_action=False):
    """清理过期/失踪/超限文件；持久缓存关闭时 refresh_action 清空预告片缓存。"""
    now = now_ms() if now is None else now
    cfg = normalize_config(state.get("config"))
    ttl = _ttl_for_config(cfg)
    files = state.get("files") or {}
    removed = []
    for fid, record in list(files.items()):
        if not isinstance(record, dict):
            files.pop(fid, None)
            continue
        status = str(record.get("status") or "")
        rel_path = str(record.get("relPath") or "")
        fetched_at = int(record.get("fetchedAt") or 0)
        last_at = int(record.get("lastAccessAt") or fetched_at or 0)
        path = asset_path(data_dir, rel_path) if rel_path else ""
        if status == "ok":
            expired = last_at <= 0 or now - fetched_at >= ttl
            missing = not path or not os.path.exists(path)
            if expired or missing:
                if not missing and not _remove_file(data_dir, rel_path):
                    continue
                files.pop(fid, None)
                removed.append(rel_path)
        elif status == "downloading":
            if now - last_at > DOWNLOADING_STALE_MS:
                _remove_file(data_dir, rel_path + ".part")
                _remove_file(data_dir, rel_path)
                files.pop(fid, None)
        elif status == "error":
            if now - fetched_at > ERROR_TTL_MS:
                files.pop(fid, None)
        else:
            files.pop(fid, None)

    if refresh_action and not cfg["persistent"]:
        for fid, record in list(files.items()):
            if not isinstance(record, dict):
                continue
            if record.get("kind") != "trailer":
                continue
            if record.get("status") == "downloading":
                continue
            rel_path = str(record.get("relPath") or "")
            if not _remove_file(data_dir, rel_path):
                continue
            files.pop(fid, None)
            removed.append(rel_path)

    deleted_paths = {os.path.normpath(p) for p in removed if p}
    if deleted_paths:
        for entry in (state.get("entries") or {}).values():
            if not isinstance(entry, dict):
                continue
            local = entry.get("shotsLocal")
            if isinstance(local, dict):
                for url, rel in list(local.items()):
                    if os.path.normpath(str(rel)) in deleted_paths:
                        local.pop(url, None)

    limit_mb = cfg["persistentLimitMb"] if cfg["persistent"] else cfg["shortLimitMb"]
    limit_bytes = int(limit_mb) * 1024 * 1024
    ok_rows = []
    total = 0
    for fid, record in files.items():
        if isinstance(record, dict) and record.get("status") == "ok":
            size = int(record.get("bytes") or 0)
            total += size
            ok_rows.append((int(record.get("lastAccessAt") or 0), fid, record))
    if total > limit_bytes:
        ok_rows.sort(key=lambda item: item[0])
        for _at, fid, record in ok_rows:
            if total <= limit_bytes:
                break
            rel_path = str(record.get("relPath") or "")
            if not _remove_file(data_dir, rel_path):
                continue
            total -= int(record.get("bytes") or 0)
            files.pop(fid, None)
            removed.append(rel_path)

    entries = state.get("entries") or {}
    for key, entry in list(entries.items()):
        if not isinstance(entry, dict):
            entries.pop(key, None)
            continue
        checked = int(entry.get("checkedAt") or 0)
        if checked <= 0 or now - checked > probe_ttl_ms(state, entry):
            if not entry.get("prefetchKeep"):
                entries.pop(key, None)

    if not cfg["persistent"] or not cfg["prefetchEnabled"]:
        state["prefetch"] = None
        state["prefetchPaused"] = False
    else:
        prefetch = state.get("prefetch")
        if isinstance(prefetch, dict):
            expires = int(prefetch.get("expiresAt") or 0)
            if expires <= 0 or now >= expires:
                state["prefetch"] = None
    if not cfg["persistent"]:
        state["shotJob"] = None

    return {"removed": len(removed), "freedBytes": 0}


def file_bytes(data_dir, record):
    if not isinstance(record, dict):
        return 0
    rel_path = str(record.get("relPath") or "")
    if not rel_path:
        return int(record.get("bytes") or 0)
    try:
        return os.path.getsize(asset_path(data_dir, rel_path))
    except OSError:
        return int(record.get("bytes") or 0)


def stats(state, data_dir):
    cfg = normalize_config(state.get("config"))
    files = state.get("files") or {}
    trailer_count = 0
    trailer_bytes = 0
    shot_count = 0
    shot_bytes = 0
    for record in files.values():
        if not isinstance(record, dict) or record.get("status") != "ok":
            continue
        size = file_bytes(data_dir, record)
        if record.get("kind") == "trailer":
            trailer_count += 1
            trailer_bytes += size
        elif record.get("kind") == "shot":
            shot_count += 1
            shot_bytes += size
    entries = state.get("entries") or {}
    trailer_ok = sum(1 for e in entries.values() if isinstance(e, dict) and e.get("trailerStatus") == "ok")
    shots_ok = sum(1 for e in entries.values() if isinstance(e, dict) and e.get("shotsStatus") == "ok")
    prefetch = state.get("prefetch")
    prefetch_summary = None
    if isinstance(prefetch, dict):
        items = prefetch.get("items") or []
        statuses = prefetch.get("statuses") or {}
        counts = {"ok": 0, "none": 0, "error": 0, "skip": 0}
        for item in items:
            key = str(item.get("key") or "")
            status = str(statuses.get(key) or "")
            if status in counts:
                counts[status] += 1
        done = sum(counts.values())
        current = ""
        for item in items:
            key = str(item.get("key") or "")
            if key not in statuses:
                current = key
                break
        prefetch_summary = {
            "createdAt": prefetch.get("createdAt") or 0,
            "expiresAt": prefetch.get("expiresAt") or 0,
            "total": len(items),
            "done": done,
            "counts": counts,
            "current": current,
            "paused": state.get("prefetchPaused") is True,
        }
    limit_mb = cfg["persistentLimitMb"] if cfg["persistent"] else cfg["shortLimitMb"]
    return {
        "mode": "persistent" if cfg["persistent"] else "short",
        "config": cfg,
        "trailerCount": trailer_count,
        "trailerBytes": trailer_bytes,
        "shotCount": shot_count,
        "shotBytes": shot_bytes,
        "totalBytes": trailer_bytes + shot_bytes,
        "limitBytes": int(limit_mb) * 1024 * 1024,
        "entryCount": len(entries),
        "trailerOkEntries": trailer_ok,
        "shotsOkEntries": shots_ok,
        "prefetch": prefetch_summary,
    }


def prefetch_payload(state):
    prefetch = state.get("prefetch")
    if not isinstance(prefetch, dict):
        return None
    items = []
    statuses = prefetch.get("statuses") or {}
    for item in prefetch.get("items") or []:
        if not isinstance(item, dict):
            continue
        key = str(item.get("key") or "")
        row = dict(item)
        row["status"] = str(statuses.get(key) or "")
        items.append(row)
    return {
        "createdAt": int(prefetch.get("createdAt") or 0),
        "expiresAt": int(prefetch.get("expiresAt") or 0),
        "signature": str(prefetch.get("signature") or ""),
        "items": items,
        # statuses 字典的插入顺序就是预取标记顺序（最近处理的在末尾）
        "markedOrder": [str(key) for key in statuses if str(key)],
        "paused": state.get("prefetchPaused") is True,
    }
