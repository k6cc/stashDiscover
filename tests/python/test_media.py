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
        # 打开持久缓存 + 预取
        ops.media_config_set({"persistent": True, "prefetchEnabled": True}, self.plugin, self.data)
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
