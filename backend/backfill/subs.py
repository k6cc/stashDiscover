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
        "performers": _names(raw.get("performers")),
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


def subscribe(ctx, st, items):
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
            "performers": snap["performers"],
            "date": snap["date"],
            "image": snap["image"],
            "links": snap["links"],
            "status": "captured",
            "subscribedAt": now,
        }
        st.setdefault("scenes", {})[key] = rec
        st.setdefault("subs", {})[key] = dict(snap, key=key, subscribedAt=now)
        added.append(key)
    return {"added": added, "skipped": skipped}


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
                    scenes { id title code date files { id } }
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


def _ensure_studio(ctx, name):
    if not name:
        return ""
    data = ctx.gql(
        "query($f: StudioFilterType){findStudios(studio_filter:$f, filter:{per_page:1}){studios{id}}}",
        {"f": {"name": {"value": name, "modifier": "EQUALS"}}},
    )
    rows = ((data.get("findStudios") or {}).get("studios")) or []
    if rows:
        return str(rows[0].get("id") or "")
    try:
        made = ctx.gql(
            "mutation($input: StudioCreateInput!){studioCreate(input:$input){id}}",
            {"input": {"name": name}},
        )
        return str(((made.get("studioCreate") or {}).get("id")) or "")
    except Exception:  # noqa: BLE001
        return ""


def _ensure_performers(ctx, names):
    ids = []
    for name in names or []:
        if not name:
            continue
        data = ctx.gql(
            "query($f: PerformerFilterType){findPerformers(performer_filter:$f, filter:{per_page:1}){performers{id}}}",
            {"f": {"name": {"value": name, "modifier": "EQUALS"}}},
        )
        rows = ((data.get("findPerformers") or {}).get("performers")) or []
        if rows:
            ids.append(str(rows[0].get("id") or ""))
            continue
        try:
            made = ctx.gql(
                "mutation($input: PerformerCreateInput!){performerCreate(input:$input){id}}",
                {"input": {"name": name}},
            )
            pid = str(((made.get("performerCreate") or {}).get("id")) or "")
            if pid:
                ids.append(pid)
        except Exception:  # noqa: BLE001
            pass
    return [pid for pid in ids if pid]


def _backfill_metadata(ctx, scene_id, snap):
    """Copy snapshot fields onto the scanned scene and return the input used."""
    inp = {}
    if snap.get("title"):
        inp["title"] = snap["title"]
    if snap.get("date"):
        inp["date"] = snap["date"]
    if snap.get("code"):
        inp["code"] = snap["code"]
    studio_id = _ensure_studio(ctx, snap.get("studio") or "")
    if studio_id:
        inp["studio_id"] = studio_id
    performer_ids = _ensure_performers(ctx, snap.get("performers") or [])
    if performer_ids:
        inp["performer_ids"] = performer_ids
    urls = [u for u in (snap.get("links") or []) if u.startswith("http")]
    if urls:
        inp["urls"] = [{"url": u} for u in urls]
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
    _backfill_metadata(ctx, new_id, snap)
    entry = history.history_entry(
        "linked",
        rec,
        sceneId=new_id,
        host=snap.get("host") or rec.get("host") or "",
        remoteId=snap.get("remoteId") or rec.get("remoteId") or "",
        code=snap.get("code") or rec.get("code") or "",
        title=snap.get("title") or rec.get("title") or "",
        studio=snap.get("studio") or rec.get("studio") or "",
        performers=list(snap.get("performers") or rec.get("performers") or []),
        date=snap.get("date") or rec.get("date") or "",
        image=snap.get("image") or rec.get("image") or "",
        links=list(snap.get("links") or rec.get("links") or []),
        size=int(((rec.get("chosen") or {}).get("size")) or 0),
        resolution=(rec.get("chosen") or {}).get("resolution") or "",
        release=(rec.get("chosen") or {}).get("title") or "",
        readyAt=int(rec.get("readyAt") or 0),
    )
    history.append_history(ctx, entry)
    st["scenes"].pop(sid, None)
    (st.get("subs") or {}).pop(sid, None)
    return {"ok": True, "sceneId": new_id}
