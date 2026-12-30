"""Backfill entry points for stashDiscover's runPluginOperation.

The engine (engine.py) is a near-verbatim port of SceneBackfill 1.3.2. This
module is the seam: it resolves the payload into an engine Ctx, dispatches
`backfill_<op>` to engine OPS / 3.0-only handlers, and registers the B-type
link hook.
"""

import json
import os
import time

from . import engine, history, subs

# B 型源站订阅：下载完成后扫新场景并回填元数据（不合并、不写 sb_merge_to）
engine.EXTRA_LINK = subs.link_ready
# 守护进程脚本：start_worker 用 os.path.join(plugin_dir, WORKER_SCRIPT)，
# 给绝对路径即可同时适配源码布局与 dist/backend/backfill 布局。
engine.WORKER_SCRIPT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ticker.py")

# 3.0 新 op（在 ops 这一层处理）；其余 backfill_<op> 透传 engine.OPS
TASKS = ("BackfillTick", "BackfillSearch", "BackfillImport")

# 无文件场景筛选：与 engine.CAPTURE_QUERY 同口径（file_count == 0）
SCAN_QUERY = """
query($n: Int, $p: Int) {
  findScenes(scene_filter: {file_count: {value: 0, modifier: EQUALS}},
             filter: {per_page: $n, page: $p, sort: "created_at", direction: DESC}) {
    count
    scenes {
      id title code details date rating100 organized
      paths { screenshot }
      studio { name }
      performers { name }
      tags { name }
      stash_ids { endpoint stash_id }
    }
  }
}
"""

BY_IDS_QUERY = """
query($ids: [ID!]!) {
  findScenes(ids: $ids, filter: {per_page: -1}) {
    scenes {
      id title code details date rating100 organized
      paths { screenshot }
      studio { name }
      performers { name }
      tags { name }
      stash_ids { endpoint stash_id }
    }
  }
}
"""


def _id_list(value):
    if isinstance(value, list):
        return [str(v) for v in value if str(v).strip()]
    raw = str(value or "").strip()
    if not raw:
        return []
    if raw.startswith("["):
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                return [str(v) for v in parsed if str(v).strip()]
        except ValueError:
            pass
    return [x.strip() for x in raw.split(",") if x.strip()]


def _scene_row(s):
    return {
        "id": str(s.get("id")),
        "code": s.get("code") or "",
        "title": s.get("title") or "",
        "date": s.get("date") or "",
        "details": s.get("details") or "",
        "rating": s.get("rating100") or 0,
        "organized": bool(s.get("organized")),
        "shot": engine.rel_url((s.get("paths") or {}).get("screenshot") or ""),
        "studio": ((s.get("studio") or {}).get("name")) or "",
        "performers": [p.get("name") for p in (s.get("performers") or []) if p.get("name")],
        "tags": [t.get("name") for t in (s.get("tags") or []) if t.get("name")][:12],
        "stashIds": [
            {
                "endpoint": (x.get("endpoint") or "").strip(),
                "stash_id": (x.get("stash_id") or "").strip(),
            }
            for x in (s.get("stash_ids") or [])
            if (x.get("endpoint") or "").strip() and (x.get("stash_id") or "").strip()
        ],
    }


def do_status(ctx):
    st = engine.load_state(ctx)
    ctrl = engine.get_control(st)
    scenes = list((st.get("scenes") or {}).values())
    counts = {
        "push": sum(1 for r in scenes if r.get("status") == "matched"),
        "judge": sum(1 for r in scenes if r.get("status") == "low_confidence"),
        "seek": sum(1 for r in scenes if r.get("status") in ("captured", "no_result")),
        "downloading": sum(1 for r in scenes if r.get("status") == "pushed"),
        "awaitLink": sum(1 for r in scenes if r.get("status") == "downloaded"),
        "subs": len(st.get("subs") or {}),
    }
    warn = any(bool(r.get("importError") or r.get("importFails")) for r in scenes)
    sub_n = counts["push"] or counts["judge"] or counts["seek"]
    dl_n = counts["awaitLink"] or counts["downloading"]
    return {
        "control": ctrl,
        "daemon": engine.daemon_status(st, ctx),
        "pipeline": engine.pipeline_kind(ctx.config()),
        "counts": counts,
        "capsule": {"sub": sub_n, "dl": dl_n, "warn": warn},
    }


