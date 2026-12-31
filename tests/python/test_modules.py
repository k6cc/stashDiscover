# -*- coding: utf-8 -*-
"""发现页模块快照：服务端分块、TTL、累计热度日期维度、演员榜增量与失败保留旧快照。"""
import json
import sys
import tempfile
import time as real_time
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from support import load_backend, manifest_version  # noqa: E402

SD = load_backend(manifest_version())


class FakeClock(object):
    def __init__(self):
        self.sleeps = []
        # 固定在测试当天中午，避免真实日期跨天后与 set_today 的日期维度不一致
        self.now = real_time.mktime((2026, 12, 31, 12, 0, 0, 0, 0, -1))

    def sleep(self, seconds):
        self.sleeps.append(round(seconds, 3))
        self.now += seconds

    def time(self):
        return self.now

    def monotonic(self):
        return self.now


def make_http(handlers):
    calls = []

    def http(url, method, headers, body, timeout_ms):
        parsed = json.loads(body) if isinstance(body, str) and body else {}
        query = str(parsed.get("query") or "")
        variables = parsed.get("variables") or {}
        calls.append({"url": url, "method": method, "headers": headers,
                      "body": parsed, "query": query, "variables": variables})
        for test, handler in handlers:
            if test(url, query, variables):
                return handler(url, query, variables)
        raise AssertionError("unexpected http call: %s %s" % (url, query[:80]))

    return http, calls


def scene_payload(scene_id, title="Title", performers=None):
    return {
        "id": scene_id,
        "title": title,
        "code": "CODE-%s" % scene_id,
        "details": "",
        "release_date": "2026-12-01",
        "production_date": "",
        "duration": 100,
        "director": "",
        "urls": [],
        "studio": {"id": "s1", "name": "Studio"},
        "performers": performers or [
            {"as": "A", "performer": {"id": "p1", "name": "A", "gender": "FEMALE"}},
        ],
        "tags": [{"id": "t1", "name": "Tag"}],
        "images": [{"url": "https://img/1.jpg"}],
    }


def performer_rows(ids):
    return [{"id": pid, "name": "Name %s" % pid, "gender": "FEMALE", "scene_count": 3,
             "aliases": ["Alias %s" % pid], "birth_date": "1990-01-01", "country": "US",
             "images": [{"url": "https://img/%s.jpg" % pid}]}
            for pid in ids]


class ModuleSnapshotTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = self.tmp.name
        self.clock = FakeClock()
        self._real_time = SD.time
        SD.time = self.clock
        SD.set_data_root(self.root)
        SD.set_today("2026-12-31")

    def tearDown(self):
        SD.time = self._real_time
        SD._TODAY_OVERRIDE = None
        SD.set_data_root(None)
        self.tmp.cleanup()

    def args(self, **extra):
        base = {
            "host": "stashdb.test",
            "endpoint": "https://stashdb.test/graphql",
            "apiKey": "key",
            "module": "trending",
            "dim": "base",
        }
        base.update(extra)
        return base

    def test_trending_snapshot_cached_changed_chunks_and_ttl(self):
        pages = []

        def handler(url, query, variables):
            sort = ((variables.get("input") or {}).get("sort"))
            pages.append(sort)
            return {"data": {"queryScenes": {
                "count": 2,
                "scenes": [scene_payload("a"), scene_payload("b")],
            }}}

        http, calls = make_http([(lambda url, q, v: True, handler)])
        res = SD.do_module_sync(self.args(), http=http, root=self.root)
        self.assertTrue(res["ok"])
        body = res["body"]
        self.assertTrue(body["refreshed"])
        self.assertEqual(body["catalog"]["module"], "trending")
        self.assertEqual(body["catalog"]["itemCount"], 2)
        self.assertEqual(res["requests"], 1)
        self.assertEqual(pages, ["TRENDING"])
        self.assertGreaterEqual(len(body["chunks"]), 1)
        known = {desc["key"]: desc["hash"] for desc in body["catalog"]["chunks"]}

        res2 = SD.do_module_sync(self.args(known=known), http=http, root=self.root)
        self.assertTrue(res2["ok"])
        self.assertFalse(res2["body"]["refreshed"])
        self.assertEqual(res2["body"]["chunks"], {})
        self.assertEqual(res2["requests"], 0)
        self.assertEqual(len(calls), 1)

        # 超过 6 小时后过期，服务端刷新；内容变化只下发变化的块
        self.clock.sleep(6 * 3600 + 1)
        http2, calls2 = make_http([(
            lambda url, q, v: True,
            lambda url, q, v: {"data": {"queryScenes": {
                "count": 2,
                "scenes": [scene_payload("a", title="Changed"), scene_payload("b")],
            }}},
        )])
        res3 = SD.do_module_sync(self.args(known=known), http=http2, root=self.root)
        self.assertTrue(res3["ok"])
        self.assertTrue(res3["body"]["refreshed"])
        self.assertEqual(len(calls2), 1)
        self.assertEqual(len(res3["body"]["chunks"]), 1)

    def test_popular_day_dimension_and_window_cache(self):
        queried = []

        def handler(url, query, variables):
            inp = variables.get("input") or {}
            date = ((inp.get("date") or {}).get("value") or "")
            queried.append(date)
            return {"data": {"queryScenes": {
                "count": 1, "scenes": [scene_payload("pop-" + (date or "all"))],
            }}}

        http, calls = make_http([(lambda url, q, v: True, handler)])
        a1 = self.args(module="popular", dim="after:2026-12-01", dateAfter="2026-12-01")
        res = SD.do_module_sync(a1, http=http, root=self.root)
        self.assertTrue(res["ok"])
        self.assertEqual(res["body"]["catalog"]["chunks"] != [], True)
        self.assertEqual(calls[0]["variables"]["input"]["sort"], "POPULARITY")
        self.assertEqual(calls[0]["variables"]["input"]["date"]["value"], "2026-12-01")

        res_same = SD.do_module_sync(a1, http=http, root=self.root)
        self.assertFalse(res_same["body"]["refreshed"])
        self.assertEqual(len(calls), 1)

        a2 = self.args(module="popular", dim="after:2026-12-20", dateAfter="2026-12-20")
        SD.do_module_sync(a2, http=http, root=self.root)
        self.assertEqual(len(calls), 2)
        # 同一天切回第一个窗口：复用当天快照，不再查源站
        res_back = SD.do_module_sync(a1, http=http, root=self.root)
        self.assertFalse(res_back["body"]["refreshed"])
        self.assertEqual(len(calls), 2)

        # 隔天同一窗口：日期维度过期，重查一次
        SD.set_today("2027-01-01")
        self.clock.sleep(86400)
        res_next = SD.do_module_sync(a1, http=http, root=self.root)
        self.assertTrue(res_next["ok"])
        self.assertTrue(res_next["body"]["refreshed"])
        self.assertEqual(len(calls), 3)

    def test_performers_top100_incremental_profile_and_chunk_diff(self):
        state = {"ids": ["p%03d" % i for i in range(1, 101)]}

        def list_handler(url, query, variables):
            inp = variables.get("input") or {}
            page = int(inp.get("page") or 1)
            # 每页 40 个，逼服务端循环翻页取满前 100
            start = (page - 1) * 40
            rows = performer_rows(state["ids"][start:start + 40])
            return {"data": {"queryPerformers": {"count": len(state["ids"]),
                                                 "performers": rows}}}

        http, calls = make_http([
            (lambda url, q, v: "queryPerformers" in q and "count" in q, list_handler),
        ])
        res = SD.do_module_sync(
            self.args(module="performers", dim="top100"), http=http, root=self.root)
        self.assertTrue(res["ok"])
        body = res["body"]
        self.assertEqual(len(body["catalog"]["ranks"]), 100)
        self.assertEqual(body["catalog"]["itemCount"], 100)
        # 榜单查询直接带完整资料字段，100 位资料不再单独 findPerformer 批查
        self.assertEqual(len(calls), 3)
        self.assertTrue(all("aliases" in c["query"] and "images{url}" in c["query"]
                            for c in calls))
        self.assertFalse(any("findPerformer" in c["query"] for c in calls))
        self.assertEqual(len(body["chunks"]), 100)
        first_chunk = body["chunks"][next(iter(body["chunks"]))]
        self.assertEqual(first_chunk["entry"]["aliases"], ["Alias p001"])
        self.assertEqual(first_chunk["entry"]["birth_date"], "1990-01-01")
        self.assertEqual(first_chunk["entry"]["country"], "US")
        self.assertEqual(first_chunk["entry"]["images"], [{"url": "https://img/p001.jpg"}])
        known = {desc["key"]: desc["hash"] for desc in body["catalog"]["chunks"]}

        # 6 小时后榜单只换入一个新人：只下发新人块，榜单资料仍随榜单一次返回
        self.clock.sleep(6 * 3600 + 1)
        state["ids"] = ["new001"] + state["ids"][:-1]
        res2 = SD.do_module_sync(
            self.args(module="performers", dim="top100", known=known),
            http=http, root=self.root)
        self.assertTrue(res2["ok"])
        self.assertTrue(res2["body"]["refreshed"])
        changed_keys = list(res2["body"]["chunks"].keys())
        self.assertEqual(len(changed_keys), 1)
        chunk = res2["body"]["chunks"][changed_keys[0]]
        self.assertEqual(chunk["entry"]["id"], "new001")
        self.assertEqual(chunk["entry"]["aliases"], ["Alias new001"])
        self.assertEqual(res2["body"]["catalog"]["ranks"][0], "new001")
        self.assertEqual(len(calls), 6)

    def test_failure_keeps_old_snapshot_and_maintenance_reset_clears(self):
        http, _ = make_http([(
            lambda url, q, v: True,
            lambda url, q, v: {"data": {"queryScenes": {
                "count": 1, "scenes": [scene_payload("keep")],
            }}},
        )])
        res = SD.do_module_sync(self.args(), http=http, root=self.root)
        self.assertTrue(res["ok"])
        old_cat = res["body"]["catalog"]

        self.clock.sleep(6 * 3600 + 1)
        def fail_http(url, method, headers, body, timeout_ms):
            raise SD.SourceError("source", "HTTP 502", status=502)

        res_fail = SD.do_module_sync(self.args(timeoutSec=5), http=fail_http,
                                     root=self.root)
        self.assertFalse(res_fail["ok"])
        d = SD._module_dir("stashdb.test", "trending", "base", self.root)
        cat = SD._module_catalog_read(d)
        self.assertEqual(cat["rev"], old_cat["rev"])
        self.assertEqual(cat["chunks"], old_cat["chunks"])

        SD.do_maintenance_reset({"host": "stashdb.test"}, root=self.root)
        self.assertFalse(Path(d).exists())

    def test_tpdb_unsupported_modules_degrade_without_source_request(self):
        http, calls = make_http([])
        for module in ("popular", "performers"):
            res = SD.do_module_sync(
                {
                    "host": "theporndb.net",
                    "endpoint": "https://theporndb.net/graphql",
                    "apiKey": "t",
                    "module": module,
                    "dim": "base" if module == "performers" else "all",
                },
                http=http, root=self.root)
            self.assertTrue(res["ok"])
            self.assertTrue(res["body"]["catalog"]["degraded"])
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
