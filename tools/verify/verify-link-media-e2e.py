#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""linkMedia 关联后媒体任务端到端验证（离线假数据）。

验什么：
  A 型：补档 `_link_scanned_files` 关联成功 → 写 `ssd_link_media="1"` → 记录进入
        queued → `run_link_media_jobs` 落盘剧照 / 竖版 poster / 横版 fanart →
        metadataScan 一次 → 建图库（poster 设封面）→ 建合集并关联场景 → 状态 done。
  B 型：`subs.link_ready` 关联成功 → 同一队列；预置 12h 媒体缓存后剧照 HTTP 命中 0 次、
        mediaSource=cache，并复用已有同名合集 Group。
  避让：导入真实 JavShotsAuto（存在时）验证 `ssd_link_media="1"` 时 `prepare()` 直接跳过。

跑法：
  python tools/verify/verify-link-media-e2e.py

环境变量：
  JSA_DIR  JavShotsAuto 插件目录；默认取仓库同级的 `../stash-jav-tools/JavShotsAuto`，
           找不到时跳过避让校验并提示，不影响其余断言。

会写数据吗：否。假 GraphQL、假图片源、临时目录全部进程内/ephemeral，
不访问真实 Stash 或外网，不写仓库与用户数据；临时目录退出自动删除。