def do_list(ctx):
    """订阅 / 下载页的数据源：state 里的全部工作记录 + B 型快照 + 控制项。"""
    st = engine.load_state(ctx)
    recs = []
    for sid, rec in (st.get("scenes") or {}).items():
        row = dict(rec)
        row["id"] = str(rec.get("id") or sid)
        status = row.get("status") or "captured"
        # 与原版 capture_scenes 同口径的派生视图字段：卡片徽章（锁定 / 待搜索 / 已否决 / 无清单）要用
        row["hold"] = bool(rec.get("holdAt"))
        row["reject"] = rec.get("rejected") or None
        row["parkedAt"] = int(rec.get("parkedAt") or rec.get("holdAt") or 0)
        row["nextSearchAt"] = (
            engine.next_search_at(row) if status in ("no_result", "captured") else 0
        )
        row["topup"] = engine._topup_view(rec)
        recs.append(row)
    recs.sort(
        key=lambda r: (int(r.get("searchedAt") or 0), int(r.get("subscribedAt") or 0)), reverse=True
    )
    return {
        "scenes": recs,
        "subs": st.get("subs") or {},
        "control": engine.get_control(st),
        "rules": engine.get_rules(st),
    }


def do_import_scan(ctx):
    st = engine.load_state(ctx)
    page = max(1, int(ctx.arg("page", 1) or 1))
    per_page = min(200, max(1, int(ctx.arg("perPage", 100) or 100)))
    data = ctx.gql(SCAN_QUERY, {"n": per_page, "p": page})
    node = data.get("findScenes") or {}
    active = subs.active_keys(st)
    deleted_ids = history.deleted_scene_ids(ctx)
    rows = []
    for s in node.get("scenes") or []:
        row = _scene_row(s)
        row["subscribed"] = row["id"] in active
        row["deleted"] = not row["subscribed"] and row["id"] in deleted_ids
        rows.append(row)
    return {"total": int(node.get("count") or 0), "page": page, "perPage": per_page, "scenes": rows}


def _code_dedupe(ctx):
    try:
        return bool(engine._as_bool(ctx.config().get("codeDedupe")))
    except Exception:  # noqa: BLE001 - 读不到设置按关闭处理
        return False


def _import_one_scene(ctx, st, s, code_dedupe=False, blocked=None):
    sid = str(s.get("id"))
    if sid in st.get("scenes", {}):
        return False
    if blocked and sid in blocked:
        return False
    now = int(time.time())
    rec = {"id": sid, "status": "captured", "subscribedAt": now, "src": "A"}
    for key in ("code", "title", "date", "details"):
        if s.get(key):
            rec[key] = s[key]
    if s.get("rating100"):
        rec["rating"] = s["rating100"]
    if s.get("organized"):
        rec["organized"] = True
    names = [t.get("name") for t in (s.get("tags") or []) if t.get("name")]
    if names:
        rec["tags"] = names[:12]
    shot = engine.rel_url((s.get("paths") or {}).get("screenshot") or "")
    if shot:
        rec["shot"] = shot
    ids = [
        {
            "endpoint": (x.get("endpoint") or "").strip(),
            "stash_id": (x.get("stash_id") or "").strip(),
        }
        for x in (s.get("stash_ids") or [])
        if (x.get("endpoint") or "").strip() and (x.get("stash_id") or "").strip()
    ]
    if ids:
        rec["stashIds"] = ids
    subs.cleanup_conflicts(ctx, st, rec, None, code_dedupe=code_dedupe)
    st.setdefault("scenes", {})[sid] = rec
    return True


