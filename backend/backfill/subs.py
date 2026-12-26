"""B-type subscriptions: scenes subscribed from the Discover page.

A B record has no Stash scene. Its key is `src:<host>:<remoteId>` and it lives
in state["scenes"] alongside A records so the engine's search / screening /
push / progress pipeline works unchanged (search_scene treats `src:` ids as a
snapshot). `state["subs"]` keeps the source snapshot for display and resubscribe.

After the download finishes there is no merge: the newly scanned Stash scene is
found by code (or title) and back-filled with the snapshot metadata.
"""

import time

from . import history

SRC_PREFIX = "src:"


def is_src(sid):
    return str(sid or "").startswith(SRC_PREFIX)


def key_for(host, remote_id):
    return "%s%s:%s" % (SRC_PREFIX, str(host or "").strip(), str(remote_id or "").strip())


def _names(value):
    out = []
    for item in value or []:
        if isinstance(item, dict):
            name = str(item.get("name") or "").strip()
        else:
            name = str(item or "").strip()
        if name:
            out.append(name)
    return out


def _links(value):
    out = []
    for item in value or []:
        if isinstance(item, dict):
            url = str(item.get("url") or "").strip()
        else:
            url = str(item or "").strip()
        if url:
            out.append(url)
    return out


def _performer_id_map(value, extra=None):
    out = {}
    for item in value or []:
        if not isinstance(item, dict):
            continue
        name = str(item.get("name") or "").strip()
        pid = str(item.get("id") or item.get("stashId") or item.get("stash_id") or "").strip()
        if name and pid:
            out[name] = pid
    if isinstance(extra, dict):
        for raw_name, raw_id in extra.items():
            name = str(raw_name or "").strip()
            pid = str(raw_id or "").strip()
            if name and pid:
                out[name] = pid
    return out


def normalize_snapshot(item):
    """Accept the shapes the frontend / history entries send."""
    raw = item if isinstance(item, dict) else {}
    host = str(raw.get("host") or raw.get("endpoint") or raw.get("site") or "").strip()
    remote_id = str(
        raw.get("remoteId") or raw.get("remote_id") or raw.get("stash_id") or ""
    ).strip()
    if not host or not remote_id:
        raise RuntimeError("subscribe: host and remoteId are required")
    return {
        "host": host,
        "remoteId": remote_id,
        "code": str(raw.get("code") or "").strip(),
        "title": str(raw.get("title") or "").strip(),
        "studio": str(raw.get("studio") or "").strip(),
        "studioId": str(raw.get("studioId") or raw.get("studio_id") or "").strip(),
        "performers": _names(raw.get("performers")),
        "performerIds": _performer_id_map(raw.get("performers"), raw.get("performerIds")),
        "date": str(raw.get("date") or "").strip(),
        "image": str(raw.get("image") or "").strip(),
        "links": _links(raw.get("links")),
    }


def active_keys(st):
    keys = set()
    for table in ("scenes", "subs"):
        for key in st.get(table) or {}:
            keys.add(str(key))
    return keys


def _bare_host(value):
    raw = str(value or "").strip().lower()
    if raw.startswith(("http://", "https://")):
        raw = raw.split("://", 1)[1]
    host = raw.split("/", 1)[0]
    if host.startswith("www."):
        host = host[4:]
    return host


def _same_source(left, right):
    a, b = _bare_host(left), _bare_host(right)
    if not a or not b:
        return False
    return a == b or a.endswith("." + b) or b.endswith("." + a)


def _scene_refs(rec, snap=None):
    refs = []
    for row in (rec or {}).get("stashIds") or []:
        if not isinstance(row, dict):
            continue
        endpoint = str(row.get("endpoint") or "").strip()
        stash_id = str(row.get("stash_id") or row.get("stashId") or "").strip()
        if endpoint and stash_id:
            refs.append((endpoint, stash_id))
    for source in (rec or {}, snap or {}):
        host = str(source.get("host") or "").strip()
        remote_id = str(source.get("remoteId") or "").strip()
        if host and remote_id and (host, remote_id) not in refs:
            refs.append((host, remote_id))
        for row in source.get("stash_ids") or []:
            if not isinstance(row, dict):
                continue
            endpoint = str(row.get("endpoint") or "").strip()
            stash_id = str(row.get("stash_id") or row.get("stashId") or "").strip()
            if endpoint and stash_id and (endpoint, stash_id) not in refs:
                refs.append((endpoint, stash_id))
    return refs


def _refs_conflict(left_refs, right_refs):
    for left_ep, left_id in left_refs:
        for right_ep, right_id in right_refs:
            if left_id.lower() == right_id.lower() and _same_source(left_ep, right_ep):
                return True
    return False