注意：假 GraphQL 不校验 GraphQL schema 字段；改查询字段（如 `SceneGroup`）后仍需
对真实 Stash 做只读查询 / introspection（见 docs/LESSONS.md）。
"""

import contextlib
import json
import os
import struct
import sys
import tempfile
import threading
import urllib.parse
import zlib
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from backend.backfill import engine, link_media, ops, subs  # noqa: E402
from backend.media import rules as media_rules  # noqa: E402
from backend.media import store as media_store  # noqa: E402


IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".webp")
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def _png_chunk(kind, data):
    return (
        struct.pack(">I", len(data))
        + kind
        + data
        + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    )


def make_png(width, height, min_bytes=24 * 1024):
    """生成最小合法 PNG，尺寸真实、尾部补零凑到 min_bytes 以上。"""
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    row = b"\x00" + b"\x80\x80\x80" * width
    raw = row * height
    body = (
        PNG_MAGIC
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(raw, 9))
        + _png_chunk(b"IEND", b"")
    )
    if len(body) < min_bytes:
        body += b"\x00" * (min_bytes - len(body))
    return body


def norm_path(path):
    return os.path.normpath(str(path or "")).replace("\\", "/").lower()


class GraphQLState:
    """内存版 Stash GraphQL，只覆盖 linkMedia 链路用到的字段与 mutation。"""

    def __init__(self):
        self.lock = threading.Lock()
        self.scenes = {}
        self.files = {}
        self.images = {}
        self.image_by_path = {}
        self.galleries = {}
        self.groups = {}
        self.scans = []
        self.hits = Counter()
        self._img_seq = 0
        self._gal_seq = 0
        self._grp_seq = 0
        self._job_seq = 0

    def add_scene(self, sid, video_path, code, title, file_id=None, **extra):
        file_id = file_id or ("f-" + sid)
        scene = {
            "id": sid,
            "title": title,
            "code": code,
            "details": "",
            "urls": [],
            "date": "2026-01-01",
            "rating100": 80,
            "custom_fields": {},
            "files": [{"id": file_id, "path": video_path}],
            "galleries": [],
            "groups": [],
            "performers": [{"id": "p1"}],
            "studio": {"id": "st1"},
            "tags": [{"id": "t1"}],
            "stash_ids": [],
        }
        scene.update(extra)
        self.scenes[str(sid)] = scene
        self.files[file_id] = {
            "id": file_id,
            "path": video_path,
            "scenes": [{"id": str(sid)}],
        }
        return file_id

    def add_gallery(self, gid, title, code, scene_ids=None):
        self.galleries[gid] = {
            "id": gid,
            "title": title,
            "code": code,
            "cover": None,
            "scenes": [{"id": str(s)} for s in (scene_ids or [])],
            "images": [],
        }

    def add_group(self, gid, name, custom_fields):
        self.groups[gid] = {
            "id": gid,
            "name": name,
            "custom_fields": dict(custom_fields or {}),
        }

    def _scan(self, paths):
        out = []
        for raw in paths or []:
            p = str(raw or "").strip()
            if not p:
                continue
            if os.path.isdir(p):
                for dirpath, _dirs, names in os.walk(p):
                    for name in sorted(names):
                        if os.path.splitext(name)[1].lower() in IMAGE_EXTS:
                            out.append(os.path.join(dirpath, name))
            elif os.path.isfile(p) and os.path.splitext(p)[1].lower() in IMAGE_EXTS:
                out.append(p)
        for path in out:
            norm = norm_path(path)
            if norm in self.image_by_path:
                continue
            self._img_seq += 1
            iid = "img%d" % self._img_seq
            shown = os.path.normpath(path).replace("\\", "/")
            self.images[iid] = {"id": iid, "visual_files": [{"path": shown}]}
            self.image_by_path[norm] = iid

    def handle(self, query, variables):
        q = " ".join(str(query or "").split())
        v = variables or {}
        if "metadataScan" in q:
            paths = v.get("p") or []
            self.scans.append(list(paths))
            self._job_seq += 1
            self._scan(paths)
            return {"metadataScan": "job%d" % self._job_seq}
        if "sceneAssignFile" in q:
            return {"sceneAssignFile": {"id": v.get("sid")}}
        if "sceneMerge" in q:
            return {"sceneMerge": {"id": v.get("dst")}}
        if "galleryCreate" in q:
            payload = v.get("i") or v.get("input") or {}
            self._gal_seq += 1
            gid = "g%d" % self._gal_seq
            self.galleries[gid] = {
                "id": gid,
                "title": str(payload.get("title") or ""),
                "code": str(payload.get("code") or ""),
                "cover": None,
                "scenes": [{"id": str(s)} for s in (payload.get("scene_ids") or [])],
                "images": [],
            }
            return {"galleryCreate": {"id": gid}}
        if "addGalleryImages" in q:
            payload = v.get("i") or v.get("input") or {}
            gal = self.galleries.get(str(payload.get("gallery_id") or ""))
            if gal is not None:
                gal["images"].extend(str(x) for x in (payload.get("image_ids") or []))
            return {"addGalleryImages": True}
        if "setGalleryCover" in q:
            payload = v.get("i") or v.get("input") or {}
            gal = self.galleries.get(str(payload.get("gallery_id") or ""))
            if gal is not None and payload.get("cover_image_id"):
                gal["cover"] = {"id": str(payload.get("cover_image_id"))}
            return {"setGalleryCover": True}
        if "galleryUpdate" in q:
            payload = v.get("i") or v.get("input") or {}
            gal = self.galleries.get(str(payload.get("id") or ""))
            if gal is not None and "scene_ids" in payload:
                gal["scenes"] = [{"id": str(s)} for s in (payload.get("scene_ids") or [])]
            return {"galleryUpdate": {"id": payload.get("id")}}
        if "groupCreate" in q:
            payload = v.get("i") or v.get("input") or {}
            self._grp_seq += 1
            gid = "grp%d" % self._grp_seq
            self.groups[gid] = {
                "id": gid,
                "name": str(payload.get("name") or ""),
                "custom_fields": dict(payload.get("custom_fields") or {}),
            }
            return {"groupCreate": {"id": gid}}
        if "sceneUpdate" in q:
            if "input" in v:
                payload = v.get("input") or {}
            elif "i" in v:
                payload = v.get("i") or {}
            else:
                payload = {"id": v.get("id"), "custom_fields": v.get("v")}
            sid = str(payload.get("id") or "")
            scene = self.scenes.get(sid)
            if scene is not None:
                cf_in = payload.get("custom_fields")
                if isinstance(cf_in, dict):
                    cf = scene.setdefault("custom_fields", {})
                    if isinstance(cf_in.get("full"), dict):
                        scene["custom_fields"] = dict(cf_in["full"])
                        cf = scene["custom_fields"]
                    for key, value in (cf_in.get("partial") or {}).items():
                        cf[str(key)] = value
                    for key in cf_in.get("remove") or []:
                        cf.pop(str(key), None)
                if "groups" in payload:
                    scene["groups"] = [
                        {"group": {"id": str(g.get("group_id"))}, "scene_index": idx}
                        for idx, g in enumerate(payload.get("groups") or [])
                        if isinstance(g, dict) and g.get("group_id") is not None
                    ]
            return {"sceneUpdate": {"id": sid}}
        if "findGalleries" in q:
            flt = v.get("f") or v.get("gallery_filter") or {}
            title = ((flt.get("title") or {}).get("value"))
            code = ((flt.get("code") or {}).get("value"))
            rows = []
            for gal in self.galleries.values():
                if title is not None and gal.get("title") != title:
                    continue
                if code is not None and gal.get("code") != code:
                    continue
                rows.append(
                    {
                        "id": gal["id"],
                        "title": gal.get("title") or "",
                        "cover": gal.get("cover"),
                        "scenes": list(gal.get("scenes") or []),
                    }
                )
            return {"findGalleries": {"galleries": rows}}
        if "findGallery" in q:
            gid = str(v.get("id") or "")
            gal = self.galleries.get(gid)
            return {
                "findGallery": (
                    {
                        "id": gal["id"],
                        "title": gal.get("title") or "",
                        "cover": gal.get("cover"),
                        "scenes": list(gal.get("scenes") or []),
                    }
                    if gal
                    else None
                )
            }
        if "findGroups" in q:
            flt = v.get("f") or v.get("group_filter") or {}
            name = ((flt.get("name") or {}).get("value"))
            rows = []
            for grp in self.groups.values():
                if name is not None and grp.get("name") != name:
                    continue
                rows.append(
                    {
                        "id": grp["id"],
                        "name": grp.get("name") or "",
                        "custom_fields": dict(grp.get("custom_fields") or {}),
                    }
                )
            return {"findGroups": {"groups": rows}}
        if "findImages" in q:
            flt = v.get("f") or v.get("image_filter") or {}
            wanted = norm_path(((flt.get("path") or {}).get("value")) or "")
            rows = []
            for img in self.images.values():
                if not wanted:
                    rows.append(img)
                    continue
                if any(wanted in norm_path(f.get("path")) for f in img.get("visual_files") or []):
                    rows.append(img)
            return {"findImages": {"images": rows}}
        if "findFiles" in q:
            if "ids" in v:
                rows = []
                for fid in v.get("ids") or []:
                    f = self.files.get(str(fid))
                    if f:
                        rows.append(
                            {
                                "id": f["id"],
                                "path": f["path"],
                                "scenes": list(f.get("scenes") or []),
                            }
                        )
                return {"findFiles": {"files": rows}}
            flt = v.get("f") or v.get("file_filter") or {}
            path = ((flt.get("path") or {}).get("value"))
            rows = []
            for f in self.files.values():
                if path is not None and f.get("path") != path:
                    continue
                rows.append({"id": f["id"], "path": f["path"]})
            return {"findFiles": {"files": rows}}
        if "findScenes" in q:
            flt = v.get("f") or v.get("scene_filter") or {}
            code = ((flt.get("code") or {}).get("value"))
            title = ((flt.get("title") or {}).get("value"))
            rows = []
            for scene in self.scenes.values():
                if code is not None and scene.get("code") != code:
                    continue
                if title is not None and scene.get("title") != title:
                    continue
                rows.append(
                    {
                        "id": scene["id"],
                        "title": scene.get("title") or "",
                        "code": scene.get("code") or "",
                        "date": scene.get("date") or "",
                        "stash_ids": list(scene.get("stash_ids") or []),
                        "files": [{"id": scene["files"][0]["id"]}] if scene.get("files") else [],
                    }
                )
            return {"findScenes": {"scenes": rows}}
        if "findScene" in q:
            sid = str(v.get("id") or "")
            return {"findScene": self.scenes.get(sid)}
        if "jobQueue" in q:
            # 真实 Stash 任务结束后会从队列消失；假服务也返回 None，避免轮询等到超时。
            return {"jobQueue": None}
        if "configuration" in q:
            return {"configuration": {"general": {"ffmpegPath": "", "stashBoxes": []}}}
        if "plugins" in q:
            return {"plugins": []}
        raise RuntimeError("unexpected GraphQL query: %s" % q[:240])


class GraphQLHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        state = self.server.gql_state
        try:
            with state.lock:
                data = state.handle(body.get("query"), body.get("variables") or {})
            payload = {"data": data}
        except Exception as exc:  # noqa: BLE001
            payload = {"errors": [{"message": str(exc)}]}
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"mock stash graphql (verify-link-media-e2e)")

    def log_message(self, *_args):
        pass


class ImageState:
    def __init__(self):
        self.lock = threading.Lock()
        self.blobs = {}
        self.hits = Counter()


class ImageHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        state = self.server.image_state
        path = urllib.parse.urlsplit(self.path).path
        with state.lock:
            state.hits[path] += 1
            data = state.blobs.get(path)
        if data is None:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Type", "image/png")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_args):
        pass


@contextlib.contextmanager
def serving():
    gql_state = GraphQLState()
    img_state = ImageState()
    gql_server = ThreadingHTTPServer(("127.0.0.1", 0), GraphQLHandler)
    gql_server.gql_state = gql_state
    gql_server.daemon_threads = True
    img_server = ThreadingHTTPServer(("127.0.0.1", 0), ImageHandler)
    img_server.image_state = img_state
    img_server.daemon_threads = True
    threads = [
        threading.Thread(target=gql_server.serve_forever, daemon=True),
        threading.Thread(target=img_server.serve_forever, daemon=True),
    ]
    for thread in threads:
        thread.start()
    try:
        yield gql_state, img_state, gql_server.server_address[1], img_server.server_address[1]
    finally:
        for server in (gql_server, img_server):
            server.shutdown()
            server.server_close()


def _local_assets(base, prefix):
    return {
        "shots": [base + "/" + prefix + "/shot1.png", base + "/" + prefix + "/shot2.png"],
        "cover": {
            "portrait": [base + "/" + prefix + "/ps.png"],
            "landscape": [base + "/" + prefix + "/pl.png"],
            "candidates": [],
        },
        "series": {},
        "source": "r18",
        "matchedRule": "r18",
        "errors": [],
    }


def _write_file(path, data):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as handle:
        handle.write(data)


def _seed_image_cache(ctx, data_root, scene_remote_id, shots, blobs):
    """预置 12h 媒体缓存：shotsLocal + files 记录 + 本地 PNG 文件。"""
    state = media_store.load_state(data_root)
    now = media_store.now_ms()
    entry = {
        "checkedAt": now,
        "shotsStatus": "ok",
        "shots": list(shots),
        "shotsLocal": {},
    }
    for idx, url in enumerate(shots):
        rel = "shots/%s-%d.png" % (scene_remote_id, idx)
        target = media_store.asset_path(ctx.plugin_dir, rel)
        data = blobs[urllib.parse.urlsplit(url).path]
        _write_file(target, data)
        entry["shotsLocal"][url] = rel
        state["files"][media_store.file_id("shot", url)] = {
            "kind": "shot",
            "status": "ok",
            "relPath": rel,
            "bytes": len(data),
            "fetchedAt": now,
            "expiresAt": now + 24 * 60 * 60 * 1000,
            "lastAccessAt": now,
        }
    state["entries"]["r18|" + scene_remote_id] = entry
    media_store.save_state(data_root, state)


def main():
    with tempfile.TemporaryDirectory(prefix="ssd-link-media-e2e-") as tmp:
        with serving() as (gql, img, gql_port, img_port):
            base = "http://127.0.0.1:%d" % img_port
            a_assets = _local_assets(base, "a")
            b_assets = _local_assets(base, "b")
            a_assets["series"] = {"id": "222464", "name": "系列A"}
            b_assets["series"] = {"id": "series-b", "name": "系列B"}

            for prefix in ("a", "b"):
                blobs = {
                    "/" + prefix + "/shot1.png": make_png(640, 360),
                    "/" + prefix + "/shot2.png": make_png(640, 360),
                    "/" + prefix + "/ps.png": make_png(1032, 1468),
                    "/" + prefix + "/pl.png": make_png(2184, 1468),
                }
                img.blobs.update(blobs)

            def fake_discover(urls):
                text = " ".join(str(u) for u in (urls or [])).lower()
                if "ipx-999" in text or "ipx000999" in text:
                    return dict(b_assets)
                return dict(a_assets)

            backfill_dir = os.path.join(tmp, "plugin-data", "stashDiscover", "backfill")
            plugin_dir = os.path.join(tmp, "plugin", "stashDiscover")
            os.makedirs(backfill_dir, exist_ok=True)
            os.makedirs(plugin_dir, exist_ok=True)
            ctx = engine.Ctx(
                {
                    "server_connection": {
                        "scheme": "http",
                        "host": "127.0.0.1",
                        "port": gql_port,
                    },
                    "args": {},
                }
            )
            ctx.plugin_dir = plugin_dir

            with contextlib.ExitStack() as stack:
                stack.enter_context(mock.patch.object(engine, "data_dir", return_value=backfill_dir))
                stack.enter_context(mock.patch.object(engine, "start_worker", return_value=1234))
                stack.enter_context(
                    mock.patch.object(engine, "daemon_status", return_value={"alive": True})
                )
                stack.enter_context(mock.patch.object(media_rules, "discover", side_effect=fake_discover))
                stack.enter_context(mock.patch.object(link_media.media_rules, "discover", side_effect=fake_discover))

                # ── A 型：下载完成 → 扫描关联 → 媒体任务 ────────────────────
                lib_a = os.path.join(tmp, "libA")
                os.makedirs(lib_a, exist_ok=True)
                video_a = os.path.join(lib_a, "SSIS-084.mp4")
                with open(video_a, "wb") as handle:
                    handle.write(b"video-a")
                gql.add_scene(
                    "old1",
                    video_a,
                    "SSIS-084",
                    "SSIS-084 中文字幕",
                    file_id="f1",
                    urls=["https://r18.dev/videos/vod/movies/detail/-/id=SSIS-084/"],
                )
                st_a = {
                    "control": {"enabled": True, "linkCover": True, "linkShots": True, "linkGallery": True, "linkGroup": True},
                    "daemon": {},
                    "scenes": {
                        "old1": {
                            "id": "old1",
                            "status": "downloaded",
                            "code": "SSIS-084",
                            "title": "SSIS-084 中文字幕",
                            "chosen": {"title": "rel-a", "size": 1024, "resolution": "1080p"},
                        }
                    },
                }
                out_a = engine._link_scanned_files(
                    ctx, st_a, "old1", [video_a], found={video_a: "f1"}
                )
                assert out_a["ok"] and out_a["sceneId"] == "old1", out_a
                assert gql.scenes["old1"]["custom_fields"].get(link_media.LINK_MEDIA_FLAG) == "1"
                rows = ops.do_history(ctx)["items"]
                row_a = next(r for r in rows if r.get("kind") == "linked" and r.get("sceneId") == "old1")
                assert row_a.get("media", {}).get("status") == "queued", row_a

                assert engine.run_link_media_jobs(ctx, st_a) == 1
                info_a = link_media.status_for(ctx, "old1")
                assert info_a["status"] == "done", info_a
                assert info_a["shots"] == {"done": 2, "total": 2}, info_a
                assert info_a["cover"] == "ok" and info_a["gallery"] == "ok", info_a
                assert info_a["group"] == "ok" and info_a["error"] == "", info_a
                item_a = link_media._load(ctx)["items"]["old1"]
                assert item_a.get("mediaSource") == "r18", item_a
                for rel in (
                    os.path.join("extrafanart", "SSIS-084-01.png"),
                    os.path.join("extrafanart", "SSIS-084-02.png"),
                    "SSIS-084-poster.jpg",
                    "SSIS-084-fanart.jpg",
                ):
                    assert os.path.isfile(os.path.join(lib_a, rel)), rel
                assert len(gql.scans) == 1, gql.scans
                assert len(gql.galleries) == 1, gql.galleries
                gal_a = next(iter(gql.galleries.values()))
                assert len(gal_a["images"]) == 4, gal_a["images"]
                poster_id = gql.image_by_path[norm_path(os.path.join(lib_a, "SSIS-084-poster.jpg"))]
                assert gal_a["cover"] == {"id": poster_id}, (gal_a["cover"], poster_id)
                assert gal_a["scenes"] == [{"id": "old1"}], gal_a["scenes"]
                assert len(gql.groups) == 1, gql.groups
                grp_a = next(iter(gql.groups.values()))
                assert grp_a["custom_fields"].get("ssd_series_id") == "222464", grp_a
                assert gql.scenes["old1"]["groups"][0]["group"]["id"] == grp_a["id"]
                assert engine.run_link_media_jobs(ctx, st_a) == 0
                assert not link_media.pending(ctx)
                rows = ops.do_history(ctx)["items"]
                row_a = next(r for r in rows if r.get("kind") == "linked" and r.get("sceneId") == "old1")
                assert row_a["media"]["status"] == "done", row_a
                print("[PASS] A 型：关联 -> 标记 -> 队列 -> 剧照/封面/图库/合集 -> 记录 done")

                # ── B 型：订阅补档关联 + 媒体缓存复用 + 复用已有合集 ─────────
                lib_b = os.path.join(tmp, "libB")
                os.makedirs(lib_b, exist_ok=True)
                video_b = os.path.join(lib_b, "IPX-999.mp4")
                with open(video_b, "wb") as handle:
                    handle.write(b"video-b")
                gql.add_scene(
                    "new_b",
                    video_b,
                    "IPX-999",
                    "IPX-999 title",
                    file_id="f2",
                    urls=["https://example.test/IPX-999"],
                )
                gql.add_group("grpA", "系列B", {"ssd_series_id": "series-b"})
                group_count_before = len(gql.groups)

                b_blobs = {
                    url: img.blobs[urllib.parse.urlsplit(url).path]
                    for url in b_assets["shots"]
                }
                data_root = os.path.dirname(backfill_dir)
                _seed_image_cache(ctx, data_root, "remote-b", b_assets["shots"], img.blobs)

                st_b = {
                    "control": {"enabled": True, "linkCover": True, "linkShots": True, "linkGallery": True, "linkGroup": True},
                    "daemon": {},
                    "scenes": {
                        "dl1": {
                            "id": "dl1",
                            "status": "downloaded",
                            "host": "r18",
                            "remoteId": "remote-b",
                            "code": "IPX-999",
                            "title": "IPX-999 title",
                            "chosen": {"title": "rel-b", "size": 55, "resolution": "720p"},
                        }
                    },
                    "subs": {
                        "dl1": {
                            "host": "r18",
                            "remoteId": "remote-b",
                            "code": "IPX-999",
                            "title": "IPX-999 title",
                            "date": "2026-02-02",
                            "studio": "Studio B",
                            "performers": ["Perf B"],
                            "links": ["https://example.test/IPX-999"],
                        }
                    },
                }
                with (
                    mock.patch.object(
                        subs, "_find_scene", return_value={"id": "new_b", "files": [{"id": "f2"}]}
                    ),
                    mock.patch.object(subs, "_source_endpoint", return_value="https://r18.example/graphql"),
                    mock.patch.object(subs, "_backfill_metadata", return_value={}),
                ):
                    out_b = subs.link_ready(ctx, st_b, "dl1")
                assert out_b.get("ok") and out_b.get("sceneId") == "new_b", out_b
                assert "dl1" not in st_b["scenes"] and "dl1" not in st_b["subs"]
                rows = ops.do_history(ctx)["items"]
                row_b = next(r for r in rows if r.get("kind") == "linked" and r.get("sceneId") == "new_b")
                assert row_b["media"]["status"] == "queued", row_b

                assert engine.run_link_media_jobs(ctx, st_b) == 1
                info_b = link_media.status_for(ctx, "new_b")
                assert info_b["status"] == "done", info_b
                assert info_b["shots"] == {"done": 2, "total": 2}, info_b
                assert info_b["cover"] == "ok" and info_b["gallery"] == "ok", info_b
                assert info_b["group"] == "ok" and info_b["error"] == "", info_b
                item_b = link_media._load(ctx)["items"]["new_b"]
                assert item_b.get("mediaSource") == "cache", item_b
                for url in b_assets["shots"]:
                    path = urllib.parse.urlsplit(url).path
                    assert img.hits[path] == 0, (path, img.hits[path])
                assert os.path.isfile(os.path.join(lib_b, "extrafanart", "IPX-999-01.png"))
                assert os.path.isfile(os.path.join(lib_b, "extrafanart", "IPX-999-02.png"))
                assert os.path.isfile(os.path.join(lib_b, "IPX-999-poster.jpg"))
                assert os.path.isfile(os.path.join(lib_b, "IPX-999-fanart.jpg"))
                with open(os.path.join(lib_b, "extrafanart", "IPX-999-01.png"), "rb") as handle:
                    assert handle.read() == b_blobs[b_assets["shots"][0]]
                assert len(gql.scans) == 2, gql.scans
                assert len(gql.groups) == group_count_before, gql.groups
                assert gql.scenes["new_b"]["groups"][0]["group"]["id"] == "grpA"
                assert len(gql.galleries) == 2, gql.galleries
                gal_b = next(g for g in gql.galleries.values() if g["code"] == "IPX-999")
                poster_b_id = gql.image_by_path[norm_path(os.path.join(lib_b, "IPX-999-poster.jpg"))]
                assert gal_b["cover"] == {"id": poster_b_id}, (gal_b["cover"], poster_b_id)
                assert gal_b["scenes"] == [{"id": "new_b"}], gal_b["scenes"]
                assert engine.run_link_media_jobs(ctx, st_b) == 0
                assert not link_media.pending(ctx)
                rows = ops.do_history(ctx)["items"]
                row_b = next(r for r in rows if r.get("kind") == "linked" and r.get("sceneId") == "new_b")
                assert row_b["media"]["status"] == "done", row_b
                print("[PASS] B 型：link_ready -> 缓存剧照 0 下载 -> 复用 grpA -> 记录 done")

                # ── C：拆分开关（只开海报/剧照中的剧照）+ 自定义文件夹 + 上限 ──
                lib_c = os.path.join(tmp, "libC")
                os.makedirs(lib_c, exist_ok=True)
                video_c = os.path.join(lib_c, "MIDE-001.mp4")
                with open(video_c, "wb") as handle:
                    handle.write(b"video-c")
                gql.add_scene(
                    "old2",
                    video_c,
                    "MIDE-001",
                    "MIDE-001 title",
                    file_id="f3",
                    urls=["https://r18.dev/videos/vod/movies/detail/-/id=MIDE-001/"],
                )
                st_c = {
                    "control": {
                        "enabled": True,
                        "linkCover": False,
                        "linkShots": True,
                        "linkGallery": False,
                        "linkGroup": False,
                        "linkShotDir": "shots-c",
                        "linkShotLimit": 1,
                    },
                    "daemon": {},
                    "scenes": {
                        "old2": {
                            "id": "old2",
                            "status": "downloaded",
                            "code": "MIDE-001",
                            "title": "MIDE-001 title",
                            "chosen": {"title": "rel-c", "size": 1024, "resolution": 1080},
                        }
                    },
                }
                scans_before = len(gql.scans)
                galleries_before = len(gql.galleries)
                groups_before = len(gql.groups)
                out_c = engine._link_scanned_files(
                    ctx, st_c, "old2", [video_c], found={video_c: "f3"}
                )
                assert out_c["ok"] and out_c["sceneId"] == "old2", out_c
                assert gql.scenes["old2"]["custom_fields"].get(link_media.LINK_MEDIA_FLAG) == "1"
                assert engine.run_link_media_jobs(ctx, st_c) == 1
                info_c = link_media.status_for(ctx, "old2")
                assert info_c["status"] == "done", info_c
                assert info_c["shots"] == {"done": 1, "total": 1}, info_c
                assert info_c["cover"] == "" and info_c["gallery"] == "" and info_c["group"] == "", info_c
                assert info_c["options"] == {
                    "cover": False,
                    "shots": True,
                    "gallery": False,
                    "group": False,
                }, info_c
                assert os.path.isfile(os.path.join(lib_c, "shots-c", "MIDE-001-01.png"))
                assert not os.path.exists(os.path.join(lib_c, "shots-c", "MIDE-001-02.png"))
                assert not os.path.exists(os.path.join(lib_c, "extrafanart"))
                assert not os.path.exists(os.path.join(lib_c, "MIDE-001-poster.jpg"))
                assert not os.path.exists(os.path.join(lib_c, "MIDE-001-fanart.jpg"))
                assert len(gql.scans) == scans_before, gql.scans
                assert len(gql.galleries) == galleries_before, gql.galleries
                assert len(gql.groups) == groups_before, gql.groups
                print("[PASS] C 分项：仅剧照 -> 自定义文件夹/上限 1 -> 不碰封面/图库/合集")

                # ── JavShotsAuto 避让标记 ───────────────────────────────────
                jsa_dir = Path(
                    os.environ.get("JSA_DIR")
                    or str(ROOT.parent / "stash-jav-tools" / "JavShotsAuto")
                )
                jsa_file = jsa_dir / "JavShotsAuto.py"
                if jsa_file.is_file():
                    old_path = list(sys.path)
                    sys.path.insert(0, str(jsa_dir))
                    try:
                        import importlib.util

                        spec = importlib.util.spec_from_file_location("jsa_e2e", str(jsa_file))
                        jsa_mod = importlib.util.module_from_spec(spec)
                        spec.loader.exec_module(jsa_mod)
                    finally:
                        sys.path[:] = old_path
                    jsa_state_dir = os.path.join(tmp, "jsa_state")
                    os.makedirs(jsa_state_dir, exist_ok=True)
                    jsa_mod.STATE_DIR = jsa_state_dir
                    jsa_mod.STATE_FILE = os.path.join(jsa_state_dir, "state.json")

                    scene_for_jsa = gql.scenes["old1"]

                    class FakeStash:
                        def plugin_settings(self, _plugin_id):
                            return {}

                        def find_scene(self, scene_id):
                            return dict(scene_for_jsa)

                    jsa = jsa_mod.JavShotsAuto(FakeStash())
                    jsa.load_state()
                    status, reason = jsa.prepare("old1")
                    assert status == jsa_mod.PREP_SKIP, (status, reason)
                    assert reason == "ssd_link_media", (status, reason)
                    print("[PASS] JavShotsAuto：读到 ssd_link_media=1 直接跳过")
                else:
                    print("[SKIP] JavShotsAuto 目录未找到：%s" % jsa_dir)

    print("全部通过：linkMedia A/B 全链路、C 分项/自定义参数、缓存复用、JavShotsAuto 避让")


if __name__ == "__main__":
    main()