def _sweep_stale_records(ctx, st, seen):
    """轮转核查本地未完成任务：场景已从 Stash 删除或已有文件时归档。"""
    seen = {str(sid) for sid in seen if sid}
    pool = [
        (int(rec.get("chkAt") or 0), sid)
        for sid, rec in (st.get("scenes") or {}).items()
        if sid not in seen
        and rec.get("status") != "imported"
        and not str(sid).startswith("src:")
    ]
    pool.sort()
    pool = pool[: engine.PRUNE_BATCH]
    if not pool:
        return
    ids = [sid for _at, sid in pool]
    try:
        got = ctx.gql(engine.SCENE_FILES_QUERY, {"ids": ids})
    except Exception:  # noqa: BLE001 - 查询异常不清理任何记录
        return
    node = got.get("findScenes") if isinstance(got, dict) else None
    if not isinstance(node, dict):
        return
    have = {str(r.get("id")): bool(r.get("files")) for r in (node.get("scenes") or [])}
    now = int(time.time())
    for _at, sid in pool:
        rec = st["scenes"].get(sid) or {}
        if sid not in have:
            engine._archive_deleted_task(ctx, st, sid, rec, "场景不存在")
            continue
        if not have[sid]:
            rec["chkAt"] = now
            continue
        if rec.get("status") in engine.INFLIGHT_STATUSES:
            rec["chkAt"] = now
            continue
        engine._archive_deleted_task(ctx, st, sid, rec, "已有文件")


def import_empty_scenes(ctx, st, limit=300, full=False):
    """扫描无文件场景并补入订阅（A 型 captured）；full=True 翻页扫全库。"""
    st.setdefault("scenes", {})
    code_dedupe = _code_dedupe(ctx)
    blocked = history.deleted_scene_ids(ctx)
    per_page = 200 if full else max(1, int(limit))
    page = 1
    added = 0
    added_ids = []
    seen = set()
    scanned = 0
    total = 0
    while True:
        data = ctx.gql(SCAN_QUERY, {"n": per_page, "p": page})
        node = data.get("findScenes") or {}
        total = int(node.get("count") or 0)
        rows = node.get("scenes") or []
        if not rows:
            break
        for s in rows:
            scanned += 1
            sid = str(s.get("id"))
            seen.add(sid)
            if _import_one_scene(ctx, st, s, code_dedupe=code_dedupe, blocked=blocked):
                added += 1
                added_ids.append(sid)
        if not full or page * per_page >= total:
            break
        page += 1
    if added_ids:
        for sid in history.take_relock(ctx, added_ids):
            rec = st["scenes"].get(sid)
            if isinstance(rec, dict):
                rec["holdAt"] = int(time.time())
    _sweep_stale_records(ctx, st, seen)
    return added, scanned, total


def do_import_empty(ctx):
    """总控开关开启后的手动刷新：全库分页补齐空场景订阅。"""
    st = engine.load_state(ctx)
    engine.sync_pipeline(ctx, st)
    added, scanned, total = import_empty_scenes(ctx, st, full=True)
    st["lastCapture"] = int(time.time())
    engine.save_state(ctx, st)
    return {"ok": True, "added": added, "scanned": scanned, "total": total}


engine.EXTRA_IMPORT_EMPTY = import_empty_scenes


def do_import_pick(ctx):
    ids = _id_list(ctx.arg("ids"))
    if not ids:
        raise RuntimeError("import: ids is required")
    st = engine.load_state(ctx)
    st.setdefault("scenes", {})
    code_dedupe = _code_dedupe(ctx)
    want = [sid for sid in ids if sid not in st["scenes"]]
    added, skipped = [], [sid for sid in ids if sid in st["scenes"]]
    if want:
        data = ctx.gql(BY_IDS_QUERY, {"ids": want})
        rows = ((data.get("findScenes") or {}).get("scenes")) or []
        for s in rows:
            if _import_one_scene(ctx, st, s, code_dedupe=code_dedupe):
                added.append(str(s.get("id")))
    if added:
        engine.save_state(ctx, st)
    done = added + skipped
    if done:
        history.remove_deleted_scenes(ctx, done)
        history.clear_relock(ctx, done)
    return {"added": added, "skipped": skipped}