def _norm_code(rec):
    return str((rec or {}).get("code") or "").strip().lower()


def cleanup_conflicts(ctx, st, new_rec, snap=None, code_dedupe=False):
    """新任务入队前，把同源 + 同 stash_id（或按番号去重开启时同番号）的旧任务移入记录·已删除。"""
    new_refs = _scene_refs(new_rec, snap)
    new_code = _norm_code(new_rec)
    if not new_refs and not (code_dedupe and new_code):
        return []
    new_key = str((new_rec or {}).get("id") or "")
    removed = []
    scenes = st.get("scenes") or {}
    subs_map = st.get("subs") or {}
    for sid in list(scenes.keys()):
        if sid == new_key:
            continue
        rec = scenes.get(sid) or {}
        if rec.get("status") == "imported":
            continue
        sub_snap = subs_map.get(sid) or {}
        same_ref = _refs_conflict(new_refs, _scene_refs(rec, sub_snap))
        same_code = bool(code_dedupe and new_code and _norm_code(rec) == new_code)
        if not same_ref and not same_code:
            continue
        reason = "同源同 ID" if same_ref else "同番号去重"
        entry = history.deleted_entry(
            sid, rec, sub_snap or rec, deleted_from=history.deleted_from_status(rec),
            reason=reason,
        )
        history.append_history(ctx, entry)
        try:
            from . import engine
            engine.drop_scene_torrents(ctx, rec)
        except Exception:  # noqa: BLE001 - 清理本地种子失败不影响记录迁移
            pass
        scenes.pop(sid, None)
        subs_map.pop(sid, None)
        removed.append(sid)
    return removed


def subscribe(ctx, st, items, code_dedupe=False):
    """Queue B-type subscriptions. Returns {added, skipped} lists."""
    added, skipped = [], []
    now = int(time.time())
    for item in items or []:
        snap = normalize_snapshot(item)
        key = key_for(snap["host"], snap["remoteId"])
        if key in st.get("scenes", {}) or key in st.get("subs", {}):
            skipped.append({"key": key, "reason": "already"})
            continue
        rec = {
            "id": key,
            "src": "B",
            "host": snap["host"],
            "remoteId": snap["remoteId"],
            "code": snap["code"],
            "title": snap["title"],
            "studio": snap["studio"],
            "studioId": snap["studioId"],
            "performers": snap["performers"],
            "performerIds": snap["performerIds"],
            "date": snap["date"],
            "image": snap["image"],
            "links": snap["links"],
            "status": "captured",
            "subscribedAt": now,
        }
        cleanup_conflicts(ctx, st, rec, snap, code_dedupe=code_dedupe)
        st.setdefault("scenes", {})[key] = rec
        st.setdefault("subs", {})[key] = dict(snap, key=key, subscribedAt=now)
        added.append(key)
    return {"added": added, "skipped": skipped}


def _norm_ep(endpoint):
    return str(endpoint or "").strip().rstrip("/").lower()


def _host_of(endpoint):
    raw = _norm_ep(endpoint)
    if "://" in raw:
        raw = raw.split("://", 1)[1]
    if raw.endswith("/graphql"):
        raw = raw[: -len("/graphql")]
    return raw.split("/")[0]


def _source_endpoint(ctx, host):
    raw = str(host or "").strip()
    if raw.lower().startswith(("http://", "https://")):
        return raw
    want = _host_of(raw)
    if want.startswith("www."):
        want = want[4:]
    if not want:
        return ""
    try:
        data = ctx.gql("{configuration{general{stashBoxes{endpoint}}}}")
        boxes = ((data.get("configuration") or {}).get("general") or {}).get("stashBoxes") or []
    except Exception:  # noqa: BLE001 - older Stash / query error: leave unlinked
        boxes = []
    for box in boxes:
        ep = str((box or {}).get("endpoint") or "").strip()
        got = _host_of(ep)
        if got.startswith("www."):
            got = got[4:]
        if got and (got == want or got.endswith("." + want) or want.endswith("." + got)):
            return ep
    return ""


def _clean_links(rows):
    out, seen = [], set()
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        ep = str(row.get("endpoint") or "").strip()
        sid = str(row.get("stash_id") or row.get("stashId") or "").strip()
        if not ep or not sid:
            continue
        key = (_norm_ep(ep), sid)
        if key in seen:
            continue
        seen.add(key)
        out.append({"endpoint": ep, "stash_id": sid})
    return out


