# -*- coding: utf-8 -*-
"""补档关联后的剧照/封面/合集任务（link_media）单测。"""
import json
import os
import struct
import sys
import tempfile
import time
import unittest
import zlib
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from backend.backfill import engine, history, link_media, ops  # noqa: E402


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
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", ihdr)
        + _png_chunk(b"IDAT", zlib.compress(raw, 9))
        + _png_chunk(b"IEND", b"")
    )
    if len(body) < min_bytes:
        body += b"\x00" * (min_bytes - len(body))
    return body


class LinkMediaTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data_root = os.path.join(self.tmp.name, "plugin-data", "stashDiscover", "backfill")
        os.makedirs(self.data_root, exist_ok=True)
        self.plugin_dir = os.path.join(self.tmp.name, "plugin")
        os.makedirs(self.plugin_dir, exist_ok=True)
        self.ctx = engine.Ctx({"server_connection": {}, "args": {}})
        self.ctx.plugin_dir = self.plugin_dir
        p1 = mock.patch.object(engine, "data_dir", return_value=self.data_root)
        p1.start()
        self.addCleanup(p1.stop)
        p2 = mock.patch.object(engine, "start_worker", return_value=1234)
        p2.start()
        self.addCleanup(p2.stop)

    def scene_dir(self, name="SSIS-084"):
        path = os.path.join(self.tmp.name, "lib", name)
        os.makedirs(path, exist_ok=True)
        return path

    def scene(self, sid="s1", file_path="", **overrides):
        data = {
            "id": sid,
            "title": "SSIS-084 中文字幕",
            "code": "SSIS-084",
            "details": "desc",
            "urls": ["https://r18.dev/videos/vod/movies/detail/-/id=SSIS-084/"],
            "date": "2026-01-01",
            "rating100": 80,
            "files": [{"path": file_path}],
            "galleries": [],
            "groups": [],
            "performers": [{"id": "p1"}],
            "studio": {"id": "st1"},
            "tags": [{"id": "t1"}],
            "stash_ids": [],
            "custom_fields": {},
        }
        data.update(overrides)
        return data