def do_subscribe(ctx):
    # 直接读原始 args：Ctx.arg 会把 dict 参数按 {str/int/bool} 展开，快照会丢
    raw = (ctx.args or {}).get("items", "")
    if isinstance(raw, str):
        raw = json.loads(raw) if raw.strip() else []
    if isinstance(raw, dict):
        raw = [raw]
    if not isinstance(raw, list) or not raw:
        raise RuntimeError("subscribe: items is required")
    st = engine.load_state(ctx)
    st.setdefault("scenes", {})
    code_dedupe = _code_dedupe(ctx)
    # A 型条目：只带 sceneId 的库内场景（含「同时保存无文件场景元数据」新建出的场景）
    a_ids = [str(x.get("sceneId") or x.get("id") or "").strip() for x in raw if isinstance(x, dict)]
    a_ids = [sid for sid in a_ids if sid and not str(sid).startswith("src:")]
    a_items = [
        x
        for x in raw
        if isinstance(x, dict) and (x.get("sceneId") or x.get("id")) and not x.get("remoteId")
    ]
    out = {"added": [], "skipped": []}
    if a_items:
        want = [sid for sid in a_ids if sid not in st["scenes"]]
        for sid in a_ids:
            if sid in st["scenes"]:
                out["skipped"].append({"key": sid, "reason": "already"})
        if want:
            data = ctx.gql(BY_IDS_QUERY, {"ids": want})
            for s in ((data.get("findScenes") or {}).get("scenes")) or []:
                if _import_one_scene(ctx, st, s, code_dedupe=code_dedupe):
                    out["added"].append(str(s.get("id")))
    b_items = [x for x in raw if isinstance(x, dict) and x.get("remoteId")]
    if b_items:
        b_out = subs.subscribe(ctx, st, b_items, code_dedupe=code_dedupe)
        out["added"].extend(b_out["added"])
        out["skipped"].extend(b_out["skipped"])
    if out["added"]:
        engine.save_state(ctx, st)
        history.remove_deleted_scenes(
            ctx, [sid for sid in out["added"] if not str(sid).startswith("src:")]
        )
        history.clear_relock(ctx, out["added"])
    return out


def _deleted_from(rec):
    return history.deleted_from_status(rec)


_PAUSED_TORRENT_STATES = ("pauseddl", "pausedup", "stoppeddl", "stoppedup")


def _torrent_paused(info):
    state = str((info or {}).get("state") or "").lower()
    return state in _PAUSED_TORRENT_STATES or "paused" in state or state.startswith("stopped")


