# -*- coding: utf-8 -*-
"""媒体规则 / 台账 / 清理 / 预取快照的后端单测。"""
import errno
import http.server
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from backend.media import ops, rules, shot_worker, store, worker  # noqa: E402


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

    def test_r18_shots_rewrite_jp_and_discover_merges_cover_across_urls(self):
        bodies = {
            "combined=41hodv22150/json": {
                "gallery": [
                    {
                        "image_full": "https://pics.dmm.co.jp/digital/video/41hodv22150/41hodv22150-1.jpg"
                    },
                    {
                        "image_full": "https://pics.dmm.co.jp/digital/video/41hodv22150/41hodv22150jp-2.jpg?token=1"
                    },
                ],
                "jacket_full_url": "https://pics.dmm.co.jp/mono/movie/adult/41hodv22150/41hodv22150ps.jpg",
                "jacket_thumb_url": "https://pics.dmm.co.jp/mono/movie/adult/41hodv22150/41hodv22150ps.jpg",
                "series_id": "",
                "series_name_ja": "",
                "series_name_en": "",
                "series_name": "",
                "sample_url": "",
            },
            "combined=5642hodv22150/json": {
                "gallery": [
                    {
                        "image_full": "https://pics.dmm.co.jp/digital/video/5642hodv22150/5642hodv22150-1.jpg"
                    },
                ],
                "jacket_full_url": "https://pics.dmm.co.jp/digital/video/5642hodv22150/5642hodv22150pl.jpg",
                "jacket_thumb_url": "https://pics.dmm.co.jp/digital/video/5642hodv22150/5642hodv22150ps.jpg",
                "series_id": "",
                "series_name_ja": "",
                "series_name_en": "",
                "series_name": "",
                "sample_url": "",
            },
        }

        def fake_request(url, headers=None, method="GET", timeout=None, proxy=""):
            for needle, body in bodies.items():
                if needle in url:
                    return 200, json.dumps(body).encode("utf-8"), {}
            return 404, b"", {}

        urls = [
            "https://r18.dev/videos/vod/movies/detail/-/id=41hodv22150/",
            "https://r18.dev/videos/vod/movies/detail/-/id=5642hodv22150/",
        ]
        with mock.patch.object(rules, "_request", side_effect=fake_request):
            found = rules.discover(urls)
            single = rules.find(urls, want_trailer=False)
        self.assertEqual(
            found["shots"],
            [
                "https://pics.dmm.co.jp/digital/video/41hodv22150/41hodv22150jp-1.jpg",
                "https://pics.dmm.co.jp/digital/video/41hodv22150/41hodv22150jp-2.jpg?token=1",
            ],
        )
        self.assertEqual(single["shots"], found["shots"])
        self.assertIn(
            "https://pics.dmm.co.jp/digital/video/5642hodv22150/5642hodv22150pl.jpg",
            found["cover"]["candidates"],
        )
        self.assertTrue(
            any(
                url.endswith("5642hodv22150/5642hodv22150pl.jpg")
                for url in found["cover"]["landscape"]
            ),
            found["cover"]["landscape"],
        )

    def test_data18_series_uses_site_title_without_synthetic_id(self):
        html = (
            '<div><b>Movie:</b> <a href="/movies/1128696" title="Lesbian Love Stories #11">'
            "Lesbian Love Stories #11</a> | <b>Serie</b>: "
            '<a href="/studios/girlfriends-films/movie-series-lesbian-love-stories" '
            'title="Lesbian Love Stories - movie series">11 Movies</a></div>'
        )

        def fake_request(url, headers=None, method="GET", timeout=None, proxy=""):
            return 200, html.encode("utf-8"), {}

        with mock.patch.object(rules, "_request", side_effect=fake_request):
            found = rules.discover(["https://www.data18.com/scenes/3132538"])
        self.assertEqual(found["series"], {"id": "", "name": "Lesbian Love Stories"})

    def test_mgstage_series_from_detail_table(self):
        html = (
            '<div class="detail_data"><table><tr><th>配信開始日：</th><td>2026/12/01</td></tr>'
            '<tr><th>シリーズ：</th><td><a href="/series/123">  系列 <span>原文</span>  </a></td></tr>'
            "</table></div>"
        )

        def fake_request(url, headers=None, method="GET", timeout=None, proxy=""):
            return 200, html.encode("utf-8"), {}

        with mock.patch.object(rules, "_request", side_effect=fake_request):
            found = rules.discover(["https://www.mgstage.com/product/product_detail/ABF-398/"])
        self.assertEqual(found["series"], {"id": "", "name": "系列 原文"})

    def test_series_prefers_japanese_original_across_sites(self):
        html_by_host = {
            "data18.com": (
                '<a href="/studios/x/movie-series-demo" title="English Series - movie series">'
                "4 Movies</a>"
            ),
            "mgstage.com": (
                "<table><tr><th>シリーズ</th><td>日本語シリーズ</td></tr></table>"
            ),
        }

        def fake_request(url, headers=None, method="GET", timeout=None, proxy=""):
            for host, body in html_by_host.items():
                if host in url:
                    return 200, body.encode("utf-8"), {}
            return 404, b"", {}

        urls = [
            "https://www.data18.com/scenes/3132538",
            "https://www.mgstage.com/product/product_detail/ABF-398/",
        ]
        with mock.patch.object(rules, "_request", side_effect=fake_request):
            found = rules.discover(urls)
        self.assertEqual(found["series"], {"id": "", "name": "日本語シリーズ"})

    def test_host_matches_and_policy(self):
        self.assertTrue(rules.host_matches("https://cvs.dt18.com/a.mp4", ["dt18.com"]))
        self.assertFalse(rules.host_matches("https://evil.com/a.mp4", ["dt18.com"]))
        policy = rules.trailer_policy("https://cvs.dt18.com/a.mp4")
        self.assertIsNotNone(policy)
        self.assertIn("headers", policy)

    def test_find_can_skip_trailer_or_shots(self):
        r18 = next(rule for rule in rules.load_rules() if rule["id"] == "r18")
        urls = ["https://r18.dev/videos/vod/movies/detail/-/combined=ssis00001/json"]

        def run_shots_only(rule, spec, ctx):
            self.assertIs(spec, r18["shots"])
            return ["https://pics.dmm.co.jp/a.jpg"]

        with mock.patch.object(rules, "_probe", return_value=True), mock.patch.object(
            rules, "_run_media", side_effect=run_shots_only
        ) as run:
            found = rules.find(urls, want_trailer=False)
        self.assertEqual(found["shots"], ["https://pics.dmm.co.jp/a.jpg"])
        self.assertEqual(found["trailer"], "")
        self.assertEqual(run.call_count, 1)

        def run_trailer_only(rule, spec, ctx):
            self.assertIs(spec, r18["trailer"])
            return ["https://sample.example/t.mp4"]

        with mock.patch.object(rules, "_probe", return_value=True), mock.patch.object(
            rules, "_run_media", side_effect=run_trailer_only
        ) as run:
            found = rules.find(urls, want_shots=False)
        self.assertEqual(found["shots"], [])
        self.assertEqual(found["trailer"], "https://sample.example/t.mp4")
        self.assertEqual(run.call_count, 1)

    def test_find_resolves_dmm_litevideo_trailer_url(self):
        litevideo = "https://www.dmm.co.jp/litevideo/-/part/=/cid=h_1711fch00134/size=720_480/"
        player = (
            "https://www.dmm.co.jp/service/digitalapi/-/html5_player/="
            "/cid=h_1711fch00134/mtype=test/service=litevideo/mode=part/"
        )
        mp4 = "https://tencc3001.dmm.co.jp/pv/token/h_1711fch00134mhb.mp4"
        bodies = {
            "combined=h_1711fch00134/json": {
                "sample_url": litevideo,
            },
            litevideo: {},
            player: {},
        }
        html = {
            litevideo: f'<html><iframe src="{player}"></iframe></html>',
            player: (
                '<script>const args = {"videoType":"mp4",'
                '"src":"\\/\\/tencc3001.dmm.co.jp\\/pv\\/token\\/h_1711fch00134mhb.mp4"};</script>'
            ),
        }

        def fake_request(url, headers=None, method="GET", timeout=None, proxy=""):
            for needle, value in bodies.items():
                if needle in url:
                    raw = html.get(needle)
                    if raw is None:
                        raw = json.dumps(value)
                    return 200, raw.encode("utf-8"), {}
            return 404, b"", {}

        urls = ["https://r18.dev/videos/vod/movies/detail/-/id=h_1711fch00134/"]
        with mock.patch.object(rules, "_request", side_effect=fake_request):
            found = rules.find(urls, want_shots=False, want_trailer=True)
        self.assertEqual(found["trailer"], mp4)
        self.assertEqual(found["source"], "r18")
        self.assertEqual(found["errors"], [])

    def test_data18_shots_accepts_lazy_imb_th8_and_rewrites_full_size(self):
        rule = next(rule for rule in rules.load_rules() if rule["id"] == "data18")
        html = (
            '<img data-src="https://imb.dt18.com/338/2984/166021/th8/01.jpg">'
            '<img data-src="https://imb.dt18.com/338/2984/208470/th8_2/02.jpg">'
            '<img data-src="https://cvs.dt18.com/img/338/2984/208470/th8/03.jpg">'
        )
        values = rules._post(rules._extract(rule["shots"], html), rule["shots"])
        self.assertEqual(
            values,
            [
                "https://imb.dt18.com/338/2984/166021/01.jpg",
                "https://imb.dt18.com/338/2984/208470/t02.jpg",
                "https://cvs.dt18.com/img/338/2984/208470/03.jpg",
            ],
        )

    def test_normalize_proxy_accepts_http_https_only(self):
        self.assertEqual(rules.normalize_proxy(""), "")
        self.assertEqual(rules.normalize_proxy(" 127.0.0.1:7890 "), "http://127.0.0.1:7890")
        self.assertEqual(rules.normalize_proxy("http://127.0.0.1:7890/"), "http://127.0.0.1:7890")
        self.assertEqual(rules.normalize_proxy("https://proxy.example:8443"), "https://proxy.example:8443")
        self.assertEqual(rules.normalize_proxy("socks5://127.0.0.1:1080"), "")
        self.assertEqual(rules.normalize_proxy("http://"), "")
        self.assertEqual(rules.normalize_proxy("http://127.0.0.1:notaport"), "")

    def test_request_proxy_failure_falls_back_to_direct(self):
        class FakeResponse:
            status = 200
            headers = {}

            def read(self):
                return b"ok"

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        opener = mock.Mock()
        opener.open.side_effect = OSError("proxy refused")
        with mock.patch.object(rules.urllib.request, "build_opener", return_value=opener), mock.patch.object(
            rules.urllib.request, "urlopen", return_value=FakeResponse()
        ) as direct:
            status, body, _headers = rules._request(
                "https://example.test/a", proxy="127.0.0.1:7890"
            )
        self.assertEqual(status, 200)
        self.assertEqual(body, b"ok")
        self.assertEqual(opener.open.call_args.kwargs["timeout"], rules.PROXY_ATTEMPT_TIMEOUT_S)
        self.assertEqual(direct.call_args.kwargs["timeout"], rules.REQUEST_TIMEOUT_S)

    def test_request_proxy_target_http_error_does_not_retry_direct(self):
        opener = mock.Mock()
        opener.open.side_effect = urllib.error.HTTPError(
            "https://example.test/a", 403, "Forbidden", {}, None
        )
        with mock.patch.object(rules.urllib.request, "build_opener", return_value=opener), mock.patch.object(
            rules.urllib.request, "urlopen"
        ) as direct:
            status, _body, _headers = rules._request(
                "https://example.test/a", proxy="http://127.0.0.1:7890"
            )
        self.assertEqual(status, 403)
        direct.assert_not_called()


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
        target = store.asset_path(self.data, rel)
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
        store.sweep(state, self.data, now=now)
        self.assertEqual(len(state["files"]), 1)
        # refresh_action 且持久关闭：预告片缓存清空
        state["config"]["persistent"] = False
        rel = self._put_file(state, "trailer", "https://a/y.mp4", 10, now - 1000, now)
        store.sweep(state, self.data, now=now, refresh_action=True)
        self.assertNotIn(store.file_id("trailer", "https://a/y.mp4"), state["files"])
        self.assertFalse(os.path.exists(store.asset_path(self.data, rel)))

    def test_persistent_keeps_and_capacity_lru(self):
        now = store.now_ms()
        state = store.empty_state()
        state["config"]["persistent"] = True
        state["config"]["persistentLimitMb"] = 64
        self._put_file(state, "trailer", "https://a/old.mp4", 40 * 1024 * 1024, now - 1000, 1)
        self._put_file(state, "trailer", "https://a/new.mp4", 40 * 1024 * 1024, now - 1000, now)
        store.sweep(state, self.data, now=now)
        self.assertNotIn(store.file_id("trailer", "https://a/old.mp4"), state["files"])
        self.assertIn(store.file_id("trailer", "https://a/new.mp4"), state["files"])

    def test_stats_counts(self):
        now = store.now_ms()
        state = store.empty_state()
        self._put_file(state, "trailer", "https://a/x.mp4", 12, now, now)
        stats = store.stats(state, self.data)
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

    def test_studio_scope_defaults_unread_and_keeps_explicit_options(self):
        self.assertEqual(store.DEFAULT_CONFIG["studioScope"], "unread")
        self.assertEqual(store.normalize_config(None)["studioScope"], "unread")
        self.assertEqual(store.normalize_config({"studioScope": "weird"})["studioScope"], "unread")
        self.assertEqual(store.normalize_config({"studioScope": "all"})["studioScope"], "all")
        self.assertEqual(store.normalize_config({"studioScope": "list"})["studioScope"], "list")

    def test_prefetch_source_split_migrates_legacy_overview_and_limit(self):
        config = store.normalize_config(
            {"prefetchSourceOverview": False, "prefetchSourceFollow": False, "prefetchLimit": 33}
        )
        for key in (
            "prefetchSourceLatest",
            "prefetchSourceTrending",
            "prefetchSourcePreview",
            "prefetchSourceStudios",
            "prefetchSourceFollow",
        ):
            self.assertFalse(config[key])
        for key in (
            "prefetchLimitLatest",
            "prefetchLimitTrending",
            "prefetchLimitPreview",
            "prefetchLimitStudios",
            "prefetchLimitFollow",
        ):
            self.assertEqual(config[key], 33)
        explicit = store.normalize_config(
            {
                "prefetchSourceLatest": True,
                "prefetchSourceTrending": False,
                "prefetchLimitLatest": 5,
                "prefetchLimitTrending": 999,
            }
        )
        self.assertTrue(explicit["prefetchSourceLatest"])
        self.assertFalse(explicit["prefetchSourceTrending"])
        self.assertEqual(explicit["prefetchLimitLatest"], 5)
        self.assertEqual(explicit["prefetchLimitTrending"], 200)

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
        result = store.clear_all(state, self.data)
        self.assertEqual(result["removed"], 1)
        self.assertFalse(os.path.exists(store.asset_path(self.data, rel)))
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
            self.assertEqual(mocked.call_args.kwargs["proxy"], "")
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

    def test_split_probe_merges_shots_and_trailer_in_cache(self):
        found_shots = {
            "shots": ["https://pics.dmm.co.jp/a.jpg"],
            "trailer": "",
            "source": "r18",
            "matchedRule": "r18",
            "errors": [],
        }
        found_trailer = {
            "shots": [],
            "trailer": "https://sample.example/t.mp4",
            "source": "r18",
            "matchedRule": "r18",
            "errors": [],
        }
        calls = []

        def fake_find(links, proxy="", want_shots=True, want_trailer=True):
            calls.append((proxy, want_shots, want_trailer))
            return found_shots if want_shots else found_trailer

        base = {
            "source": "host",
            "scene_id": "s1",
            "links": [{"url": "https://r18.dev/x"}],
            "persist": False,
        }
        with mock.patch.object(rules, "find", side_effect=fake_find) as mocked:
            shots_res = ops.media_probe(
                {**base, "enable_trailer": False, "enable_shots": True}, self.plugin, self.data
            )
            self.assertEqual(shots_res["shots"], ["https://pics.dmm.co.jp/a.jpg"])
            self.assertEqual(shots_res["trailerStatus"], "off")
            self.assertEqual(calls[-1], ("", True, False))
            trailer_res = ops.media_probe(
                {**base, "enable_trailer": True, "enable_shots": False, "proxy": "127.0.0.1:7890"},
                self.plugin,
                self.data,
            )
            self.assertEqual(trailer_res["trailerUrl"], "https://sample.example/t.mp4")
            self.assertEqual(trailer_res["shotsStatus"], "off")
            self.assertEqual(calls[-1], ("http://127.0.0.1:7890", False, True))
            combined = ops.media_probe(
                {**base, "enable_trailer": True, "enable_shots": True}, self.plugin, self.data
            )
            self.assertTrue(combined["cached"])
            self.assertEqual(combined["shots"], ["https://pics.dmm.co.jp/a.jpg"])
            self.assertEqual(combined["trailerUrl"], "https://sample.example/t.mp4")
            self.assertEqual(mocked.call_count, 2)

    def test_probe_ttl_follows_persistent_cache_ttl(self):
        found = {
            "shots": ["https://pics.dmm.co.jp/a.jpg"],
            "trailer": "https://sample.example/t.mp4",
            "source": "r18",
            "matchedRule": "r18",
            "errors": [],
        }
        args = {
            "source": "r18",
            "scene_id": "s1",
            "links": [{"url": "https://r18.dev/x"}],
            "enable_trailer": True,
            "enable_shots": False,
            "persist": True,
        }
        with mock.patch.object(rules, "find", return_value=found):
            ops.media_probe(args, self.plugin, self.data)

        now = store.now_ms()
        with store.edit_state(self.data) as state:
            entry = state["entries"]["r18|s1"]
            entry["checkedAt"] = now - 20 * 60 * 60 * 1000

        # 持久模式关闭：探测台账仍是 12h，20h 前的记录失效并重新查询
        with mock.patch.object(rules, "find", return_value=found) as mocked:
            short = ops.media_probe(args, self.plugin, self.data)
            self.assertFalse(short["cached"])
            self.assertEqual(mocked.call_count, 1)

        # 持久模式开启：探测台账跟随 cacheTtlDays，20h 前仍命中且不查源站
        ops.media_config_set({"persistent": True, "cacheTtlDays": 30}, self.plugin, self.data)
        with store.edit_state(self.data) as state:
            state["entries"]["r18|s1"]["checkedAt"] = now - 20 * 60 * 60 * 1000
        with mock.patch.object(rules, "find", return_value=found) as mocked:
            cached = ops.media_probe(args, self.plugin, self.data)
            self.assertTrue(cached["cached"])
            self.assertEqual(mocked.call_count, 0)

        # 清理同样跟随：持久模式保留，切回短时模式后按 12h 清掉
        state = store.load_state(self.data)
        state["config"]["persistent"] = True
        state["config"]["cacheTtlDays"] = 30
        store.sweep(state, self.data, now=now)
        self.assertIn("r18|s1", state["entries"])
        state["config"]["persistent"] = False
        store.sweep(state, self.data, now=now)
        self.assertNotIn("r18|s1", state["entries"])

    def test_probe_passes_trailer_proxy_only_when_trailer_enabled(self):
        found = {"shots": [], "trailer": "", "source": "", "matchedRule": "", "errors": []}
        args = {
            "source": "host",
            "scene_id": "s1",
            "links": [{"url": "https://r18.dev/x"}],
            "enable_trailer": True,
            "enable_shots": False,
            "persist": False,
            "proxy": "127.0.0.1:7890",
        }
        with mock.patch.object(rules, "find", return_value=found) as mocked:
            ops.media_probe(args, self.plugin, self.data)
            self.assertEqual(mocked.call_args.kwargs["proxy"], "http://127.0.0.1:7890")
        with mock.patch.object(rules, "find", return_value=found) as mocked:
            ops.media_probe(
                {**args, "scene_id": "s2", "enable_trailer": False, "enable_shots": True},
                self.plugin,
                self.data,
            )
            self.assertEqual(mocked.call_args.kwargs["proxy"], "")

    def test_probe_invalidates_cache_when_rule_signature_changes(self):
        found = {
            "shots": ["https://pics.dmm.co.jp/a.jpg"],
            "trailer": "",
            "source": "r18",
            "matchedRule": "r18",
            "errors": [],
        }
        args = {
            "source": "r18",
            "scene_id": "s1",
            "links": [{"url": "https://r18.dev/videos/vod/movies/detail/-/id=41hodv22150/"}],
            "enable_trailer": False,
            "enable_shots": True,
            "persist": True,
        }
        with mock.patch.object(rules, "find", return_value=found):
            ops.media_probe(args, self.plugin, self.data)
        state = store.load_state(self.data)
        self.assertEqual(state["entries"]["r18|s1"]["ruleSig"], rules.rules_signature())
        # 旧版本缓存缺 ruleSig：不命中，重查并写回签名
        with store.edit_state(self.data) as state:
            state["entries"]["r18|s1"].pop("ruleSig", None)
            state["entries"]["r18|s1"]["shots"] = ["https://pics.dmm.co.jp/old.jpg"]
        with mock.patch.object(rules, "find", return_value=found) as mocked:
            refreshed = ops.media_probe(args, self.plugin, self.data)
        self.assertFalse(refreshed["cached"])
        self.assertEqual(refreshed["shots"], ["https://pics.dmm.co.jp/a.jpg"])
        self.assertEqual(mocked.call_count, 1)
        # 仅查预告片时也不能把旧规则签名的剧照结果带进新条目
        with store.edit_state(self.data) as state:
            state["entries"]["r18|s1"].pop("ruleSig", None)
            state["entries"]["r18|s1"]["shots"] = ["https://pics.dmm.co.jp/old.jpg"]
        with mock.patch.object(rules, "find", return_value=found):
            trailer = ops.media_probe(
                {**args, "enable_trailer": True, "enable_shots": False},
                self.plugin,
                self.data,
            )
        self.assertTrue(trailer["cached"] is False)
        stored = store.load_state(self.data)["entries"]["r18|s1"]
        self.assertEqual(stored["ruleSig"], rules.rules_signature())
        self.assertEqual(stored["shots"], [])

    def test_probe_network_error_is_error_and_not_cached_as_nosource(self):
        failed = {
            "shots": [],
            "trailer": "",
            "source": "",
            "matchedRule": "",
            "errors": ["r18 probe: <urlopen error ssl eof>"],
        }
        args = {
            "source": "r18",
            "scene_id": "s1",
            "links": [{"url": "https://r18.dev/videos/vod/movies/detail/-/id=41hodv22150/"}],
            "enable_trailer": False,
            "enable_shots": True,
            "persist": True,
        }
        with mock.patch.object(rules, "find", return_value=failed):
            first = ops.media_probe(args, self.plugin, self.data)
        self.assertEqual(first["shotsStatus"], "error")
        self.assertFalse(first["cached"])
        stored = store.load_state(self.data)["entries"]["r18|s1"]
        self.assertFalse(stored["probed"].get("shots"))
        good = {
            "shots": ["https://pics.dmm.co.jp/a.jpg"],
            "trailer": "",
            "source": "r18",
            "matchedRule": "r18",
            "errors": [],
        }
        with mock.patch.object(rules, "find", return_value=good):
            second = ops.media_probe(args, self.plugin, self.data)
        self.assertFalse(second["cached"])
        self.assertEqual(second["shots"], ["https://pics.dmm.co.jp/a.jpg"])

    def test_probe_records_request_error(self):
        rule = {"id": "r18", "probe": {"backend": {"request": "json"}}}
        ctx = {"url": "https://r18.dev/x", "id": "41hodv22150", "_proxy": None}
        with mock.patch.object(rules, "_fetch", side_effect=ValueError("ssl eof")):
            self.assertFalse(rules._probe(rule, ctx))
        self.assertEqual(ctx.get("_probeError"), "ssl eof")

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
            # 持久缓存开启 + 手动查看：立即返回待下载，后台 worker 逐张落盘
            ops.media_config_set({"persistent": True}, self.plugin, self.data)
            manual = ops.media_probe(args, self.plugin, self.data)
            self.assertEqual(dl.call_count, 0)
            self.assertEqual(manual["shots"], ["https://pics.dmm.co.jp/a.jpg", "https://pics.dmm.co.jp/b.jpg"])
            self.assertEqual(manual["shotsLocal"], [False, False])
            self.assertEqual(manual["shotsPending"], [True, True])
            # 预取默认关闭下载文件：即使持久开启也不强制落盘
            with mock.patch.object(rules, "find", return_value=found), mock.patch.object(
                ops, "_download_image", return_value=image
            ) as dl2:
                prefetch = ops.media_probe({**args, "scene_id": "s2", "prefetch": True}, self.plugin, self.data)
                self.assertEqual(dl2.call_count, 0)
                self.assertEqual(prefetch["shotsLocal"], [False, False])

    def test_manual_probe_downloads_shots_one_by_one_in_background(self):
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
        ops.media_config_set({"persistent": True}, self.plugin, self.data)
        with mock.patch.object(rules, "find", return_value=found):
            first = ops.media_probe(args, self.plugin, self.data)
        self.assertEqual(first["shotsPending"], [True, True])
        state = store.load_state(self.data)
        job = state.get("shotJob")
        self.assertIsInstance(job, dict)
        self.assertEqual(job["urls"], ["https://pics.dmm.co.jp/a.jpg", "https://pics.dmm.co.jp/b.jpg"])
        self.assertEqual(job["status"], "running")

        calls = []
        mid = []

        def fake_download(url, headers):
            calls.append(url)
            if len(calls) == 2:
                # 第一张已落盘、第二张仍待下载时，轮询应看到一张可看一张加载中
                mid.append(ops.media_probe(args, self.plugin, self.data))
            return image

        with mock.patch.object(ops, "_download_image", side_effect=fake_download):
            code = shot_worker.run(
                {"plugin_dir": self.plugin, "data_dir": self.data, "gen": job["gen"]}
            )
        self.assertEqual(code, 0)
        self.assertEqual(calls, ["https://pics.dmm.co.jp/a.jpg", "https://pics.dmm.co.jp/b.jpg"])
        self.assertEqual(len(mid), 1)
        self.assertEqual(mid[0]["shotsLocal"], [True, False])
        self.assertEqual(mid[0]["shotsPending"], [False, True])
        self.assertTrue(mid[0]["shots"][0].startswith("/plugin/stashDiscover/assets/"))
        final = ops.media_probe(args, self.plugin, self.data)
        self.assertEqual(final["shotsLocal"], [True, True])
        self.assertEqual(final["shotsPending"], [False, False])
        self.assertTrue(all(url.startswith("/plugin/stashDiscover/assets/") for url in final["shots"]))
        self.assertEqual(store.load_state(self.data)["shotJob"]["status"], "done")

    def test_failed_shot_retries_on_reopen_but_not_during_poll(self):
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
        ops.media_config_set({"persistent": True}, self.plugin, self.data)
        with mock.patch.object(rules, "find", return_value=found):
            ops.media_probe(args, self.plugin, self.data)
        job = store.load_state(self.data)["shotJob"]

        def flaky_download(url, headers):
            if url.endswith("b.jpg"):
                raise OSError("boom")
            return image

        with mock.patch.object(ops, "_download_image", side_effect=flaky_download):
            shot_worker.run({"plugin_dir": self.plugin, "data_dir": self.data, "gen": job["gen"]})
        done = store.load_state(self.data)["shotJob"]
        self.assertEqual(done["status"], "done")
        self.assertEqual(done["failed"], ["https://pics.dmm.co.jp/b.jpg"])
        with mock.patch.object(rules, "find", side_effect=AssertionError("poll must not re-probe")):
            polled = ops.media_probe({**args, "poll": True}, self.plugin, self.data)
        self.assertEqual(polled["shotsLocal"], [True, False])
        self.assertEqual(polled["shotsPending"], [False, False])
        # 重新打开弹窗（非轮询）时重新探测并只重试失败那张
        with mock.patch.object(rules, "find", return_value=found) as find_again:
            reopened = ops.media_probe(args, self.plugin, self.data)
        self.assertEqual(find_again.call_count, 1)
        self.assertEqual(reopened["shotsLocal"], [True, False])
        self.assertEqual(reopened["shotsPending"], [False, True])
        new_job = store.load_state(self.data)["shotJob"]
        self.assertEqual(new_job["urls"], ["https://pics.dmm.co.jp/b.jpg"])
        self.assertEqual(new_job["status"], "running")

    def test_new_scene_shot_job_supersedes_old_generation(self):
        found = {
            "shots": ["https://pics.dmm.co.jp/a.jpg"],
            "trailer": "",
            "source": "r18",
            "matchedRule": "r18",
            "errors": [],
        }
        image = (b"jpeg-data", "image/jpeg")
        base = {
            "source": "r18",
            "links": [{"url": "https://r18.dev/videos/vod/movies/detail/-/combined=abc/json"}],
            "enable_trailer": False,
            "enable_shots": True,
            "persist": True,
        }
        ops.media_config_set({"persistent": True}, self.plugin, self.data)
        with mock.patch.object(rules, "find", return_value=found):
            ops.media_probe({**base, "scene_id": "s1"}, self.plugin, self.data)
            old_gen = store.load_state(self.data)["shotJob"]["gen"]
            ops.media_probe({**base, "scene_id": "s2"}, self.plugin, self.data)
        state = store.load_state(self.data)
        new_job = state.get("shotJob")
        self.assertEqual(new_job["key"], "r18|s2")
        self.assertNotEqual(new_job["gen"], old_gen)
        with mock.patch.object(ops, "_download_image", return_value=image) as dl:
            code = shot_worker.run(
                {"plugin_dir": self.plugin, "data_dir": self.data, "gen": old_gen}
            )
        self.assertEqual(code, 0)
        self.assertEqual(dl.call_count, 0)
        self.assertEqual(store.load_state(self.data)["shotJob"]["gen"], new_job["gen"])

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
            part = store.asset_path(self.data, rel) + ".part"
            os.makedirs(os.path.dirname(part), exist_ok=True)
            with open(part, "wb") as handle:
                handle.write(payload[:1000])
            result = ops.trailer_fetch_task(
                {"trailer_url": url, "persist": False}, self.plugin, self.data
            )
            self.assertTrue(result["ok"])
            self.assertEqual(result["bytes"], len(payload))
            self.assertTrue(os.path.exists(store.asset_path(self.data, rel)))
            ensured = ops.media_trailer_ensure(
                {"trailer_url": url, "persist": False}, self.plugin, self.data
            )
            self.assertEqual(ensured["status"], "ok")
            self.assertTrue(ensured["url"].endswith(".mp4"))
            # 代理不可达：短超时失败后回退直连
            import socket

            probe = socket.socket()
            probe.bind(("127.0.0.1", 0))
            dead_port = probe.getsockname()[1]
            probe.close()
            fallback = ops.trailer_fetch_task(
                {
                    "trailer_url": url,
                    "persist": False,
                    "proxy": "http://127.0.0.1:%d" % dead_port,
                },
                self.plugin,
                self.data,
            )
            self.assertTrue(fallback["ok"])
            self.assertEqual(fallback["bytes"], len(payload))
        finally:
            server.shutdown()
            server.server_close()

    def test_trailer_fetch_failure_logs_locally_without_task_error(self):
        url = "https://sample.example/forbidden.mp4"
        denied = urllib.error.HTTPError(url, 403, "Forbidden", {}, None)
        with mock.patch.object(rules, "open_url", side_effect=denied):
            result = ops.trailer_fetch_task(
                {
                    "trailer_url": url,
                    "persist": False,
                    "source": "r18",
                    "scene_id": "s403",
                },
                self.plugin,
                self.data,
            )
        self.assertFalse(result["ok"])
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["detail"], "HTTP 403")
        # 不能带顶层 error，否则 Stash 任务日志页会记一条 Plugin returned error
        self.assertNotIn("error", result)
        ensured = ops.media_trailer_ensure(
            {"trailer_url": url, "persist": False}, self.plugin, self.data
        )
        self.assertEqual(ensured["status"], "error")
        self.assertEqual(ensured["detail"], "HTTP 403")
        log_path = os.path.join(self.data, "media.log")
        self.assertTrue(os.path.exists(log_path))
        with open(log_path, "r", encoding="utf-8") as handle:
            text = handle.read()
        self.assertIn("source=r18 scene=s403", text)
        self.assertIn("detail=HTTP 403", text)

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
        self.assertEqual(
            ops.media_prefetch_get({}, self.plugin, self.data)["prefetch"]["markedOrder"], ["h|a"]
        )
        marked_b = ops.media_prefetch_mark({"key": "h|b", "status": "none"}, self.plugin, self.data)
        self.assertTrue(marked_b["ok"])
        self.assertEqual(
            ops.media_prefetch_get({}, self.plugin, self.data)["prefetch"]["markedOrder"],
            ["h|a", "h|b"],
        )
        # 12h 过期后，下一次 prepare 重建
        with store.edit_state(self.data) as state:
            state["prefetch"]["expiresAt"] = store.now_ms() - 1
        rebuilt = ops.media_prefetch_prepare(
            {"items": [{"source": "h", "scene_id": "c", "links": []}], "signature": "sig2"},
            self.plugin,
            self.data,
        )
        self.assertEqual(rebuilt["status"], "created")

    def test_prefetch_rebuild_reuses_cached_items(self):
        ops.media_config_set(
            {"persistent": True, "prefetchEnabled": True},
            self.plugin,
            self.data,
        )
        found = {
            "shots": [],
            "trailer": "https://sample.example/a.mp4",
            "source": "r18",
            "matchedRule": "r18",
            "errors": [],
        }
        args = {
            "source": "h",
            "scene_id": "a",
            "links": [{"url": "https://r18.dev/videos/vod/movies/detail/-/combined=abc/json"}],
            "enable_trailer": True,
            "enable_shots": True,
            "persist": True,
            "prefetch": True,
        }
        with mock.patch.object(rules, "find", return_value=found):
            probed = ops.media_probe(args, self.plugin, self.data)
        self.assertEqual(probed["trailerStatus"], "ok")
        # 新签名重建名单时，已探测且有缓存条目的场景直接带状态，不再进入待处理
        rebuilt = ops.media_prefetch_prepare(
            {
                "items": [
                    {"source": "h", "scene_id": "a", "links": args["links"]},
                    {"source": "h", "scene_id": "b", "links": []},
                ],
                "signature": "sig-new",
            },
            self.plugin,
            self.data,
        )
        self.assertEqual(rebuilt["status"], "created")
        by_key = {item["key"]: item["status"] for item in rebuilt["prefetch"]["items"]}
        self.assertEqual(by_key, {"h|a": "ok", "h|b": ""})
        self.assertEqual(rebuilt["stats"]["prefetch"]["done"], 1)
        self.assertEqual(rebuilt["stats"]["prefetch"]["current"], "h|b")
        self.assertEqual(rebuilt["prefetch"]["markedOrder"], ["h|a"])

    def test_prefetch_pause_resume_state_and_clear(self):
        ops.media_config_set(
            {"persistent": True, "prefetchEnabled": True},
            self.plugin,
            self.data,
        )
        prepared = ops.media_prefetch_prepare(
            {
                "items": [
                    {"source": "h", "scene_id": "a", "links": []},
                    {"source": "h", "scene_id": "b", "links": []},
                ],
                "signature": "sig-pause",
                "enable_trailer": False,
            },
            self.plugin,
            self.data,
        )
        self.assertFalse(prepared["stats"]["prefetch"]["paused"])
        paused = ops.media_prefetch_pause({}, self.plugin, self.data)
        self.assertTrue(paused["paused"])
        self.assertTrue(paused["prefetch"]["paused"])
        self.assertTrue(paused["stats"]["prefetch"]["paused"])
        # 暂停状态不因同签名 prepare 被自动恢复
        resumed_prepare = ops.media_prefetch_prepare(
            {"items": [], "signature": "sig-pause"},
            self.plugin,
            self.data,
        )
        self.assertEqual(resumed_prepare["status"], "resumed")
        self.assertTrue(resumed_prepare["stats"]["prefetch"]["paused"])
        # 继续时更新 worker 选项并清暂停标记
        resumed = ops.media_prefetch_resume(
            {"enable_trailer": True, "enable_shots": False, "trailer_proxy": " http://127.0.0.1:7890 "},
            self.plugin,
            self.data,
        )
        self.assertFalse(resumed["paused"])
        self.assertFalse(resumed["stats"]["prefetch"]["paused"])
        with store.edit_state(self.data) as state:
            self.assertEqual(
                state["prefetch"]["options"],
                {
                    "enable_trailer": True,
                    "enable_shots": False,
                    "trailer_proxy": "http://127.0.0.1:7890",
                },
            )
        # 清理全部缓存同时清暂停标记
        ops.media_prefetch_pause({}, self.plugin, self.data)
        ops.media_cache_clear({}, self.plugin, self.data)
        with store.edit_state(self.data) as state:
            self.assertIsNone(state["prefetch"])
            self.assertFalse(state["prefetchPaused"])
        # 关闭预取也会清暂停标记
        ops.media_prefetch_prepare(
            {"items": [{"source": "h", "scene_id": "a", "links": []}], "signature": "sig-off"},
            self.plugin,
            self.data,
        )
        ops.media_prefetch_pause({}, self.plugin, self.data)
        ops.media_config_set(
            {"persistent": True, "prefetchEnabled": False}, self.plugin, self.data
        )
        off = ops.media_prefetch_prepare(
            {"items": [], "signature": "sig-off"}, self.plugin, self.data
        )
        self.assertEqual(off["status"], "off")
        with store.edit_state(self.data) as state:
            self.assertFalse(state["prefetchPaused"])

    def test_prefetch_ensure_starts_detached_worker_once(self):
        ops.media_config_set(
            {"persistent": True, "prefetchEnabled": True},
            self.plugin,
            self.data,
        )
        prepared = ops.media_prefetch_prepare(
            {
                "items": [{"source": "h", "scene_id": "a", "links": []}],
                "signature": "sig-worker",
            },
            self.plugin,
            self.data,
        )
        self.assertTrue(prepared["worker"]["alive"] is False)
        # 补上 worker 脚本后，ensure 会拉起一次脱离父进程的 worker
        script = os.path.join(self.plugin, "backend", "media_prefetch_worker.py")
        os.makedirs(os.path.dirname(script), exist_ok=True)
        with open(script, "w", encoding="utf-8") as handle:
            handle.write("pass\n")
        with mock.patch.object(worker.subprocess, "Popen") as popen:
            popen.return_value.pid = 4321
            ensured = ops.media_prefetch_ensure({}, self.plugin, self.data)
            self.assertTrue(ensured["started"])
            self.assertTrue(ensured["alive"])
            self.assertEqual(popen.call_count, 1)
            argv = popen.call_args.args[0]
            self.assertEqual(argv[1], script)
            payload = json.loads(argv[2])
            self.assertEqual(payload["plugin_dir"], self.plugin)
            self.assertEqual(payload["data_dir"], self.data)
            # 已有 worker 持锁时不再重复拉起
            lock = worker._WorkerLock(worker._lock_path(self.data))
            self.assertTrue(lock.acquire())
            try:
                again = ops.media_prefetch_ensure({}, self.plugin, self.data)
            finally:
                lock.release()
            self.assertFalse(again["started"])
            self.assertTrue(again["alive"])
            self.assertEqual(popen.call_count, 1)


class MediaWorkerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.plugin = str(self.root / "plugin")
        self.data = str(self.root / "data")
        os.makedirs(self.plugin, exist_ok=True)
        os.makedirs(self.data, exist_ok=True)
        ops.media_config_set(
            {"persistent": True, "prefetchEnabled": True, "prefetchIntervalSec": 5},
            self.plugin,
            self.data,
        )

    def tearDown(self):
        self.tmp.cleanup()

    def _prepare(self, items, signature="sig", **extra):
        return ops.media_prefetch_prepare(
            {"items": items, "signature": signature, **extra}, self.plugin, self.data
        )

    def test_step_cached_item_skips_interval_and_finishes(self):
        self._prepare(
            [
                {"source": "h", "scene_id": "a", "links": []},
                {"source": "h", "scene_id": "b", "links": []},
            ]
        )
        cached_probe = {
            "cached": True,
            "trailerStatus": "ok",
            "shotsStatus": "ok",
            "trailerUrl": "",
        }
        with mock.patch.object(ops, "media_probe", return_value=cached_probe):
            first = worker.step(self.plugin, self.data)
            self.assertEqual(first["action"], "continue")
            self.assertEqual(first["status"], "ok")
            self.assertTrue(first["cached"])
            self.assertEqual(first["wait_ms"], 0)
            second = worker.step(self.plugin, self.data)
            self.assertEqual(second["action"], "continue")
            third = worker.step(self.plugin, self.data)
        self.assertEqual(third["action"], "idle")
        snap = ops.media_prefetch_get({}, self.plugin, self.data)
        self.assertEqual(snap["stats"]["prefetch"]["done"], 2)

    def test_step_uncached_item_waits_interval_when_more_pending(self):
        self._prepare(
            [
                {"source": "h", "scene_id": "a", "links": []},
                {"source": "h", "scene_id": "b", "links": []},
            ]
        )
        probe = {
            "cached": False,
            "trailerStatus": "ok",
            "shotsStatus": "none",
            "trailerUrl": "",
        }
        with mock.patch.object(ops, "media_probe", return_value=probe):
            first = worker.step(self.plugin, self.data)
        self.assertEqual(first["action"], "wait")
        self.assertEqual(first["status"], "ok")
        self.assertFalse(first["cached"])
        self.assertEqual(first["wait_ms"], 5000)

    def test_step_returns_paused_without_probing(self):
        self._prepare([{"source": "h", "scene_id": "a", "links": []}])
        ops.media_prefetch_pause({}, self.plugin, self.data)
        with mock.patch.object(ops, "media_probe") as probe:
            self.assertEqual(worker.step(self.plugin, self.data), {"action": "paused"})
            probe.assert_not_called()

    def test_step_idles_when_both_switches_off(self):
        prepared = self._prepare(
            [{"source": "h", "scene_id": "a", "links": []}],
            signature="sig-off",
            enable_trailer=False,
            enable_shots=False,
        )
        self.assertEqual(prepared["status"], "off")
        self.assertIsNone(prepared["prefetch"])
        with mock.patch.object(ops, "media_probe") as probe:
            outcome = worker.step(self.plugin, self.data)
            probe.assert_not_called()
        self.assertEqual(outcome, {"action": "idle"})
        snap = ops.media_prefetch_get({}, self.plugin, self.data)
        self.assertIsNone(snap["prefetch"])
        self.assertFalse(snap["stats"]["config"]["persistent"])

    def test_step_probe_error_marks_error(self):
        self._prepare([{"source": "h", "scene_id": "a", "links": []}])
        with mock.patch.object(ops, "media_probe", side_effect=RuntimeError("boom")):
            outcome = worker.step(self.plugin, self.data)
        self.assertEqual(outcome["status"], "error")
        snap = ops.media_prefetch_get({}, self.plugin, self.data)
        self.assertEqual(snap["prefetch"]["items"][0]["status"], "error")

    def test_step_downloads_trailer_when_enabled(self):
        ops.media_config_set(
            {"persistent": True, "prefetchEnabled": True, "prefetchDownload": True},
            self.plugin,
            self.data,
        )
        self._prepare([{"source": "h", "scene_id": "a", "links": []}])
        probe = {
            "cached": False,
            "trailerStatus": "ok",
            "shotsStatus": "ok",
            "trailerUrl": "https://sample.example/t.mp4",
        }
        ensure = {"status": "ready", "url": "", "bytes": 0, "totalBytes": 0}
        downloaded = {"ok": True, "status": "ok"}
        with (
            mock.patch.object(ops, "media_probe", return_value=probe),
            mock.patch.object(ops, "media_trailer_ensure", return_value=ensure),
            mock.patch.object(ops, "trailer_fetch_task", return_value=downloaded) as fetch,
        ):
            outcome = worker.step(self.plugin, self.data)
        fetch.assert_called_once()
        self.assertEqual(outcome["status"], "ok")

    def test_step_download_failure_marks_error(self):
        ops.media_config_set(
            {"persistent": True, "prefetchEnabled": True, "prefetchDownload": True},
            self.plugin,
            self.data,
        )
        self._prepare([{"source": "h", "scene_id": "a", "links": []}])
        probe = {
            "cached": False,
            "trailerStatus": "ok",
            "shotsStatus": "none",
            "trailerUrl": "https://sample.example/t.mp4",
        }
        ensure = {"status": "ready", "url": "", "bytes": 0, "totalBytes": 0}
        downloaded = {"ok": False, "status": "error"}
        with (
            mock.patch.object(ops, "media_probe", return_value=probe),
            mock.patch.object(ops, "media_trailer_ensure", return_value=ensure),
            mock.patch.object(ops, "trailer_fetch_task", return_value=downloaded),
        ):
            outcome = worker.step(self.plugin, self.data)
        self.assertEqual(outcome["status"], "error")


class MediaStorageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.plugin = str(self.root / "plugin")
        self.data = str(self.root / "data")
        os.makedirs(self.plugin, exist_ok=True)
        os.makedirs(self.data, exist_ok=True)

    def tearDown(self):
        link = store.serve_link_path(self.plugin)
        if store._is_dir_link(link):
            if getattr(os.path, "isjunction", lambda _p: False)(link):
                os.rmdir(link)
            else:
                os.unlink(link)
        self.tmp.cleanup()

    def test_asset_files_live_in_data_and_link_serves_them(self):
        store.ensure_serve_link(self.data, self.plugin)
        target = store.asset_path(self.data, "trailers/a.mp4")
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "wb") as handle:
            handle.write(b"video")
        served = os.path.join(store.serve_link_path(self.plugin), "trailers", "a.mp4")
        self.assertTrue(os.path.isfile(served))
        self.assertTrue(store._is_dir_link(store.serve_link_path(self.plugin)))
        # 链接已指向同一目标时重复调用不应重建
        store.ensure_serve_link(self.data, self.plugin)
        self.assertTrue(os.path.isfile(served))

    def test_legacy_plugin_dir_files_are_migrated_before_link(self):
        legacy = store.serve_link_path(self.plugin)
        legacy_file = os.path.join(legacy, "shots", "old.png")
        os.makedirs(os.path.dirname(legacy_file), exist_ok=True)
        with open(legacy_file, "wb") as handle:
            handle.write(b"img")
        store.ensure_serve_link(self.data, self.plugin)
        self.assertFalse(os.path.isdir(os.path.join(legacy, "..", "..", "..", "assets", "cache", "media"))
                         and not store._is_dir_link(legacy))
        self.assertTrue(store._is_dir_link(legacy))
        migrated = store.asset_path(self.data, "shots/old.png")
        self.assertTrue(os.path.isfile(migrated))
        self.assertTrue(os.path.isfile(os.path.join(legacy, "shots", "old.png")))

    def test_legacy_migration_works_across_filesystems(self):
        legacy = store.serve_link_path(self.plugin)
        legacy_file = os.path.join(legacy, "trailers", "old.mp4")
        os.makedirs(os.path.dirname(legacy_file), exist_ok=True)
        with open(legacy_file, "wb") as handle:
            handle.write(b"video")
        real_rename = os.rename

        def rename(src, dst):
            if os.path.commonpath([os.path.abspath(src), os.path.abspath(self.plugin)]) == os.path.abspath(self.plugin):
                raise OSError(errno.EXDEV, "Invalid cross-device link")
            return real_rename(src, dst)

        with mock.patch.object(store.shutil.os, "rename", side_effect=rename):
            store.ensure_serve_link(self.data, self.plugin)
        self.assertTrue(store._is_dir_link(legacy))
        migrated = store.asset_path(self.data, "trailers/old.mp4")
        self.assertTrue(os.path.isfile(migrated))
        with open(migrated, "rb") as handle:
            self.assertEqual(handle.read(), b"video")

    def test_run_keeps_media_ops_working_when_serve_link_unavailable(self):
        found = {
            "shots": ["https://pics.dmm.co.jp/a.jpg"],
            "trailer": "https://sample.example/t.mp4",
            "source": "r18",
            "matchedRule": "r18",
            "errors": [],
        }
        ops.media_config_set(
            {"persistent": True, "prefetchEnabled": True}, self.plugin, self.data
        )
        args = {
            "source": "host",
            "scene_id": "s1",
            "links": [{"url": "https://r18.dev/x"}],
            "enable_trailer": True,
            "enable_shots": True,
            "persist": True,
        }
        with mock.patch.object(store, "ensure_serve_link", side_effect=OSError("read-only")), mock.patch.object(
            rules, "find", return_value=found
        ), mock.patch.object(ops, "_download_image") as download, mock.patch.object(
            ops.media_worker, "ensure_worker"
        ) as ensure_worker:
            config = ops.run({"mode": "media_config_get"}, self.plugin, self.data)
            self.assertTrue(config["config"]["persistent"])
            probed = ops.run({"mode": "media_probe", **args}, self.plugin, self.data)
            self.assertEqual(probed["shots"], ["https://pics.dmm.co.jp/a.jpg"])
            self.assertEqual(probed["shotsLocal"], [False])
            self.assertEqual(download.call_count, 0)
            cached = ops.run({"mode": "media_probe", **args}, self.plugin, self.data)
            self.assertTrue(cached["cached"])
            self.assertEqual(cached["shots"], ["https://pics.dmm.co.jp/a.jpg"])
            self.assertEqual(cached["shotsLocal"], [False])
            ensured = ops.run(
                {"mode": "media_trailer_ensure", "trailer_url": found["trailer"]},
                self.plugin,
                self.data,
            )
            self.assertEqual(ensured["status"], "ok")
            self.assertEqual(ensured["url"], found["trailer"])
            prepared = ops.run(
                {
                    "mode": "media_prefetch_prepare",
                    "items": [{"source": "h", "scene_id": "a", "links": []}],
                    "signature": "sig-ro",
                },
                self.plugin,
                self.data,
            )
            self.assertEqual(prepared["status"], "off")
            self.assertIsNone(prepared["prefetch"])
            ens = ops.run({"mode": "media_prefetch_ensure"}, self.plugin, self.data)
            self.assertFalse(ens["started"])
            self.assertEqual(ensure_worker.call_count, 0)
        with open(os.path.join(self.data, "media.log"), encoding="utf-8") as handle:
            self.assertIn("serve link unavailable", handle.read())

    def test_media_task_checks_serve_link_before_download(self):
        with mock.patch.object(store, "ensure_serve_link", side_effect=OSError("read-only")), mock.patch.object(
            ops, "_trailer_fetch"
        ) as fetch:
            failed = ops.run(
                {"task": "Media: Trailer", "trailer_url": "https://sample.example/t.mp4"},
                self.plugin,
                self.data,
                task=True,
            )
            self.assertFalse(failed["ok"])
            self.assertEqual(failed["status"], "error")
            fetch.assert_not_called()
        with mock.patch.object(store, "ensure_serve_link") as ensure, mock.patch.object(
            ops, "_trailer_fetch", return_value={"ok": True, "status": "ok", "url": "/plugin/x"}
        ) as fetch:
            ok = ops.run(
                {"task": "Media: Trailer", "trailer_url": "https://sample.example/t.mp4"},
                self.plugin,
                self.data,
                task=True,
            )
            self.assertTrue(ok["ok"])
            ensure.assert_called_once_with(self.data, self.plugin)
            fetch.assert_called_once()

    def test_worker_exits_when_serve_link_unavailable(self):
        with mock.patch.object(store, "ensure_serve_link", side_effect=OSError("read-only")):
            self.assertEqual(worker.run({"plugin_dir": self.plugin, "data_dir": self.data}), 0)

    def test_feature_off_clears_media_cache_and_disables_flags(self):
        ops.media_config_set(
            {"persistent": True, "prefetchEnabled": True}, self.plugin, self.data
        )
        rel = "trailers/x.mp4"
        target = store.asset_path(self.data, rel)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, "wb") as handle:
            handle.write(b"x")
        now = store.now_ms()
        with store.edit_state(self.data) as state:
            state["entries"]["h|a"] = {"checkedAt": now, "trailerStatus": "ok"}
            state["files"][store.file_id("trailer", "https://a/x.mp4")] = {
                "kind": "trailer",
                "relPath": rel,
                "sourceUrl": "https://a/x.mp4",
                "bytes": 1,
                "fetchedAt": now,
                "expiresAt": now + store.PERSIST_TTL_MS,
                "lastAccessAt": now,
                "status": "ok",
            }
            state["prefetch"] = {"items": [{"key": "h|a"}], "statuses": {}}
        result = ops.media_prefetch_prepare(
            {
                "items": [{"source": "h", "scene_id": "a", "links": []}],
                "signature": "sig-feature-off",
                "enable_trailer": False,
                "enable_shots": False,
            },
            self.plugin,
            self.data,
        )
        self.assertEqual(result["status"], "off")
        self.assertFalse(os.path.exists(target))
        state = store.load_state(self.data)
        self.assertFalse(state["config"]["persistent"])
        self.assertFalse(state["config"]["prefetchEnabled"])
        self.assertEqual(state["entries"], {})
        self.assertEqual(state["files"], {})
        self.assertIsNone(state["prefetch"])
        again = ops.media_feature_off({}, self.plugin, self.data)
        self.assertTrue(again["ok"])
        self.assertFalse(again["cleared"])
        status = ops.media_cache_status({}, self.plugin, self.data)
        self.assertEqual(status["mode"], "short")


if __name__ == "__main__":
    unittest.main()