class LinkMediaHookTests(LinkMediaTestBase):
    def test_on_linked_off_by_default_does_nothing(self):
        st = {"control": {}, "daemon": {}}
        self.assertFalse(link_media.on_linked(self.ctx, st, "s1", {}))
        self.assertFalse(link_media.pending(self.ctx))
        self.assertFalse(os.path.isfile(link_media.state_path(self.ctx)))

    def test_on_linked_partial_options_and_gallery_linkage(self):
        calls = []

        def fake_gql(query, variables=None):
            calls.append((query, variables))
            return {"sceneUpdate": {"id": "s1"}}

        self.ctx.gql = fake_gql
        # 图库单独开不算开启（缺海报/剧照）
        only_gallery = {"control": {"enabled": True, "linkGallery": True}, "daemon": {}}
        self.assertFalse(link_media.on_linked(self.ctx, only_gallery, "s1", {}))
        self.assertFalse(calls)

        st = {
            "control": {
                "enabled": True,
                "linkCover": True,
                "linkGallery": True,
                "linkShotDir": "shots",
                "linkShotLimit": 12,
            },
            "daemon": {},
        }
        self.assertTrue(link_media.on_linked(self.ctx, st, "s1", {}))
        info = link_media.status_for(self.ctx, "s1")
        self.assertEqual(info["options"], {"cover": True, "shots": False, "gallery": True, "group": False})
        item = link_media._load(self.ctx)["items"]["s1"]
        self.assertEqual(item["options"]["shotDir"], "shots")
        self.assertEqual(item["options"]["shotLimit"], 12)
        # 任意一个保存开关打开就写 JavShotsAuto 避让标记
        self.assertEqual(len([v for q, v in calls if "custom_fields" in q]), 1)

    def test_on_linked_queues_marker_and_is_idempotent(self):
        calls = []

        def fake_gql(query, variables=None):
            calls.append((query, variables))
            return {"sceneUpdate": {"id": "s1"}}

        self.ctx.gql = fake_gql
        st = {"control": {"enabled": True, "linkCover": True, "linkShots": True, "linkGallery": True, "linkGroup": True}, "daemon": {}}
        self.assertTrue(link_media.on_linked(self.ctx, st, "s1", {"id": "s1"}))
        self.assertTrue(link_media.pending(self.ctx))
        info = link_media.status_for(self.ctx, "s1")
        self.assertEqual(info["status"], "queued")
        self.assertEqual(info["shots"], {"done": 0, "total": 0})
        marker_calls = [v for q, v in calls if "custom_fields" in q]
        self.assertEqual(len(marker_calls), 1)
        self.assertEqual(marker_calls[0]["id"], "s1")
        self.assertEqual(marker_calls[0]["v"], {"partial": {"ssd_link_media": "1"}})
        # 同一场景重复触发不重置已排队任务
        self.assertFalse(link_media.on_linked(self.ctx, st, "s1", {"id": "s1"}))
        self.assertEqual(len([v for q, v in calls if "custom_fields" in q]), 1)

    def test_retry_then_terminal_failed(self):
        st = {"control": {"enabled": True, "linkCover": True, "linkShots": True, "linkGallery": True, "linkGroup": True}, "daemon": {}}
        self.ctx.gql = lambda q, v=None: {"sceneUpdate": {"id": "s1"}}
        link_media.on_linked(self.ctx, st, "s1", {})

        def boom(*_args, **_kwargs):
            raise RuntimeError("stash down")

        with mock.patch.object(link_media, "_process", side_effect=boom):
            for expected_attempt in (1, 2, 3):
                # 跳过退避等待：把 nextAt 拉回当前
                data = link_media._load(self.ctx)
                data["items"]["s1"]["nextAt"] = 0
                link_media._save(self.ctx, data)
                self.assertEqual(link_media.run_jobs(self.ctx, st, None), 1)
                info = link_media.status_for(self.ctx, "s1")
                data = link_media._load(self.ctx)
                self.assertEqual(data["items"]["s1"]["attempts"], expected_attempt)
                if expected_attempt < link_media.MAX_ATTEMPTS:
                    self.assertEqual(info["status"], "queued")
                    self.assertIn("stash down", info["error"])
                    self.assertGreater(data["items"]["s1"]["nextAt"], int(time.time()) - 1)
                else:
                    self.assertEqual(info["status"], "failed")
                    self.assertIn("stash down", info["error"])
        self.assertFalse(link_media.pending(self.ctx))

    def test_stale_running_reclaimed_and_gives_up(self):
        link_media._save(
            self.ctx,
            {
                "version": 1,
                "items": {
                    "s1": {
                        "sceneId": "s1",
                        "status": "running",
                        "attempts": 1,
                        "startedAt": int(time.time()) - link_media.STALE_RUNNING_S - 5,
                        "createdAt": 1,
                    }
                },
            },
        )
        item = link_media._claim_next(self.ctx)
        self.assertEqual(item["sceneId"], "s1")
        self.assertEqual(item["attempts"], 2)
        self.assertEqual(item["status"], "running")
        # 重试已用尽后又卡死 → 直接终态 failed
        data = link_media._load(self.ctx)
        data["items"]["s1"]["status"] = "running"
        data["items"]["s1"]["attempts"] = link_media.MAX_ATTEMPTS
        data["items"]["s1"]["startedAt"] = int(time.time()) - link_media.STALE_RUNNING_S - 5
        link_media._save(self.ctx, data)
        self.assertIsNone(link_media._claim_next(self.ctx))
        self.assertEqual(link_media.status_for(self.ctx, "s1")["status"], "failed")