def _delete_download_tasks(ctx, rows):
    """按记录只删它自己的下载器任务；返回 {sid: (torrent_removed, bucket_label)}。

    精确按 chosen.hash（Whisparr 按 chosen.movieId）删，不按标签 / 分类批量清理，
    不会碰到其他插件任务。先看下载器里是否还有这个任务：
    - 待关联 / 关联失败 / 任务丢失：不删磁盘文件；
    - 下载中 / 已暂停且任务仍在：连同磁盘文件一起删。
    """
    out = {}
    if not rows:
        return out
    cfg = ctx.config()
    if engine.pipeline_kind(cfg) == "whisparr":
        wsp = None
        for sid, rec in rows:
            status = str(rec.get("status") or "")
            awaiting = status == "downloaded"
            import_failed = bool(rec.get("importError") or rec.get("importFails"))
            label = "关联失败" if import_failed else ("待关联" if awaiting else "下载中")
            mid = int((rec.get("chosen") or {}).get("movieId") or 0)
            if not mid:
                out[sid] = (False, label)
                continue
            if wsp is None:
                try:
                    wsp = engine.Whisparr(cfg)
                    wsp.login()
                except Exception as e:  # noqa: BLE001
                    engine.log_warn("delete whisparr task failed: %s" % engine._safe_text(str(e))[:160])
                    wsp = False
            if not wsp:
                out[sid] = (False, label)
                continue
            delete_files = not awaiting and not import_failed
            try:
                wsp.remove(mid, delete_files=delete_files)
                out[sid] = (True, label)
            except Exception as e:  # noqa: BLE001 - record still goes to history
                engine.log_warn("delete whisparr task failed: %s" % engine._safe_text(str(e))[:160])
                out[sid] = (False, label)
        return out

    hashes = {}
    for sid, rec in rows:
        h = str((rec.get("chosen") or {}).get("hash") or "").lower()
        if h:
            hashes[sid] = h
    dl = None
    infos = {}
    if hashes:
        try:
            dl = engine.make_downloader(cfg)
            dl.login()
            infos = {
                str(t.get("hash") or "").lower(): t
                for t in (dl.info(list(set(hashes.values()))) or [])
            }
        except Exception as e:  # noqa: BLE001 - record still goes to history
            engine.log_warn("delete torrent failed: %s" % engine._safe_text(str(e))[:160])
            dl = None

    for sid, rec in rows:
        status = str(rec.get("status") or "")
        awaiting = status == "downloaded"
        import_failed = bool(rec.get("importError") or rec.get("importFails"))
        base = "关联失败" if import_failed else ("待关联" if awaiting else "下载中")
        h = hashes.get(sid, "")
        if dl is None or not h:
            out[sid] = (False, base)
            continue
        hit = infos.get(h)
        if hit is None:
            # 下载器里已经没有这个任务：插件记录进记录，磁盘文件不动
            out[sid] = (False, base if (awaiting or import_failed) else "任务丢失")
            continue
        delete_files = not awaiting and not import_failed
        bucket = base if (awaiting or import_failed) else ("已暂停" if _torrent_paused(hit) else "下载中")
        try:
            dl.delete(h, delete_files=delete_files)
            engine._drop_tag(dl, sid)
            out[sid] = (True, bucket)
        except Exception as e:  # noqa: BLE001
            engine.log_warn("delete torrent failed: %s" % engine._safe_text(str(e))[:160])
            out[sid] = (False, bucket)
    return out


def do_delete(ctx):
    ids = _id_list(ctx.arg("ids") or ctx.arg("id"))
    if not ids:
        raise RuntimeError("delete: ids is required")
    st = engine.load_state(ctx)
    removed, missing = [], []
    targets = []
    for sid in ids:
        rec = (st.get("scenes") or {}).get(sid)
        if not rec:
            missing.append(sid)
            continue
        targets.append((sid, rec))
    dl_rows = [
        (sid, rec)
        for sid, rec in targets
        if str(rec.get("status") or "") in ("downloaded", "pushed", "importing")
    ]
    dl_results = _delete_download_tasks(ctx, dl_rows)
    for sid, rec in targets:
        torrent_removed, bucket = dl_results.get(sid, (False, ""))
        dead_from = bucket or _deleted_from(rec)
        snap = (st.get("subs") or {}).get(sid) or rec
        entry = history.deleted_entry(
            sid, rec, snap, deleted_from=dead_from, torrent_removed=torrent_removed,
        )
        history.append_history(ctx, entry)
        st["scenes"].pop(sid, None)
        (st.get("subs") or {}).pop(sid, None)
        removed.append(sid)
    if removed:
        engine.save_state(ctx, st)
    return {"ok": True, "removed": removed, "missing": missing}


def do_retry(ctx):
    sid = str(ctx.arg("id") or ctx.arg("sceneId") or "").strip()
    if not sid:
        raise RuntimeError("retry: id is required")
    st = engine.load_state(ctx)
    rec = (st.get("scenes") or {}).get(sid)
    if not rec:
        raise RuntimeError("retry: record not found")
    if rec.get("status") in ("ignored", "parked"):
        rec["status"] = "matched" if rec.get("candidates") else "captured"
    for key in ("importError", "importFails", "nextImportAt", "error", "holdReason", "holdAt"):
        rec.pop(key, None)
    if rec.get("status") == "no_result":
        rec["attempts"] = 0
        rec["searchedAt"] = 0
    engine.save_state(ctx, st)
    return {"ok": True, "status": rec.get("status")}