def _merge_link(rows, endpoint, stash_id):
    links = _clean_links(rows)
    ep = str(endpoint or "").strip()
    sid = str(stash_id or "").strip()
    if not ep or not sid:
        return links
    key = (_norm_ep(ep), sid)
    if not any((_norm_ep(x["endpoint"]), x["stash_id"]) == key for x in links):
        links.append({"endpoint": ep, "stash_id": sid})
    return links


def _find_scene(ctx, snap):
    """Find the newly scanned Stash scene for a finished B download."""
    code = snap.get("code") or ""
    title = snap.get("title") or ""
    queries = []
    if code:
        queries.append(("code", {"code": {"value": code, "modifier": "EQUALS"}}))
    if title:
        queries.append(("title", {"title": {"value": title, "modifier": "EQUALS"}}))
    for _kind, scene_filter in queries:
        try:
            data = ctx.gql(
                """
                query($f: SceneFilterType) {
                  findScenes(scene_filter: $f, filter: {per_page: 10}) {
                    scenes {
                      id title code date
                      stash_ids { endpoint stash_id }
                      files { id }
                    }
                  }
                }""",
                {"f": scene_filter},
            )
        except Exception:  # noqa: BLE001 - filter shape varies across Stash versions
            continue
        rows = ((data.get("findScenes") or {}).get("scenes")) or []
        for row in rows:
            if row.get("files"):
                return row
    return None


def _link_input(endpoint, remote_id):
    if not endpoint or not remote_id:
        return []
    return [{"endpoint": endpoint, "stash_id": str(remote_id)}]


def _ensure_studio(ctx, name, endpoint="", remote_id=""):
    if not name:
        return ""
    try:
        data = ctx.gql(
            "query($f: StudioFilterType){findStudios(studio_filter:$f, filter:{per_page:1})"
            "{studios{id stash_ids{endpoint stash_id}}}}",
            {"f": {"name": {"value": name, "modifier": "EQUALS"}}},
        )
    except Exception:  # noqa: BLE001 - older Stash without stash_ids field
        data = ctx.gql(
            "query($f: StudioFilterType){findStudios(studio_filter:$f, filter:{per_page:1}){studios{id}}}",
            {"f": {"name": {"value": name, "modifier": "EQUALS"}}},
        )
    rows = ((data.get("findStudios") or {}).get("studios")) or []
    if rows:
        sid = str(rows[0].get("id") or "")
        if sid and endpoint and remote_id:
            links = _merge_link(rows[0].get("stash_ids"), endpoint, remote_id)
            try:
                ctx.gql(
                    "mutation($input: StudioUpdateInput!){studioUpdate(input:$input){id}}",
                    {"input": {"id": sid, "stash_ids": links}},
                )
            except Exception:  # noqa: BLE001 - keep the matched studio usable
                pass
        return sid
    inp = {"name": name}
    links = _link_input(endpoint, remote_id)
    if links:
        inp["stash_ids"] = links
    try:
        made = ctx.gql(
            "mutation($input: StudioCreateInput!){studioCreate(input:$input){id}}",
            {"input": inp},
        )
        return str(((made.get("studioCreate") or {}).get("id")) or "")
    except Exception:  # noqa: BLE001
        return ""


def _ensure_performers(ctx, names, ids_by_name=None, endpoint=""):
    ids = []
    ids_by_name = ids_by_name or {}
    for name in names or []:
        if not name:
            continue
        try:
            data = ctx.gql(
                "query($f: PerformerFilterType){findPerformers(performer_filter:$f, filter:{per_page:1})"
                "{performers{id stash_ids{endpoint stash_id}}}}",
                {"f": {"name": {"value": name, "modifier": "EQUALS"}}},
            )
        except Exception:  # noqa: BLE001 - older Stash without stash_ids field
            data = ctx.gql(
                "query($f: PerformerFilterType){findPerformers(performer_filter:$f, filter:{per_page:1})"
                "{performers{id}}}",
                {"f": {"name": {"value": name, "modifier": "EQUALS"}}},
            )
        rows = ((data.get("findPerformers") or {}).get("performers")) or []
        source_id = str(ids_by_name.get(name) or "").strip()
        if rows:
            pid = str(rows[0].get("id") or "")
            if pid and endpoint and source_id:
                links = _merge_link(rows[0].get("stash_ids"), endpoint, source_id)
                try:
                    ctx.gql(
                        "mutation($input: PerformerUpdateInput!){performerUpdate(input:$input){id}}",
                        {"input": {"id": pid, "stash_ids": links}},
                    )
                except Exception:  # noqa: BLE001 - keep the matched performer usable
                    pass
            if pid:
                ids.append(pid)
            continue
        inp = {"name": name}
        links = _link_input(endpoint, source_id)
        if links:
            inp["stash_ids"] = links
        try:
            made = ctx.gql(
                "mutation($input: PerformerCreateInput!){performerCreate(input:$input){id}}",
                {"input": inp},
            )
            pid = str(((made.get("performerCreate") or {}).get("id")) or "")
            if pid:
                ids.append(pid)
        except Exception:  # noqa: BLE001
            pass
    return [pid for pid in ids if pid]