class LinkMediaProcessTests(LinkMediaTestBase):
    def _fake_gql(self, scene, scene_dir, calls, index_paths):
        def fake_gql(query, variables=None):
            variables = variables or {}
            calls.append((query, variables))
            if "findScene(id: $id)" in query:
                return {"findScene": scene}
            if "findImages" in query:
                images = []
                for idx, path in enumerate(index_paths, start=1):
                    images.append(
                        {
                            "id": "img%d" % idx,
                            "visual_files": [{"path": path.replace("\\", "/")}],
                        }
                    )
                return {"findImages": {"images": images}}
            if "metadataScan" in query:
                return {"metadataScan": "job1"}
            if "jobQueue" in query:
                return {"jobQueue": []}
            if query.strip().startswith("{plugins"):
                return {"plugins": []}
            if "configuration" in query:
                return {"configuration": {"general": {"ffmpegPath": ""}}}
            if "findGalleries" in query:
                return {"findGalleries": {"galleries": []}}
            if "galleryCreate" in query:
                return {"galleryCreate": {"id": "g1"}}
            if "addGalleryImages" in query:
                return {"addGalleryImages": True}
            if "setGalleryCover" in query:
                return {"setGalleryCover": True}
            if "findGroups" in query:
                return {"findGroups": {"groups": []}}
            if "groupCreate" in query:
                return {"groupCreate": {"id": "grp1"}}
            if "sceneUpdate" in query:
                return {"sceneUpdate": {"id": scene["id"]}}
            raise AssertionError("unexpected query: " + query)

        return fake_gql

    def test_process_writes_shots_covers_gallery_and_group(self):
        sdir = self.scene_dir()
        video = os.path.join(sdir, "SSIS-084.mp4")
        with open(video, "wb") as fh:
            fh.write(b"x")
        scene = self.scene(file_path=video)
        calls = []

        # 先决定会落盘哪些文件（用于 findImages 假响应）
        shots = ["https://img.test/1.jpg", "https://img.test/2.jpg"]
        portrait = "https://img.test/ps.jpg"
        landscape = "https://img.test/pl.jpg"
        assets = {
            "shots": shots,
            "cover": {"portrait": [portrait], "landscape": [landscape], "candidates": []},
            "series": {"id": "222464", "name": "系列A"},
        }
        image_map = {
            os.path.join(sdir, "extrafanart", "SSIS-084-01.png"): "shot1",
            os.path.join(sdir, "extrafanart", "SSIS-084-02.png"): "shot2",
            os.path.join(sdir, "SSIS-084-poster.jpg"): "poster1",
            os.path.join(sdir, "SSIS-084-fanart.jpg"): "fanart1",
        }
        image_paths = list(image_map.keys())
        fake_gql = self._fake_gql(scene, sdir, calls, image_paths)
        self.ctx.gql = fake_gql

        blobs = {
            shots[0]: make_png(640, 360),
            shots[1]: make_png(640, 360),
            portrait: make_png(1032, 1468, 8 * 1024),
            landscape: make_png(2184, 1468, 8 * 1024),
        }

        def fake_fetch(url):
            return blobs.get(url)

        item = {"sceneId": "s1", "host": "", "remoteId": "", "attempts": 1}
        with (
            mock.patch.object(link_media, "_resolve_assets", return_value=(assets, "r18", None, [])),
            mock.patch.object(link_media, "_fetch_image", side_effect=fake_fetch),
        ):
            out = link_media._process(self.ctx, item)

        self.assertEqual(out["status"], "done", out)
        self.assertEqual(out["shots"], {"done": 2, "total": 2})
        self.assertEqual(out["cover"], "ok")
        self.assertEqual(out["gallery"], "ok")
        self.assertEqual(out["group"], "ok")
        self.assertEqual(out["error"], "")
        self.assertTrue(os.path.isfile(os.path.join(sdir, "extrafanart", "SSIS-084-01.png")))
        self.assertTrue(os.path.isfile(os.path.join(sdir, "extrafanart", "SSIS-084-02.png")))
        self.assertTrue(os.path.isfile(os.path.join(sdir, "SSIS-084-poster.jpg")))
        self.assertTrue(os.path.isfile(os.path.join(sdir, "SSIS-084-fanart.jpg")))

        create = next(v["i"] for q, v in calls if "galleryCreate" in q)
        self.assertEqual(create["title"], "SSIS-084")
        self.assertEqual(create["code"], "SSIS-084")
        self.assertEqual(create["scene_ids"], ["s1"])
        self.assertEqual(create["studio_id"], "st1")
        self.assertEqual(create["performer_ids"], ["p1"])
        self.assertEqual(create["tag_ids"], ["t1"])
        self.assertEqual(create["urls"], scene["urls"])

        # image_id 顺序与 map 顺序一致（剧照按文件名排，再 poster、fanart）
        add = next(v["i"] for q, v in calls if "addGalleryImages" in q)
        self.assertEqual(add["gallery_id"], "g1")
        self.assertEqual(add["image_ids"], ["img1", "img2", "img3", "img4"])
        cover = next(v["i"] for q, v in calls if "setGalleryCover" in q)
        self.assertEqual(cover, {"gallery_id": "g1", "cover_image_id": "img3"})

        group = next(v["i"] for q, v in calls if "groupCreate" in q)
        self.assertEqual(group["name"], "系列A")
        self.assertEqual(group["custom_fields"], {"ssd_series_id": "222464"})
        self.assertTrue(group["front_image"].startswith("data:image/png;base64,"))
        self.assertTrue(group["back_image"].startswith("data:image/png;base64,"))
        link = next(v["i"] for q, v in calls if "sceneUpdate" in q and "groups" in v["i"])
        self.assertEqual(link, {"id": "s1", "groups": [{"group_id": "grp1"}]})

    def test_process_skips_when_no_file(self):
        sdir = self.scene_dir()
        scene = self.scene(file_path="", id="s2")
        self.ctx.gql = self._fake_gql(scene, sdir, [], [])
        out = link_media._process(self.ctx, {"sceneId": "s2"})
        self.assertEqual(out["status"], "skipped")
        self.assertEqual(out["error"], "no file")

    def test_process_existing_gallery_does_not_block_other_items(self):
        sdir = self.scene_dir()
        video = os.path.join(sdir, "a.mp4")
        scene = self.scene(file_path=video, galleries=[{"id": "g9"}])
        calls = []
        self.ctx.gql = self._fake_gql(scene, sdir, calls, [])
        assets = {
            "shots": ["https://img.test/1.jpg"],
            "cover": {"portrait": [], "landscape": [], "candidates": []},
            "series": {"id": "222464", "name": "系列A"},
        }
        item = {
            "sceneId": "s1",
            "options": {"cover": False, "shots": False, "gallery": False, "group": True},
        }
        with mock.patch.object(link_media, "_resolve_assets", return_value=(assets, "r18", None, [])):
            out = link_media._process(self.ctx, item)

        self.assertEqual(out["status"], "done", out)
        self.assertEqual(out["group"], "ok")
        self.assertEqual(out["gallery"], "")
        self.assertEqual(out["cover"], "")
        self.assertEqual(out["shots"], {"done": 0, "total": 0})
        self.assertFalse(any("findImages" in q or "findGalleries" in q for q, _ in calls))
        self.assertFalse(os.path.exists(os.path.join(sdir, "extrafanart")))

    def test_process_existing_gallery_only_skips_gallery_when_cover_enabled(self):
        sdir = self.scene_dir()
        video = os.path.join(sdir, "SSIS-084.mp4")
        with open(video, "wb") as fh:
            fh.write(b"x")
        scene = self.scene(file_path=video, galleries=[{"id": "g9"}])
        calls = []
        self.ctx.gql = self._fake_gql(scene, sdir, calls, [])
        portrait = "https://img.test/ps.jpg"
        assets = {
            "shots": [],
            "cover": {"portrait": [portrait], "landscape": [], "candidates": []},
            "series": {"id": "222464", "name": "系列A"},
        }
        item = {
            "sceneId": "s1",
            "options": {"cover": True, "shots": False, "gallery": True, "group": False},
        }
        with (
            mock.patch.object(link_media, "_resolve_assets", return_value=(assets, "r18", None, [])),
            mock.patch.object(link_media, "_fetch_image", return_value=make_png(1032, 1468, 8 * 1024)),
        ):
            out = link_media._process(self.ctx, item)

        self.assertEqual(out["status"], "done", out)
        self.assertEqual(out["cover"], "ok")
        self.assertEqual(out["gallery"], "skipped")
        self.assertTrue(os.path.isfile(os.path.join(sdir, "SSIS-084-poster.jpg")))
        self.assertFalse(any("findImages" in q or "galleryCreate" in q for q, _ in calls))

    def test_process_only_cover_does_not_touch_shots_gallery_or_group(self):
        sdir = self.scene_dir()
        video = os.path.join(sdir, "SSIS-084.mp4")
        with open(video, "wb") as fh:
            fh.write(b"x")
        scene = self.scene(file_path=video)
        calls = []
        self.ctx.gql = self._fake_gql(scene, sdir, calls, [])
        portrait = "https://img.test/ps.jpg"
        assets = {
            "shots": ["https://img.test/1.jpg"],
            "cover": {"portrait": [portrait], "landscape": [], "candidates": []},
            "series": {"id": "222464", "name": "系列A"},
        }
        item = {
            "sceneId": "s1",
            "options": {"cover": True, "shots": False, "gallery": False, "group": False},
        }
        with (
            mock.patch.object(link_media, "_resolve_assets", return_value=(assets, "r18", None, [])),
            mock.patch.object(link_media, "_fetch_image", return_value=make_png(1032, 1468, 8 * 1024)),
        ):
            out = link_media._process(self.ctx, item)

        self.assertEqual(out["status"], "done", out)
        self.assertEqual(out["cover"], "ok")
        self.assertEqual(out["shots"], {"done": 0, "total": 0})
        self.assertEqual(out["gallery"], "")
        self.assertEqual(out["group"], "")
        self.assertEqual(out["options"]["cover"], True)
        self.assertFalse(os.path.exists(os.path.join(sdir, "extrafanart")))
        self.assertFalse(any("findImages" in q or "groupCreate" in q or "galleryCreate" in q for q, _ in calls))

    def test_process_gallery_builds_from_existing_shots_when_shots_off(self):
        sdir = self.scene_dir()
        video = os.path.join(sdir, "SSIS-084.mp4")
        with open(video, "wb") as fh:
            fh.write(b"x")
        extra_dir = os.path.join(sdir, "extrafanart")
        os.makedirs(extra_dir, exist_ok=True)
        shot_file = os.path.join(extra_dir, "SSIS-084-01.png")
        with open(shot_file, "wb") as fh:
            fh.write(make_png(640, 360))
        scene = self.scene(file_path=video)
        calls = []
        image_paths = [shot_file]
        self.ctx.gql = self._fake_gql(scene, sdir, calls, image_paths)
        assets = {
            "shots": [],
            "cover": {"portrait": [], "landscape": [], "candidates": []},
            "series": {},
        }
        item = {
            "sceneId": "s1",
            "options": {"cover": True, "shots": False, "gallery": True, "group": False},
        }
        with mock.patch.object(link_media, "_resolve_assets", return_value=(assets, "r18", None, [])):
            out = link_media._process(self.ctx, item)

        self.assertEqual(out["status"], "done", out)
        self.assertEqual(out["shots"], {"done": 0, "total": 0})
        self.assertEqual(out["cover"], "none")
        self.assertEqual(out["gallery"], "ok")
        self.assertEqual(out["group"], "")
        add = next(v["i"] for q, v in calls if "addGalleryImages" in q)
        self.assertEqual(add["image_ids"], ["img1"])
        cover = next(v["i"] for q, v in calls if "setGalleryCover" in q)
        self.assertEqual(cover["cover_image_id"], "img1")

    def test_process_uses_custom_shot_dir_and_limit(self):
        sdir = self.scene_dir()
        video = os.path.join(sdir, "SSIS-084.mp4")
        with open(video, "wb") as fh:
            fh.write(b"x")
        scene = self.scene(file_path=video)
        calls = []
        self.ctx.gql = self._fake_gql(scene, sdir, calls, [])
        shots = ["https://img.test/1.jpg", "https://img.test/2.jpg"]
        assets = {
            "shots": shots,
            "cover": {"portrait": [], "landscape": [], "candidates": []},
            "series": {},
        }
        item = {
            "sceneId": "s1",
            "options": {"cover": False, "shots": True, "gallery": False, "group": False, "shotDir": "shots", "shotLimit": 2},
        }
        with (
            mock.patch.object(link_media, "_resolve_assets", return_value=(assets, "r18", None, [])) as resolve,
            mock.patch.object(link_media, "_fetch_image", side_effect=lambda url: make_png(640, 360)),
        ):
            out = link_media._process(self.ctx, item)

        self.assertEqual(out["status"], "done", out)
        self.assertEqual(out["shots"], {"done": 2, "total": 2})
        self.assertTrue(os.path.isfile(os.path.join(sdir, "shots", "SSIS-084-01.png")))
        self.assertTrue(os.path.isfile(os.path.join(sdir, "shots", "SSIS-084-02.png")))
        self.assertFalse(os.path.exists(os.path.join(sdir, "extrafanart")))
        # 选项快照透传给取数层（由取数层按上限截断）
        self.assertEqual(resolve.call_args.args[5]["shotDir"], "shots")
        self.assertEqual(resolve.call_args.args[5]["shotLimit"], 2)