def do_resubscribe(ctx):
    raw = (ctx.args or {}).get("item", "")
    if isinstance(raw, str):
        raw = json.loads(raw) if raw.strip() else {}
    if not isinstance(raw, dict) or not raw:
        raise RuntimeError("resubscribe: item is required")
    st = engine.load_state(ctx)
    code_dedupe = _code_dedupe(ctx)
    host = str(raw.get("host") or "").strip()
    remote_id = str(raw.get("remoteId") or "").strip()
    scene_id = str(raw.get("sceneId") or "").strip()
    if host and remote_id:
        key = subs.key_for(host, remote_id)
        if key in (st.get("scenes") or {}) or key in (st.get("subs") or {}):
            return {"ok": False, "duplicate": True, "message": "已在订阅中"}
        out = subs.subscribe(ctx, st, [raw], code_dedupe=code_dedupe)
        if out["added"]:
            engine.save_state(ctx, st)
        return {"ok": bool(out["added"]), "added": out["added"], "skipped": out["skipped"]}
    if scene_id:
        if scene_id in (st.get("scenes") or {}):
            return {"ok": False, "duplicate": True, "message": "已在订阅中"}
        data = ctx.gql(BY_IDS_QUERY, {"ids": [scene_id]})
        rows = ((data.get("findScenes") or {}).get("scenes")) or []
        if not rows:
            raise RuntimeError("resubscribe: scene no longer exists")
        added = _import_one_scene(ctx, st, rows[0], code_dedupe=code_dedupe)
        if added:
            engine.save_state(ctx, st)
            history.remove_deleted_scenes(ctx, [scene_id])
            history.clear_relock(ctx, [scene_id])
        return {"ok": added, "added": [scene_id] if added else [], "skipped": []}
    raise RuntimeError("resubscribe: snapshot lacks host/remoteId and sceneId")


def do_capsule(ctx):
    """胶囊轮询：status + history + progress 合并成一次调用，少启 Python。

    胶囊「下载中」按实时下载器进度分桶（下载中/暂停/失败/待关联），
    所以把 progress 一并带上；先跑 _wrap_progress 让 status 读到最新状态。
    """
    progress = _wrap_progress(ctx)
    return {"status": do_status(ctx), "history": do_history(ctx), "progress": progress}


def do_history(ctx):
    items = history.load_history(ctx)
    media = engine.link_media_status_map(ctx)
    if media:
        for row in items:
            if not isinstance(row, dict) or row.get("kind") != "linked":
                continue
            info = media.get(str(row.get("sceneId") or ""))
            if info:
                row["media"] = dict(info)
    items.sort(key=lambda row: int(row.get("at") or 0), reverse=True)
    return {"items": items, "total": len(items)}


def do_history_delete(ctx):
    raw = (ctx.args or {}).get("item", "")
    if isinstance(raw, str):
        raw = json.loads(raw) if raw.strip() else {}
    if not isinstance(raw, dict) or not raw:
        raise RuntimeError("history_delete: item is required")
    removed = history.remove_history(ctx, raw)
    if removed is None:
        raise RuntimeError("history_delete: record not found")
    if removed.get("kind") == "deleted" and removed.get("reason") != "场景不存在":
        sid = str(removed.get("sceneId") or "").strip()
        if sid and not sid.startswith("src:"):
            st = engine.load_state(ctx)
            if engine.get_control(st).get("autoImportEmpty"):
                history.mark_relock(ctx, sid)
    return {"ok": True, "removed": 1}


def do_confirm(ctx):
    # 「确认候选」= 按 push 语义推指定候选（索引缺省 0）
    return engine.do_push(ctx)


