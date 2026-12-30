"""Backfill history (记录) storage.

Only terminal states land here: kind "linked" (已关联) or "deleted" (已删除).
The list is capped at HISTORY_LIMIT entries; oldest are dropped on append.
"""

import json
import os
import time

from . import engine

HISTORY_LIMIT = 1000


def history_path(ctx):
    name = "history-whisparr.json" if engine.state_mode(ctx) == "whisparr" else "history.json"
    return os.path.join(engine.data_dir(ctx), name)


def load_history(ctx):
    path = history_path(ctx)
    if not os.path.isfile(path):
        return []
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:  # noqa: BLE001 - unreadable history behaves like empty
        engine.log_warn("history unreadable, starting fresh: %s" % e)
        return []
    if isinstance(data, dict):
        data = data.get("items")
    if not isinstance(data, list):
        return []
    return [row for row in data if isinstance(row, dict)]


def save_history(ctx, items):
    path = history_path(ctx)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(items[-HISTORY_LIMIT:], f, ensure_ascii=False, indent=1)
    for attempt in range(6):
        try:
            os.replace(tmp, path)
            return
        except OSError as e:
            if attempt == 5 or getattr(e, "winerror", 0) not in (5, 32):
                raise
            time.sleep(0.05 * (attempt + 1))


_IDENTITY_FIELDS = ("kind", "at", "host", "remoteId", "sceneId", "code")


def _same_entry(left, right):
    for field in _IDENTITY_FIELDS:
        if field == "at":
            try:
                if int(left.get("at") or 0) != int(right.get("at") or 0):
                    return False
            except (TypeError, ValueError):
                if str(left.get("at") or "") != str(right.get("at") or ""):
                    return False
            continue
        if str(left.get(field) or "") != str(right.get(field) or ""):
            return False
    return True


def remove_history(ctx, entry):
    """Remove the first history entry matching the given identity fields."""
    items = load_history(ctx)
    for index, row in enumerate(items):
        if _same_entry(row, entry):
            removed = items.pop(index)
            save_history(ctx, items)
            return removed
    return None


def deleted_scene_ids(ctx):
    """已删除记录对应的本地场景 id：自动导入据此跳过，避免删完又导回来。"""
    out = set()
    for row in load_history(ctx):
        if row.get("kind") != "deleted":
            continue
        sid = str(row.get("sceneId") or "")
        if sid:
            out.add(sid)
    return out


def remove_deleted_scenes(ctx, scene_ids):
    """移除指定本地场景的已删除记录，返回移除条数。"""
    wanted = {str(sid) for sid in scene_ids if sid}
    if not wanted:
        return 0
    items = load_history(ctx)
    kept = [
        row
        for row in items
        if not (row.get("kind") == "deleted" and str(row.get("sceneId") or "") in wanted)
    ]
    removed = len(items) - len(kept)
    if removed:
        save_history(ctx, kept)
    return removed


def relock_path(ctx):
    name = "relock-whisparr.json" if engine.state_mode(ctx) == "whisparr" else "relock.json"
    return os.path.join(engine.data_dir(ctx), name)


def load_relock(ctx):
    path = relock_path(ctx)
    if not os.path.isfile(path):
        return set()
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except Exception as e:  # noqa: BLE001 - unreadable markers behave like empty
        engine.log_warn("relock unreadable, starting fresh: %s" % e)
        return set()
    if isinstance(data, dict):
        data = data.get("ids")
    if not isinstance(data, list):
        return set()
    return {str(sid) for sid in data if str(sid)}


def save_relock(ctx, scene_ids):
    path = relock_path(ctx)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"ids": sorted({str(sid) for sid in scene_ids if sid})}, f, ensure_ascii=False)
    for attempt in range(6):
        try:
            os.replace(tmp, path)
            return
        except OSError as e:
            if attempt == 5 or getattr(e, "winerror", 0) not in (5, 32):
                raise
            time.sleep(0.05 * (attempt + 1))


def mark_relock(ctx, scene_id):
    """已删除记录被删除后记下 sceneId：下一次自动导入补回时要加锁。"""
    sid = str(scene_id or "").strip()
    if not sid:
        return
    ids = load_relock(ctx)
    if sid not in ids:
        ids.add(sid)
        save_relock(ctx, ids)


def take_relock(ctx, scene_ids):
    """取走这些场景的待加锁标记，返回命中集合。"""
    wanted = {str(sid) for sid in scene_ids if sid}
    if not wanted:
        return set()
    ids = load_relock(ctx)
    hit = ids & wanted
    if hit:
        save_relock(ctx, ids - hit)
    return hit


def clear_relock(ctx, scene_ids):
    """场景被手动重新导入/订阅时清掉残留的待加锁标记。"""
    take_relock(ctx, scene_ids)


def append_history(ctx, entry):
    """Append one terminal entry; keeps at most HISTORY_LIMIT rows."""
    items = load_history(ctx)
    items.append(entry)
    if len(items) > HISTORY_LIMIT:
        items = items[-HISTORY_LIMIT:]
    save_history(ctx, items)
    return entry


def history_entry(kind, rec_or_snapshot, **extra):
    """Build a history row from a state record or a source snapshot."""
    src = rec_or_snapshot or {}
    now_ms = int(time.time() * 1000)
    entry = {
        "kind": kind,
        "at": now_ms,
        "host": src.get("host") or "",
        "remoteId": src.get("remoteId")
        or (src.get("id") if str(src.get("id") or "").startswith("src:") else ""),
        "sceneId": "" if str(src.get("id") or "").startswith("src:") else str(src.get("id") or ""),
        "code": src.get("code") or "",
        "title": src.get("title") or "",
        "studio": src.get("studio") or "",
        "performers": list(src.get("performers") or []),
        "date": src.get("date") or "",
        "image": src.get("image") or "",
        "links": list(src.get("links") or []),
        "size": int(src.get("size") or 0),
        "resolution": src.get("resolution") or "",
        "release": src.get("release") or ((src.get("chosen") or {}).get("title") or ""),
        "subscribedAt": int(src.get("subscribedAt") or 0),
        "readyAt": int(src.get("readyAt") or 0),
        "linkedAt": 0,
        "deletedFrom": "",
        "torrentRemoved": False,
    }
    if kind == "linked":
        entry["linkedAt"] = now_ms
    entry.update(extra)
    return entry


def deleted_from_status(rec):
    rec = rec or {}
    status = rec.get("status")
    if status == "matched":
        return "待推送"
    if status == "low_confidence":
        return "待判断"
    if status in ("captured", "no_result"):
        return "待搜索"
    if status == "downloaded":
        return "待关联"
    if status in ("pushed", "importing"):
        return "下载中"
    return "待搜索"


def deleted_entry(sid, rec, snap=None, deleted_from="", torrent_removed=False, reason=""):
    """构建已删除记录：rec 带任务状态，snap 带源站快照字段，reason 说明清理原因。"""
    src = rec or {}
    snapshot = snap or src
    extra = {
        "deletedFrom": deleted_from or deleted_from_status(src),
        "torrentRemoved": bool(torrent_removed),
    }
    if reason:
        extra["reason"] = reason
    if not str(sid).startswith("src:"):
        extra["sceneId"] = str(sid)
    entry = history_entry("deleted", src, **extra)
    for field in ("host", "remoteId", "code", "title", "studio", "date", "image"):
        if snapshot.get(field):
            entry[field] = snapshot.get(field)
    if snapshot.get("performers"):
        entry["performers"] = list(snapshot.get("performers"))
    return entry