class LinkMediaGalleryGroupTests(unittest.TestCase):
    def _ctx_with(self, handler):
        ctx = mock.MagicMock()
        ctx.gql.side_effect = handler
        return ctx

    def test_existing_gallery_reused(self):
        calls = []

        def gql(query, variables=None):
            variables = variables or {}
            calls.append((query, variables))
            if "findGalleries" in query and "title" in variables.get("f", {}):
                return {"findGalleries": {"galleries": [{"id": "g5", "title": "SSIS-084"}]}}
            if "findGallery(id:" in query:
                return {"findGallery": {"id": "g5", "scenes": [], "cover": {"id": "old"}}}
            return {}

        ctx = self._ctx_with(gql)
        scene = {"id": "s1", "title": "SSIS-084", "code": "SSIS-084"}
        status, err = link_media._ensure_gallery(ctx, scene, "SSIS-084", ["i1"], "p1")
        self.assertEqual((status, err), ("ok", ""))
        add = next(v["i"] for q, v in calls if "addGalleryImages" in q)
        self.assertEqual(add, {"gallery_id": "g5", "image_ids": ["i1"]})
        upd = next(v["i"] for q, v in calls if "galleryUpdate" in q)
        self.assertEqual(upd, {"id": "g5", "scene_ids": ["s1"]})
        cov = next(v["i"] for q, v in calls if "setGalleryCover" in q)
        self.assertEqual(cov, {"gallery_id": "g5", "cover_image_id": "p1"})

    def test_gallery_falls_back_to_code_and_skips_same_cover(self):
        calls = []

        def gql(query, variables=None):
            variables = variables or {}
            calls.append((query, variables))
            if "findGalleries" in query and "code" in variables.get("f", {}):
                return {"findGalleries": {"galleries": [{"id": "g6"}]}}
            if "findGalleries" in query:
                return {"findGalleries": {"galleries": []}}
            if "findGallery(id:" in query:
                return {"findGallery": {"id": "g6", "scenes": [{"id": "s1"}], "cover": {"id": "p1"}}}
            return {}

        ctx = self._ctx_with(gql)
        scene = {"id": "s1", "title": "T 中文字幕", "code": "SSIS-084"}
        status, err = link_media._ensure_gallery(ctx, scene, "SSIS-084", ["i1"], "p1")
        self.assertEqual((status, err), ("ok", ""))
        self.assertFalse(any("galleryUpdate" in q for q, _ in calls))
        self.assertFalse(any("setGalleryCover" in q for q, _ in calls))

    def test_group_reuse_and_skip_rules(self):
        # 已有 groups → 跳过
        status, err = link_media._ensure_group(
            mock.MagicMock(), {"id": "s1", "groups": [{"id": "g"}]}, {"id": "1", "name": "X"}, "", "", {}
        )
        self.assertEqual((status, err), ("skipped", ""))

        # 无 series → none
        status, err = link_media._ensure_group(
            mock.MagicMock(), {"id": "s1", "groups": []}, {"id": "", "name": ""}, "", "", {}
        )
        self.assertEqual((status, err), ("none", ""))

        calls = []

        def gql(query, variables=None):
            variables = variables or {}
            calls.append((query, variables))
            if "findGroups" in query:
                return {
                    "findGroups": {
                        "groups": [
                            {"id": "grp9", "name": "系列A", "custom_fields": {"ssd_series_id": "222464"}}
                        ]
                    }
                }
            return {"sceneUpdate": {"id": "s1"}}

        ctx = self._ctx_with(gql)
        status, err = link_media._ensure_group(
            ctx, {"id": "s1", "groups": []}, {"id": "222464", "name": "系列A"}, "", "", {}
        )
        self.assertEqual((status, err), ("ok", ""))
        self.assertFalse(any("groupCreate" in q for q, _ in calls))
        upd = next(v["i"] for q, v in calls if "sceneUpdate" in q)
        self.assertEqual(upd, {"id": "s1", "groups": [{"group_id": "grp9"}]})

    def test_group_name_only_reuses_or_creates_without_fabricated_id(self):
        calls = []

        def gql(query, variables=None):
            variables = variables or {}
            calls.append((query, variables))
            if "findGroups" in query:
                return {"findGroups": {"groups": []}}
            if "groupCreate" in query:
                return {"groupCreate": {"id": "grp-new"}}
            return {"sceneUpdate": {"id": "s1"}}

        ctx = self._ctx_with(gql)
        status, err = link_media._ensure_group(
            ctx,
            {"id": "s1", "groups": []},
            {"id": "", "name": "Lesbian Love Stories"},
            "",
            "",
            {"portrait": ["https://img.test/ps.jpg"], "landscape": [], "candidates": []},
        )
        self.assertEqual((status, err), ("ok", ""))
        payload = next(v["i"] for q, v in calls if "groupCreate" in q)
        self.assertEqual(payload["name"], "Lesbian Love Stories")
        self.assertNotIn("custom_fields", payload)
        self.assertEqual(payload["front_image"], "https://img.test/ps.jpg")

        # 同名且没有系列 id 的旧合集直接复用
        calls.clear()

        def gql_reuse(query, variables=None):
            variables = variables or {}
            calls.append((query, variables))
            if "findGroups" in query:
                return {"findGroups": {"groups": [{"id": "grp-old", "name": "Lesbian Love Stories"}]}}
            return {"sceneUpdate": {"id": "s1"}}

        status2, err2 = link_media._ensure_group(
            self._ctx_with(gql_reuse),
            {"id": "s1", "groups": []},
            {"id": "", "name": "Lesbian Love Stories"},
            "",
            "",
            {},
        )
        self.assertEqual((status2, err2), ("ok", ""))
        self.assertFalse(any("groupCreate" in q for q, _ in calls))
        upd = next(v["i"] for q, v in calls if "sceneUpdate" in q)
        self.assertEqual(upd, {"id": "s1", "groups": [{"group_id": "grp-old"}]})