def _wrap_progress(ctx):
    out = engine.do_progress(ctx)
    st = engine.load_state(ctx)
    linked = []
    changed = False
    for sid in [
        k
        for k, r in (st.get("scenes") or {}).items()
        if subs.is_src(k) and r.get("status") == "downloaded"
    ]:
        try:
            res = subs.link_ready(ctx, st, sid)
            if res.get("ok"):
                linked.append(sid)
                changed = True
        except Exception as e:  # noqa: BLE001
            engine.log_warn("link failed: %s" % engine._safe_text(str(e))[:160])
    if changed:
        engine.save_state(ctx, st)
    if linked:
        out["linked"] = linked
    return out


def _arg_object(ctx, key):
    raw = (ctx.args or {}).get(key)
    if isinstance(raw, str):
        raw = json.loads(raw) if raw.strip() else {}
    return raw if isinstance(raw, dict) else {}


def _manual_candidate(raw):
    def num(value, default=0):
        try:
            return int(float(value))
        except (TypeError, ValueError):
            return default

    title = str(raw.get("title") or "").strip()
    link = str(raw.get("link") or "").strip()
    magnet = str(raw.get("magnet") or "").strip()
    if engine.is_magnet(link):
        if not magnet:
            magnet = link
        link = ""
    if magnet and not engine.is_magnet(magnet):
        magnet = ""
    if not title:
        raise RuntimeError("push_manual: result title is required")
    if not link and not magnet:
        raise RuntimeError("push_manual: result has no link or magnet")
    size = num(raw.get("size"))
    infohash = engine.magnet_hash(magnet) if magnet else ""
    return {
        "title": title,
        "size": size,
        "link": link,
        "magnet": magnet,
        "infohash": infohash,
        "seeders": num(raw.get("seeders")),
        "leechers": num(raw.get("leechers")),
        "peers": num(raw.get("leechers")),
        "indexer": str(raw.get("indexer") or ""),
        "resolution": engine.candidate_resolution(title),
        "publishDate": str(raw.get("pub_date") or ""),
        "sizeText": str(raw.get("size_human") or ""),
        "score": 0,
    }


def do_push_manual(ctx):
    """Find-resources push: queue a backfill task and push the chosen result."""
    item = _arg_object(ctx, "item")
    result = _arg_object(ctx, "result")
    snap = subs.normalize_snapshot(item)
    cand = _manual_candidate(result)
    st = engine.load_state(ctx)
    if engine.state_mode(ctx) == "whisparr":
        raise RuntimeError(
            engine.t_(ctx, "Whisparr 模式下请用「发送」", "Use Send in Whisparr mode")
        )
    key = subs.key_for(snap["host"], snap["remoteId"])
    scenes = st.setdefault("scenes", {})
    if key in scenes:
        return {
            "ok": False,
            "duplicate": True,
            "message": engine.t_(ctx, "已在订阅中", "Already subscribed"),
            "key": key,
        }
    out = subs.subscribe(ctx, st, [snap], code_dedupe=_code_dedupe(ctx))
    added = out.get("added") or []
    if not added:
        return {
            "ok": False,
            "duplicate": True,
            "message": engine.t_(ctx, "已在订阅中", "Already subscribed"),
            "key": key,
        }
    sid = added[0]
    rec = scenes[sid]
    rec["status"] = "matched"
    rec["candidates"] = [cand]
    rec["manualPush"] = True
    pushed = engine.push_scene(ctx, st, sid, 0, "")
    engine.save_state(ctx, st)
    if not pushed.get("ok", True):
        rejected = rec.get("rejected") or {}
        rules = [str(x) for x in (rejected.get("rules") or []) if str(x)]
        pushed = dict(pushed)
        if rules:
            pushed["message"] = engine.t_(
                ctx, "命中落选规则：" + ", ".join(rules), "Rejected by rule: " + ", ".join(rules)
            )
    pushed["subscribed"] = True
    pushed["key"] = sid
    return pushed