def _backfill_metadata(ctx, scene_id, snap, endpoint=""):
    """Copy snapshot fields onto the scanned scene and return the input used."""
    inp = {}
    if snap.get("title"):
        inp["title"] = snap["title"]
    if snap.get("date"):
        inp["date"] = snap["date"]
    if snap.get("code"):
        inp["code"] = snap["code"]
    studio_id = _ensure_studio(
        ctx,
        snap.get("studio") or "",
        endpoint=endpoint,
        remote_id=snap.get("studioId") or "",
    )
    if studio_id:
        inp["studio_id"] = studio_id
    performer_ids = _ensure_performers(
        ctx,
        snap.get("performers") or [],
        snap.get("performerIds") or {},
        endpoint=endpoint,
    )
    if performer_ids:
        inp["performer_ids"] = performer_ids
    urls = [u for u in (snap.get("links") or []) if u.startswith("http")]
    if urls:
        inp["urls"] = [{"url": u} for u in urls]
    if endpoint and snap.get("remoteId"):
        links = None
        try:
            cur = ctx.gql(
                "query($id: ID!){findScene(id:$id){stash_ids{endpoint stash_id}}}",
                {"id": str(scene_id)},
            )
            existing = ((cur.get("findScene") or {}).get("stash_ids")) or []
            links = _merge_link(existing, endpoint, snap.get("remoteId") or "")
        except Exception:  # noqa: BLE001 - keep existing links untouched on lookup failure
            links = None
        if links:
            inp["stash_ids"] = links
    if inp:
        inp["id"] = str(scene_id)
        ctx.gql(
            "mutation($input: SceneUpdateInput!){sceneUpdate(input:$input){id}}", {"input": inp}
        )
    return inp


def link_ready(ctx, st, sid):
    """EXTRA_LINK hook: link one finished B download to its new Stash scene."""
    rec = st.get("scenes", {}).get(sid) or {}
    if not rec:
        return {"ok": False, "pending": True}
    if rec.get("status") != "downloaded":
        return {"ok": False, "pending": True}
    snap = st.get("subs", {}).get(sid) or rec
    found = _find_scene(ctx, snap)
    if not found:
        return {"ok": False, "pending": True}
    new_id = str(found.get("id") or "")
    endpoint = _source_endpoint(ctx, snap.get("host") or rec.get("host") or "")
    _backfill_metadata(ctx, new_id, snap, endpoint=endpoint)
    entry = history.history_entry(
        "linked",
        rec,
        sceneId=new_id,
        host=snap.get("host") or rec.get("host") or "",
        remoteId=snap.get("remoteId") or rec.get("remoteId") or "",
        code=snap.get("code") or rec.get("code") or "",
        title=snap.get("title") or rec.get("title") or "",
        studio=snap.get("studio") or rec.get("studio") or "",
        studioId=snap.get("studioId") or rec.get("studioId") or "",
        performers=list(snap.get("performers") or rec.get("performers") or []),
        performerIds=dict(snap.get("performerIds") or rec.get("performerIds") or {}),
        date=snap.get("date") or rec.get("date") or "",
        image=snap.get("image") or rec.get("image") or "",
        links=list(snap.get("links") or rec.get("links") or []),
        size=int(((rec.get("chosen") or {}).get("size")) or 0),
        resolution=(rec.get("chosen") or {}).get("resolution") or "",
        release=(rec.get("chosen") or {}).get("title") or "",
        readyAt=int(rec.get("readyAt") or 0),
    )
    history.append_history(ctx, entry)
    try:
        from . import link_media

        link_media.on_linked(
            ctx,
            st,
            new_id,
            rec,
            host=snap.get("host") or rec.get("host") or "",
            remote_id=snap.get("remoteId") or rec.get("remoteId") or "",
        )
    except Exception as exc:  # noqa: BLE001 - 媒体任务失败不影响关联结果
        history.engine.log_warn("link_media hook failed (%s): %s" % (new_id, exc))
    st["scenes"].pop(sid, None)
    (st.get("subs") or {}).pop(sid, None)
    return {"ok": True, "sceneId": new_id}