class LinkMediaHelperTests(unittest.TestCase):
    def test_strip_title_suffix_and_gallery_titles(self):
        self.assertEqual(link_media._strip_title_suffix("SSIS-084 中文字幕"), "SSIS-084")
        self.assertEqual(link_media._strip_title_suffix("SSIS-084 CD1"), "SSIS-084")
        self.assertEqual(link_media._strip_multipart("SSIS-084-CD1"), "SSIS-084")
        scene = {"title": "SSIS-084 中文字幕", "code": "SSIS-084"}
        titles = link_media._gallery_titles(scene, "SSIS-084")
        self.assertEqual(titles, ["SSIS-084"])
        scene2 = {"title": "My Custom Title", "code": ""}
        titles2 = link_media._gallery_titles(scene2, "SSIS-084-CD1")
        self.assertEqual(titles2[0], "My Custom Title")
        self.assertIn("SSIS-084-CD1", titles2)
        self.assertIn("SSIS-084", titles2)

    def test_content_id_and_pl_detection(self):
        self.assertEqual(link_media._content_id({"code": "SSIS-084"}, [], "x"), "ssis00084")
        self.assertEqual(
            link_media._content_id(
                {"code": ""}, ["https://r18.dev/videos/vod/movies/detail/-/id=SSIS-084/"], "foo"
            ),
            "ssis00084",
        )
        self.assertEqual(link_media._content_id({"code": ""}, [], "SSIS-084"), "ssis00084")
        self.assertEqual(link_media._content_id({"code": ""}, [], "random-name"), "")
        self.assertTrue(link_media._looks_like_pl("https://x/dig/video/a/ssis00084pl.jpg"))
        self.assertFalse(link_media._looks_like_pl("https://x/dig/video/a/ssis00084ps.jpg"))

    def test_image_dimensions_png_and_valid_shot(self):
        data = make_png(640, 360)
        self.assertEqual(link_media._image_dimensions(data), (640, 360))
        self.assertTrue(link_media._valid_shot(data))
        small = make_png(200, 100, 1024)
        self.assertFalse(link_media._valid_shot(small))
        # DMM ps.jpg 147×200 过小，不再当海报 / 封面
        self.assertFalse(link_media._poster_ok_bytes(make_png(147, 200)))

    def test_ensure_covers_skips_tiny_ps_and_uses_cropped_landscape(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        sdir = tmp.name
        ps = "https://pics.dmm.co.jp/mono/movie/adult/41hodv22150/41hodv22150ps.jpg"
        pl = "https://pics.dmm.co.jp/digital/video/5642hodv22150/5642hodv22150pl.jpg"
        blobs = {
            ps: make_png(147, 200),
            pl: make_png(800, 536),
        }
        cropped = make_png(376, 536)
        cover = {"portrait": [ps], "landscape": [pl], "candidates": [ps, pl]}
        errors = []
        with (
            mock.patch.object(link_media, "_fetch_image", side_effect=lambda url: blobs.get(url)),
            mock.patch.object(link_media, "_crop_right", return_value=cropped) as crop,
        ):
            status, poster, fanart = link_media._ensure_covers(
                mock.MagicMock(), sdir, "HODV-22150", cover, "ffmpeg", errors
            )
        self.assertEqual(status, "ok", errors)
        crop.assert_called_once_with(blobs[pl], "ffmpeg")
        self.assertTrue(os.path.isfile(poster))
        self.assertTrue(os.path.isfile(fanart))
        with open(poster, "rb") as handle:
            self.assertEqual(link_media._image_dimensions(handle.read()), (376, 536))
        with open(fanart, "rb") as handle:
            self.assertEqual(link_media._image_dimensions(handle.read()), (800, 536))

    def test_control_defaults_normalization_and_gallery_linkage(self):
        ctrl = engine.get_control({})
        self.assertFalse(ctrl["linkCover"])
        self.assertFalse(ctrl["linkShots"])
        self.assertFalse(ctrl["linkGallery"])
        self.assertFalse(ctrl["linkGroup"])
        self.assertEqual(ctrl["linkShotDir"], "extrafanart")
        self.assertEqual(ctrl["linkShotLimit"], 30)
        self.assertNotIn("linkMedia", ctrl)

        st = {"control": {"linkMedia": True, "linkGallery": True}}
        ctrl = engine.get_control(st)
        # 旧 linkMedia 忽略；图库缺海报/剧照时按关闭处理
        self.assertFalse(ctrl["linkGallery"])
        self.assertNotIn("linkMedia", ctrl)

        st = {"control": {}}
        engine.set_control(
            st,
            {
                "linkCover": "true",
                "linkShots": "false",
                "linkGallery": "true",
                "linkGroup": "false",
                "linkShotDir": " ../bad/ ",
                "linkShotLimit": "999",
            },
        )
        ctrl = st["control"]
        self.assertTrue(ctrl["linkCover"])
        self.assertFalse(ctrl["linkShots"])
        self.assertTrue(ctrl["linkGallery"])
        self.assertEqual(ctrl["linkShotDir"], "extrafanart")
        self.assertEqual(ctrl["linkShotLimit"], 100)

        # 关闭最后一个海报/剧照时图库自动关闭
        engine.set_control(st, {"linkCover": "false"})
        self.assertFalse(st["control"]["linkGallery"])
        engine.set_control(st, {"linkShotLimit": "0", "linkShotDir": "shots"})
        self.assertEqual(st["control"]["linkShotLimit"], 30)
        self.assertEqual(st["control"]["linkShotDir"], "shots")

    def test_resolve_assets_respects_options_and_shot_limit(self):
        scene = {"id": "s1", "code": "SSIS-084", "title": "T"}
        discovered = {
            "shots": ["u1", "u2", "u3"],
            "cover": {"portrait": ["ps"], "landscape": ["pl"], "candidates": []},
            "series": {"id": "1", "name": "系列"},
            "source": "r18",
            "matchedRule": "r18",
            "errors": [],
        }
        urls = ["https://r18.dev/videos/vod/movies/detail/-/id=SSIS-084/"]
        with mock.patch.object(link_media.media_rules, "discover", return_value=discovered):
            assets, _source, _cache, _errors = link_media._resolve_assets(
                scene,
                "SSIS-084",
                urls,
                {},
                {},
                {"cover": False, "shots": True, "gallery": False, "group": False, "shotLimit": 2},
            )
        self.assertEqual(assets["shots"], ["u1", "u2"])
        self.assertEqual(assets["cover"], {"portrait": [], "landscape": [], "candidates": []})
        self.assertEqual(assets["series"], {"id": "", "name": ""})

        with mock.patch.object(link_media.media_rules, "discover", return_value=discovered):
            assets, _source, _cache, _errors = link_media._resolve_assets(
                scene,
                "SSIS-084",
                urls,
                {},
                {},
                {"cover": False, "shots": False, "gallery": False, "group": True},
            )
        self.assertEqual(assets["shots"], [])
        self.assertEqual(assets["series"], {"id": "1", "name": "系列"})
        self.assertEqual(assets["cover"]["portrait"], ["ps"])

    def test_delete_history_does_not_attach_media(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        ctx = engine.Ctx({"server_connection": {}, "args": {}})
        with mock.patch.object(engine, "data_dir", return_value=tmp.name):
            history.append_history(
                ctx, {"kind": "linked", "at": 1, "sceneId": "s1", "code": "C-1"}
            )
            history.append_history(
                ctx, {"kind": "deleted", "at": 2, "sceneId": "s1", "code": "C-1"}
            )
            link_media._save(
                ctx,
                {
                    "version": 1,
                    "items": {
                        "s1": {
                            "sceneId": "s1",
                            "status": "done",
                            "shots": {"done": 3, "total": 3},
                            "cover": "ok",
                            "gallery": "ok",
                            "group": "ok",
                            "updatedAt": 10,
                        }
                    },
                },
            )
            out = ops.do_history(ctx)
        by_kind = {row["kind"]: row for row in out["items"]}
        self.assertEqual(by_kind["linked"]["media"]["status"], "done")
        self.assertEqual(by_kind["linked"]["media"]["shots"], {"done": 3, "total": 3})
        self.assertNotIn("media", by_kind["deleted"])


class LinkMediaProgressTests(unittest.TestCase):
    def test_collect_progress_hides_imported_rows(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        ctx = engine.Ctx({"server_connection": {}, "args": {}})
        ctx.gql = lambda q, v=None: {"configuration": {"plugins": {}}}

        class FakeQb:
            def login(self):
                return "v"

            def info(self, hashes):
                return []

        st = {
            "scenes": {
                "s1": {"id": "s1", "status": "imported", "code": "C-1", "chosen": {"hash": "h1", "title": "t"}},
                "s2": {"id": "s2", "status": "downloaded", "code": "C-2", "chosen": {"hash": "h2", "title": "t2"}},
            }
        }
        with mock.patch.object(engine, "data_dir", return_value=tmp.name), mock.patch.object(
            engine, "make_downloader", return_value=FakeQb()
        ):
            rows, _err, _ver = engine.collect_progress(ctx, st)
        ids = [row["sceneId"] for row in rows]
        self.assertNotIn("s1", ids)
        self.assertIn("s2", ids)


if __name__ == "__main__":
    unittest.main()