def do_whisparr_send(ctx):
    """Whisparr 模式：发现页直接发送并落一条补档任务记录。"""
    if engine.state_mode(ctx) != "whisparr":
        raise RuntimeError(
            engine.t_(ctx, "仅 Whisparr 模式下支持直接发送", "Direct send is Whisparr mode only")
        )
    raw = _arg_object(ctx, "item")
    sid_arg = str(ctx.arg("sceneId") or "").strip()
    if not raw and not sid_arg:
        raise RuntimeError("whisparr_send: item or sceneId is required")
    st = engine.load_state(ctx)
    scenes = st.setdefault("scenes", {})
    key = ""
    if raw:
        snap = subs.normalize_snapshot(raw)
        key = subs.key_for(snap["host"], snap["remoteId"])
        if key not in scenes:
            out = subs.subscribe(ctx, st, [snap], code_dedupe=_code_dedupe(ctx))
            added = out.get("added") or []
            if added:
                key = added[0]
    else:
        key = sid_arg
        if key not in scenes:
            if key.startswith("src:"):
                raise RuntimeError("whisparr_send: snapshot item is required for src ids")
            data = ctx.gql(BY_IDS_QUERY, {"ids": [key]})
            rows = ((data.get("findScenes") or {}).get("scenes")) or []
            if not rows:
                raise RuntimeError("whisparr_send: scene no longer exists")
            _import_one_scene(ctx, st, rows[0], code_dedupe=_code_dedupe(ctx))
    rec = scenes.get(key)
    if not rec:
        raise RuntimeError("whisparr_send: task could not be created")
    if rec.get("status") in ("pushed", "downloaded", "importing", "imported"):
        engine.save_state(ctx, st)
        return {
            "ok": True,
            "duplicate": True,
            "message": engine.t_(ctx, "已在 Whisparr", "Already in Whisparr"),
            "sceneId": key,
            "key": key,
        }
    try:
        pushed = engine.push_scene(ctx, st, key, 0, "")
    except Exception:
        engine.save_state(ctx, st)
        raise
    engine.save_state(ctx, st)
    out = dict(pushed)
    out.setdefault("ok", True)
    out["sceneId"] = key
    out["key"] = key
    out["subscribed"] = True
    if out.get("ok"):
        out.setdefault("message", engine.t_(ctx, "已发送到 Whisparr", "Sent to Whisparr"))
    return out


HANDLERS = {
    "status": do_status,
    "capsule": do_capsule,
    "list": do_list,
    "import_scan": do_import_scan,
    "import": do_import_pick,
    "import_empty": do_import_empty,
    "subscribe": do_subscribe,
    "push_manual": do_push_manual,
    "whisparr_send": do_whisparr_send,
    "delete": do_delete,
    "retry": do_retry,
    "resubscribe": do_resubscribe,
    "history": do_history,
    "history_delete": do_history_delete,
    "confirm": do_confirm,
}


def _run_task(ctx, task):
    """Scheduled tasks declared in yml (`mode: task`, `task: <name>`)."""
    if task not in TASKS:
        raise RuntimeError("Unknown backfill task: %s" % (task or "(empty)"))
    # 三个 task 都落到引擎同一轮自动化上（自动搜索/推送/关联由 control 开关控制）
    return engine.do_tick(ctx)


def run(payload, version=""):
    """Run one `mode` coming from the entry. Returns a plain dict."""
    frag = payload if isinstance(payload, dict) else {}
    args = frag.get("args") if isinstance(frag.get("args"), dict) else {}
    mode = str(args.get("mode") or "").strip()
    ctx = engine.Ctx(frag)
    if version and not version.startswith("__"):
        engine.PLUGIN_VERSION = version
    if mode == "task":
        return _run_task(ctx, str(args.get("task") or "").strip())
    if mode.startswith("backfill_"):
        op = mode[len("backfill_") :]
        if op in HANDLERS:
            return HANDLERS[op](ctx) or {}
        if op == "progress":
            return _wrap_progress(ctx)
        handler = engine.OPS.get(op)
        if handler is None:
            raise RuntimeError("Unknown backfill mode: %s" % mode)
        return handler(ctx) or {}
    raise RuntimeError("Unknown mode: %s" % mode)
