# -*- coding: utf-8 -*-
"""媒体规则 / 台账 / 清理 / 预取快照的后端单测。"""
import http.server
import os
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from backend.media import ops, rules, store  # noqa: E402


class MediaRulesTest(unittest.TestCase):
    def test_loads_five_rules(self):
        ids = {rule["id"] for rule in rules.load_rules()}
        self.assertEqual(ids, {"r18", "data18", "kink", "1pondo", "mgstage"})

    def test_rule_headers_use_own_user_agent(self):
        for rule in rules.load_rules():
            for section in ("requests", "trailer"):
                value = rule.get(section) or {}
                entries = value.values() if section == "requests" and isinstance(value, dict) else [value]
                for entry in entries:
                    headers = (entry or {}).get("headers") or {}
                    ua = str(headers.get("User-Agent") or "")
                    self.assertNotIn("stashDiscoverLite", ua, rule.get("id"))

    def test_match_r18_pattern(self):
        found = rules.match_rule(
            next(rule for rule in rules.load_rules() if rule["id"] == "r18"),
            ["https://r18.dev/videos/vod/movies/detail/-/combined=ssis00001/json"],
        )
        self.assertIsNotNone(found)
        self.assertEqual(found[1]["id"], "ssis00001")

    def test_host_matches_and_policy(self):
        self.assertTrue(rules.host_matches("https://cvs.dt18.com/a.mp4", ["dt18.com"]))
        self.assertFalse(rules.host_matches("https://evil.com/a.mp4", ["dt18.com"]))
        policy = rules.trailer_policy("https://cvs.dt18.com/a.mp4")
        self.assertIsNotNone(policy)
        self.assertIn("headers", policy)


class MediaStoreTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.plugin = str(self.root / "plugin")
        self.data = str(self.root / "data")
        os.makedirs(self.plugin, exist_ok=True)
        os.makedirs(self.data, exist_ok=True)

    def tearDown(self):
        self.tmp.cleanup()

    def _put_file(self, state, kind, url, size_bytes, fetched_at, last_at, rel=None):
        rel = rel or ("trailers/%s.mp4" % store.file_name(url, ""))
        target = store.asset_path(self.plugin, rel)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "wb") as handle:
            handle.write(b"x")
        state["files"][store.file_id(kind, url)] = {
            "kind": kind,
            "relPath": rel,
            "sourceUrl": url,
            "bytes": size_bytes,
            "fetchedAt": fetched_at,
            "expiresAt": fetched_at + store.PERSIST_TTL_MS,
            "lastAccessAt": last_at,
            "status": "ok",
        }
        return rel

    def test_short_ttl_and_refresh_cleanup(self):
        now = store.now_ms()
        state = store.empty_state()
        self._put_file(state, "trailer", "https://a/x.mp4", 10, now - store.SHORT_TTL_MS - 10, now)
        self._put_file(state, "shot", "https://a/x.jpg", 10, now - 1000, now)
        store.sweep(state, self.plugin, now=now)
        self.assertEqual(len(state["files"]), 1)
        # refresh_action 且持久关闭：预告片缓存清空
        state["config"]["persistent"] = False
        rel = self._put_file(state, "trailer", "https://a/y.mp4", 10, now - 1000, now)
        store.sweep(state, self.plugin, now=now, refresh_action=True)
        self.assertNotIn(store.file_id("trailer", "https://a/y.mp4"), state["files"])
        self.assertFalse(os.path.exists(store.asset_path(self.plugin, rel)))

    def test_persistent_keeps_and_capacity_lru(self):
        now = store.now_ms()
        state = store.empty_state()
        state["config"]["persistent"] = True
        state["config"]["persistentLimitMb"] = 64
        self._put_file(state, "trailer", "https://a/old.mp4", 40 * 1024 * 1024, now - 1000, 1)
        self._put_file(state, "trailer", "https://a/new.mp4", 40 * 1024 * 1024, now - 1000, now)
        store.sweep(state, self.plugin, now=now)
        self.assertNotIn(store.file_id("trailer", "https://a/old.mp4"), state["files"])
        self.assertIn(store.file_id("trailer", "https://a/new.mp4"), state["files"])

    def test_stats_counts(self):
        now = store.now_ms()
        state = store.empty_state()
        self._put_file(state, "trailer", "https://a/x.mp4", 12, now, now)
        stats = store.stats(state, self.plugin)
        self.assertEqual(stats["mode"], "short")
        self.assertEqual(stats["trailerCount"], 1)
        self.assertEqual(stats["trailerBytes"], 1)
        self.assertEqual(stats["config"]["cacheTtlDays"], 30)

    def test_cache_ttl_days_config_and_expiry(self):
        self.assertEqual(store.normalize_config(None)["cacheTtlDays"], 30)
        self.assertEqual(store.normalize_config({"cacheTtlDays": 0})["cacheTtlDays"], 1)
        self.assertEqual(store.normalize_config({"cacheTtlDays": 999})["cacheTtlDays"], 365)
        now = store.now_ms()
        state = store.empty_state()
        state["config"]["persistent"] = True
        state["config"]["cacheTtlDays"] = 7
        self.assertEqual(store.media_ttl_ms(state), 7 * store.DAY_MS)
        self.assertEqual(store.media_ttl_ms(state, persist=False), store.SHORT_TTL_MS)
        # 旧记录 expiresAt=30 天后，但当前 TTL 改成 7 天后按较小值过期
        record = {"fetchedAt": now - 8 * store.DAY_MS, "expiresAt": now + 22 * store.DAY_MS}
        self.assertLessEqual(store.effective_expiry_ms(state, record), now)
        # 新写入按 7 天过期
        newer = {"fetchedAt": now, "expiresAt": now + 30 * store.DAY_MS}
        self.assertEqual(store.effective_expiry_ms(state, newer), now + 7 * store.DAY_MS)

    def test_follow_scope_defaults_unread_and_keeps_explicit_all(self):
        self.assertEqual(store.DEFAULT_CONFIG["followScope"], "unread")
        self.assertEqual(store.normalize_config(None)["followScope"], "unread")
        self.assertEqual(store.normalize_config({"followScope": "weird"})["followScope"], "unread")
        self.assertEqual(store.normalize_config({"followScope": "all"})["followScope"], "all")
        self.assertEqual(store.normalize_config({"followScope": "unread"})["followScope"], "unread")

    def test_prefetch_download_default_false(self):
        self.assertFalse(store.DEFAULT_CONFIG["prefetchDownload"])
        self.assertFalse(store.normalize_config(None)["prefetchDownload"])
        self.assertTrue(store.normalize_config({"prefetchDownload": True})["prefetchDownload"])

    def test_clear_all_removes_files_entries_prefetch_and_keeps_config(self):
        now = store.now_ms()
        state = store.empty_state()
        state["config"]["persistent"] = True
        state["config"]["prefetchDownload"] = True
        rel = self._put_file(state, "trailer", "https://a/x.mp4", 10, now, now)
        state["entries"]["h|1"] = {"source": "h", "sceneId": "1"}
        state["prefetch"] = {"signature": "sig", "items": [], "statuses": {}}
        result = store.clear_all(state, self.plugin)
        self.assertEqual(result["removed"], 1)
        self.assertFalse(os.path.exists(store.asset_path(self.plugin, rel)))
        self.assertEqual(state["files"], {})
        self.assertEqual(state["entries"], {})
        self.assertIsNone(state["prefetch"])
        self.assertTrue(state["config"]["persistent"])
        self.assertTrue(state["config"]["prefetchDownload"])


class MediaOpsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.plugin = str(self.root / "plugin")
        self.data = str(self.root / "data")
        os.makedirs(self.plugin, exist_ok=True)
        os.makedirs(self.data, exist_ok=True)

    def tearDown(self):
        self.tmp.cleanup()

    def test_probe_caches_and_respects_switches(self):
        found = {
            "shots": ["https://pics.dmm.co.jp/a.jpg", "https://pics.dmm.co.jp/b.jpg"],
            "trailer": "https://sample.example/trailer.mp4",
            "source": "r18",
            "matchedRule": "r18",
            "errors": [],
        }
        with mock.patch.object(rules, "find", return_value=found) as mocked:
            first = ops.media_probe(
                {
                    "source": "host",
                    "scene_id": "s1",
                    "links": [{"url": "https://r18.dev/videos/vod/movies/detail/-/combined=abc/json"}],
                    "enable_trailer": True,
                    "enable_shots": True,
                    "persist": False,
                },
                self.plugin,
                self.data,
            )
            self.assertEqual(first["trailerStatus"], "ok")
            self.assertEqual(len(first["shots"]), 2)
            self.assertFalse(first["cached"])
            second = ops.media_probe(
                {
                    "source": "host",
                    "scene_id": "s1",
                    "links": [{"url": "https://r18.dev/videos/vod/movies/detail/-/combined=abc/json"}],
                    "enable_trailer": True,
                    "enable_shots": True,
                    "persist": False,
                },
                self.plugin,
                self.data,
            )
            self.assertEqual(mocked.call_count, 1)
            self.assertEqual(second["trailerUrl"], first["trailerUrl"])
            self.assertTrue(second["cached"])

        # 只查预告片：不查剧照
        with mock.patch.object(
            rules,
            "find",
            return_value={"shots": ["https://x/a.jpg"], "trailer": "", "source": "", "matchedRule": "", "errors": []},
        ) as mocked2:
            res = ops.media_probe(
                {
                    "source": "host",
                    "scene_id": "s2",
                    "links": [{"url": "https://r18.dev/x"}],
                    "enable_trailer": False,
                    "enable_shots": True,
                    "persist": False,
                },
                self.plugin,
                self.data,
            )
            self.assertEqual(mocked2.call_count, 1)
            self.assertEqual(res["trailerStatus"], "off")
            self.assertEqual(res["shotsStatus"], "ok")

    def test_probe_force_local_shots_only_when_persistent(self):
        found = {
            "shots": ["https://pics.dmm.co.jp/a.jpg", "https://pics.dmm.co.jp/b.jpg"],
            "trailer": "",
            "source": "r18",
            "matchedRule": "r18",
            "errors": [],
        }
        image = (b"jpeg-data", "image/jpeg")
        args = {
            "source": "r18",
            "scene_id": "s1",
            "links": [{"url": "https://r18.dev/videos/vod/movies/detail/-/combined=abc/json"}],
            "enable_trailer": False,
            "enable_shots": True,
            "persist": True,
        }
        with mock.patch.object(rules, "find", return_value=found), mock.patch.object(
            ops, "_download_image", return_value=image
        ) as dl:
            # 持久缓存关闭：不强制落盘，保留远程 URL
            short = ops.media_probe(args, self.plugin, self.data)
            self.assertEqual(short["shotsLocal"], [False, False])
            self.assertTrue(all(url.startswith("https://") for url in short["shots"]))
            self.assertEqual(dl.call_count, 0)
            # 持久缓存开启 + 手动查看：r18 剧照也下载保存
            ops.media_config_set({"persistent": True}, self.plugin, self.data)
            manual = ops.media_probe(args, self.plugin, self.data)
            self.assertEqual(dl.call_count, 2)
            self.assertEqual(manual["shotsLocal"], [True, True])
            self.assertTrue(all(url.startswith("/plugin/stashDiscover/assets/") for url in manual["shots"]))
            # 预取默认关闭下载文件：即使持久开启也不强制落盘
            with mock.patch.object(rules, "find", return_value=found), mock.patch.object(
                ops, "_download_image", return_value=image
            ) as dl2:
                prefetch = ops.media_probe({**args, "scene_id": "s2", "prefetch": True}, self.plugin, self.data)
                self.assertEqual(dl2.call_count, 0)
                self.assertEqual(prefetch["shotsLocal"], [False, False])

    def test_trailer_fetch_downloads_and_resumes(self):
        payload = b"\x00\x00\x00\x18ftypmp42" + b"x" * 4096

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):  # noqa: D401
                return

            def do_GET(self):
                start = 0
                header = self.headers.get("Range", "")
                if header.startswith("bytes="):
                    start = int(header.split("=", 1)[1].split("-", 1)[0] or 0)
                body = payload[start:]
                if start:
                    self.send_response(206)
                    self.send_header("Content-Range", "bytes %d-%d/%d" % (start, len(payload) - 1, len(payload)))
                else:
                    self.send_response(200)
                self.send_header("Content-Type", "video/mp4")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = "http://127.0.0.1:%d/demo.mp4" % server.server_address[1]
            rel = "trailers/" + store.file_name(url, ".mp4")
            part = store.asset_path(self.plugin, rel) + ".part"
            os.makedirs(os.path.dirname(part), exist_ok=True)
            with open(part, "wb") as handle:
                handle.write(payload[:1000])
            result = ops.trailer_fetch_task(
                {"trailer_url": url, "persist": False}, self.plugin, self.data
            )
            self.assertTrue(result["ok"])
            self.assertEqual(result["bytes"], len(payload))
            self.assertTrue(os.path.exists(store.asset_path(self.plugin, rel)))
            ensured = ops.media_trailer_ensure(
                {"trailer_url": url, "persist": False}, self.plugin, self.data
            )
            self.assertEqual(ensured["status"], "ok")
            self.assertTrue(ensured["url"].endswith(".mp4"))
        finally:
            server.shutdown()
            server.server_close()

    def test_trailer_ensure_and_prefetch_lifecycle(self):
        self.assertEqual(
            ops.media_trailer_ensure({"trailer_url": ""}, self.plugin, self.data)["status"],
            "none",
        )
        ready = ops.media_trailer_ensure(
            {"trailer_url": "https://sample.example/t.mp4"}, self.plugin, self.data
        )
        self.assertEqual(ready["status"], "ready")
        # 持久缓存关闭：预取 off，刷新动作清理短预告
        prepared = ops.media_prefetch_prepare(
            {"items": [{"source": "h", "scene_id": "a", "links": []}], "signature": "sig"},
            self.plugin,
            self.data,
        )
        self.assertEqual(prepared["status"], "off")
        # 打开持久缓存 + 预取 + 缓存时效 7 天
        saved = ops.media_config_set(
            {"persistent": True, "prefetchEnabled": True, "cacheTtlDays": 7},
            self.plugin,
            self.data,
        )
        self.assertEqual(saved["config"]["cacheTtlDays"], 7)
        self.assertEqual(ops.media_config_get({}, self.plugin, self.data)["config"]["cacheTtlDays"], 7)
        created = ops.media_prefetch_prepare(
            {
                "items": [
                    {"source": "h", "scene_id": "a", "links": []},
                    {"source": "h", "scene_id": "b", "links": []},
                ],
                "signature": "sig",
            },
            self.plugin,
            self.data,
        )
        self.assertEqual(created["status"], "created")
        self.assertEqual(len(created["prefetch"]["items"]), 2)
        resumed = ops.media_prefetch_prepare({"items": [], "signature": "sig"}, self.plugin, self.data)
        self.assertEqual(resumed["status"], "resumed")
        marked = ops.media_prefetch_mark({"key": "h|a", "status": "ok"}, self.plugin, self.data)
        self.assertTrue(marked["ok"])
        self.assertEqual(marked["stats"]["prefetch"]["done"], 1)
        self.assertEqual(marked["stats"]["prefetch"]["current"], "h|b")
        # 12h 过期后，下一次 prepare 重建
        with store.edit_state(self.data) as state:
            state["prefetch"]["expiresAt"] = store.now_ms() - 1
        rebuilt = ops.media_prefetch_prepare(
            {"items": [{"source": "h", "scene_id": "c", "links": []}], "signature": "sig2"},
            self.plugin,
            self.data,
        )
        self.assertEqual(rebuilt["status"], "created")


if __name__ == "__main__":
    unittest.main()
