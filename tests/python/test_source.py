# -*- coding: utf-8 -*-
"""py 侧取数：stash-box / TPDB REST 统一查询网关的重试、限流口径与跨进程队列。

口径：
- 所有 stash-box GraphQL / TPDB REST 由后端发出，带真实 UA；
- 429 与 5xx/网络一样自动退避重试（最多 3 次）；
- StashDB 硬上限 60 次/分钟（间隔 1s），其他源读 Stash 偏好但保留 300ms 地板，
  TPDB 固定 1.1s；跨操作共用 plugin-data 里的跨进程队列。
"""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from support import load_backend, manifest_version  # noqa: E402

SD = load_backend(manifest_version())


class FakeClock(object):
    """替掉模块里的 time：只记 sleep，不真等。"""

    def __init__(self):
        self.sleeps = []
        self.now = 1000.0

    def sleep(self, seconds):
        self.sleeps.append(round(seconds, 3))
        self.now += seconds

    def time(self):
        return self.now

    def monotonic(self):
        return self.now


def fake_http(handler):
    calls = []

    def http(url, method, headers, body, timeout_ms):
        calls.append({"url": url, "method": method, "headers": headers, "body": body,
                      "timeout": timeout_ms})
        return handler(url, len(calls) - 1)

    return http, calls


class Base(unittest.TestCase):
    def setUp(self):
        self.clock = FakeClock()
        self._real_time = SD.time
        SD.time = self.clock

    def tearDown(self):
        SD.time = self._real_time


class BoxApiTest(Base):
    def test_success_unwraps_query_scenes(self):
        http, calls = fake_http(
            lambda url, i: {"data": {"queryScenes": {"count": 2, "scenes": []}}})
        data = SD._box_api("https://stashdb.test/graphql", "key", {"input": {}}, 20, http=http)
        self.assertEqual(data["count"], 2)
        self.assertEqual(calls[0]["headers"]["ApiKey"], "key")
        self.assertEqual(calls[0]["headers"]["User-Agent"], SD.SYNC_BOX_UA)
        self.assertEqual(calls[0]["headers"]["Api-User-Agent"], SD.SYNC_BOX_UA)
        self.assertTrue(SD.SYNC_BOX_UA.startswith("stashDiscover/"))
        self.assertEqual(calls[0]["url"], "https://stashdb.test/graphql")
        self.assertEqual(self.clock.sleeps, [])

    def test_endpoint_gets_graphql_suffix(self):
        http, calls = fake_http(lambda url, i: {"data": {"queryScenes": {}}})
        SD._box_api("https://stashdb.test/", "", {}, 20, http=http)
        self.assertEqual(calls[0]["url"], "https://stashdb.test/graphql")

    def test_429_retries_three_times_with_retry_after(self):
        def handler(url, index):
            raise SD.SourceError("rate-limit", "HTTP 429", status=429, retry_after_ms=1000)

        http, calls = fake_http(handler)
        with self.assertRaises(SD.SourceError) as ctx:
            SD._box_api("https://stashdb.test/graphql", "", {}, 20, http=http)
        self.assertEqual(ctx.exception.kind, "rate-limit")
        self.assertEqual(len(calls), 3)
        self.assertEqual(self.clock.sleeps, [1.0, 1.0])

    def test_429_then_success_recovers(self):
        def handler(url, index):
            if index == 0:
                raise SD.SourceError("rate-limit", "HTTP 429", status=429, retry_after_ms=2000)
            return {"data": {"queryScenes": {"count": 1, "scenes": []}}}

        http, calls = fake_http(handler)
        data = SD._box_api("https://stashdb.test/graphql", "", {}, 20, http=http)
        self.assertEqual(data["count"], 1)
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.clock.sleeps, [2.0])

    def test_auth_error_raises_without_retry(self):
        def handler(url, index):
            raise SD.SourceError("auth", "HTTP 401", status=401)

        http, calls = fake_http(handler)
        with self.assertRaises(SD.SourceError):
            SD._box_api("https://stashdb.test/graphql", "", {}, 20, http=http)
        self.assertEqual(len(calls), 1)

    def test_5xx_retries_three_times_with_linear_backoff(self):
        def handler(url, index):
            raise SD.SourceError("source", "HTTP 502", status=502)

        http, calls = fake_http(handler)
        with self.assertRaises(SD.SourceError):
            SD._box_api("https://stashdb.test/graphql", "", {}, 20, http=http)
        self.assertEqual(len(calls), 3)
        self.assertEqual(self.clock.sleeps, [1.5, 3.0])

    def test_network_error_retries_then_succeeds(self):
        def handler(url, index):
            if index == 0:
                raise SD.SourceError("unreachable", "connection reset")
            return {"data": {"queryScenes": {"count": 1}}}

        http, calls = fake_http(handler)
        data = SD._box_api("https://stashdb.test/graphql", "", {}, 20, http=http)
        self.assertEqual(data["count"], 1)
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.clock.sleeps, [1.5])

    def test_graphql_errors_retry_like_other_exceptions(self):
        """原版把 GraphQL errors 当普通异常重试（不是 4xx，不立刻放弃）。"""
        http, calls = fake_http(lambda url, i: {"errors": [{"message": "boom"}]})
        with self.assertRaises(SD.SourceError) as ctx:
            SD._box_api("https://stashdb.test/graphql", "", {}, 20, http=http)
        self.assertEqual(ctx.exception.kind, "source")
        self.assertEqual(len(calls), 3)
        self.assertEqual(self.clock.sleeps, [1.5, 3.0])


class TpdbApiTest(Base):
    def test_success_sends_bearer_and_user_agent(self):
        http, calls = fake_http(lambda url, i: {"data": [], "meta": {"last_page": 1}})
        body = SD._tpdb_api("key", "/scenes?page=1", http=http)
        self.assertEqual(body["meta"]["last_page"], 1)
        self.assertEqual(calls[0]["headers"]["Authorization"], "Bearer key")
        self.assertEqual(calls[0]["headers"]["User-Agent"], SD.SYNC_BOX_UA)
        self.assertEqual(calls[0]["url"], SD.TPDB_REST_BASE + "/scenes?page=1")
        self.assertEqual(self.clock.sleeps, [])

    def test_404_returns_none(self):
        def handler(url, index):
            raise SD.SourceError("source", "HTTP 404", status=404)

        http, calls = fake_http(handler)
        self.assertIsNone(SD._tpdb_api("key", "/performers/x", http=http))
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.clock.sleeps, [])

    def test_429_retries_three_times_with_default_wait(self):
        def handler(url, index):
            raise SD.SourceError("rate-limit", "HTTP 429", status=429)

        http, calls = fake_http(handler)
        with self.assertRaises(SD.SourceError) as ctx:
            SD._tpdb_api("key", "/scenes", http=http)
        self.assertEqual(ctx.exception.kind, "rate-limit")
        self.assertEqual(len(calls), 3)
        self.assertEqual(self.clock.sleeps, [10.0, 10.0])

    def test_5xx_retries_three_times_with_linear_backoff(self):
        def handler(url, index):
            raise SD.SourceError("source", "HTTP 503", status=503)

        http, calls = fake_http(handler)
        with self.assertRaises(SD.SourceError):
            SD._tpdb_api("key", "/scenes", http=http)
        self.assertEqual(len(calls), 3)
        self.assertEqual(self.clock.sleeps, [1.5, 3.0])

    def test_network_soft_wait_is_ten_seconds(self):
        def handler(url, index):
            if index == 0:
                raise SD.SourceError("unreachable", "reset")
            return {"data": []}

        http, calls = fake_http(handler)
        SD._tpdb_api("key", "/scenes", http=http)
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.clock.sleeps, [10.0])

    def test_gap_constant_is_1_1(self):
        self.assertEqual(SD.TPDB_REST_GAP, 1.1)
        self.assertEqual(SD.TPDB_RPM_CAP, 54)


class SourceLimitsTest(unittest.TestCase):
    def test_stashdb_hard_cap_60(self):
        info = SD._source_limits("https://stashdb.org/graphql", 240)
        self.assertEqual(info["rpm"], 60)
        self.assertEqual(info["capRpm"], 60)
        self.assertAlmostEqual(info["gap"], 1.0)

    def test_stashdb_user_lower_wins(self):
        info = SD._source_limits("https://stashdb.org/graphql", 30)
        self.assertEqual(info["rpm"], 30)
        self.assertAlmostEqual(info["gap"], 2.0)

    def test_other_box_keeps_300ms_floor(self):
        info = SD._source_limits("https://other.test/graphql", None)
        self.assertEqual(info["rpm"], 200)
        self.assertEqual(info["stashRpm"], 240)
        self.assertAlmostEqual(info["gap"], 0.3)

    def test_other_box_user_lower_wins(self):
        info = SD._source_limits("https://other.test/graphql", 90)
        self.assertEqual(info["rpm"], 90)
        self.assertAlmostEqual(info["gap"], 60.0 / 90.0)

    def test_tpdb_is_1_1_seconds(self):
        info = SD._source_limits(SD.TPDB_SOURCE_ENDPOINT, None, kind="tpdb")
        self.assertEqual(info["rpm"], 54)
        self.assertGreaterEqual(info["gap"], 1.1)
        self.assertAlmostEqual(info["gap"], 60.0 / 54)

    def test_tpdb_user_lower_wins(self):
        info = SD._source_limits(SD.TPDB_SOURCE_ENDPOINT, 30, kind="tpdb")
        self.assertEqual(info["rpm"], 30)
        self.assertAlmostEqual(info["gap"], 2.0)


class BoxPaceTest(unittest.TestCase):
    def setUp(self):
        self.clock = FakeClock()
        self.clock.now = 1700000000.0
        self._real_time = SD.time
        self._real_root = SD._DATA_ROOT
        self._real_http = SD._http_json
        self._tmp = tempfile.TemporaryDirectory()
        SD.set_data_root(self._tmp.name)
        SD.time = self.clock
        SD._BOX_LAST_DISPATCH.clear()

    def tearDown(self):
        SD._http_json = self._real_http
        SD.time = self._real_time
        SD.set_data_root(self._real_root)
        SD._BOX_LAST_DISPATCH.clear()
        self._tmp.cleanup()

    def test_same_source_paces_remaining_gap(self):
        self.assertEqual(SD._reserve_source_slot("stashdb.test", 0.3), 0.0)
        self.clock.now += 0.1
        wait = SD._reserve_source_slot("stashdb.test", 0.3)
        self.assertAlmostEqual(wait, 0.2)

    def test_different_source_does_not_share_gap(self):
        self.assertEqual(SD._reserve_source_slot("stashdb.test", 0.3), 0.0)
        self.assertEqual(SD._reserve_source_slot("other.test", 0.3), 0.0)

    def test_sync_and_profiles_share_cross_process_queue(self):
        calls = []

        def http(url, method, headers, body, timeout_ms):
            calls.append(url)
            if "findPerformer" in (body or ""):
                return {"data": {"p0": {"images": [], "aliases": []}}}
            return {"data": {"queryScenes": {"count": 0, "scenes": []}}}

        SD._http_json = http
        SD._box_api("https://stashdb.test/graphql", "key", {"input": {}}, 20)
        SD._box_performer_profiles("https://stashdb.test/graphql", "key", ["p1"])
        self.assertEqual(len(calls), 2)
        # 第一次立即派发；第二次共用同一源队列，等满 300ms 地板
        self.assertEqual(self.clock.sleeps, [SD.BOX_REQUEST_GAP_MS / 1000.0])

    def test_stats_snapshot_keeps_wait_without_round(self):
        SD._reserve_source_slot("stashdb.test", 0.3)
        snap = SD._source_stats_snapshot()
        self.assertGreater(snap["stashdb.test"]["waitMs"], 0)
        self.assertNotIn("recent", snap["stashdb.test"])

    def test_gateway_reports_wait_and_fetch_seconds_separately(self):
        calls = []

        def fake_http(url, method, headers, body, timeout_ms):
            calls.append(url)
            self.clock.now += 0.2
            return {"data": {}}

        SD._http_json = fake_http

        def gql(query):
            return {"configuration": {"general": {"stashBoxes": []}}}
        first = SD.do_box_gql({
            "endpoint": "https://stashdb.test/graphql",
            "query": "query{x}",
            "bypassCache": True,
        }, gql=gql)
        second = SD.do_box_gql({
            "endpoint": "https://stashdb.test/graphql",
            "query": "query{x}",
            "bypassCache": True,
        }, gql=gql)
        self.assertTrue(first["ok"])
        self.assertEqual(first["fetchMs"], 200)
        self.assertEqual(first["waitMs"], 0)
        self.assertEqual(second["fetchMs"], 200)
        self.assertEqual(second["waitMs"], 100)
        self.assertEqual(self.clock.sleeps, [0.1])

    def test_sync_fetch_uses_same_fetch_and_wait_split(self):
        def fake_http(url, method, headers, body, timeout_ms):
            self.clock.now += 0.2
            return {"data": {"queryScenes": {"count": 0, "scenes": []}}}

        SD._http_json = fake_http

        def gql(query):
            if "stashBoxes" in query:
                return {"configuration": {"general": {"stashBoxes": [
                    {"name": "StashDB", "endpoint": "https://stashdb.org/graphql", "api_key": "k"},
                ]}}}
            if "findPerformers" in query:
                return {"findPerformers": {"performers": [{
                    "id": "1",
                    "stash_ids": [{
                        "endpoint": "https://stashdb.org/graphql",
                        "stash_id": "11111111-1111-4111-8111-111111111111",
                    }],
                }]}}
            return {"findStudios": {"studios": []}}

        def fake_box(ep, key, ids, since, timeout, kind="performers", http=None, known_ids=None, rpm=None):
            SD._box_api(ep, key, {"input": {}}, timeout, rpm=rpm)
            SD._box_api(ep, key, {"input": {}}, timeout, rpm=rpm)
            return []

        with mock.patch.object(SD, "_box_scenes", side_effect=fake_box):
            out = SD.do_sync_fetch(
                {"syncMode": "full", "windowDays": 30},
                gql=gql,
                root=self._tmp.name,
            )
        row = out["sources"][0]
        self.assertTrue(row["ok"])
        self.assertEqual(row["fetchMs"], 400)
        self.assertEqual(row["waitMs"], 800)

    def test_gateway_failure_reports_wait_ms_and_attempts(self):
        def fake_http(url, method, headers, body, timeout_ms):
            self.clock.now += 0.1
            raise SD.SourceError("rate-limit", "HTTP 429", status=429, retry_after_ms=1000)

        result = SD.do_box_gql({
            "endpoint": "https://stashdb.test/graphql",
            "query": "query{x}",
        }, gql=lambda query: {"configuration": {"general": {}}}, http=fake_http)
        self.assertFalse(result["ok"])
        self.assertEqual(result["failure"]["kind"], "rate-limit")
        self.assertEqual(result["requests"], 3)
        self.assertEqual(result["attempts"], 3)
        self.assertEqual(result["sourceKey"], "stashdb.test")
        self.assertEqual(result["fetchMs"], 300)
        self.assertEqual(result["waitMs"], 2000)

    def test_gateway_short_ttl_cache_and_bypass(self):
        calls = []

        def fake_http(url, method, headers, body, timeout_ms):
            calls.append(url)
            return {"data": {"x": len(calls)}}

        gql = lambda query: {"configuration": {"general": {}}}  # noqa: E731
        args = {
            "endpoint": "https://stashdb.test/graphql",
            "query": "query{x}",
            "apiKey": "k",
        }
        first = SD.do_box_gql(args, gql=gql, http=fake_http)
        second = SD.do_box_gql(args, gql=gql, http=fake_http)
        bypass = SD.do_box_gql(dict(args, bypassCache=True), gql=gql, http=fake_http)
        self.assertFalse(first.get("cached", False))
        self.assertTrue(second.get("cached"))
        self.assertEqual(second["requests"], 0)
        self.assertEqual(second["sourceKey"], "stashdb.test")
        self.assertEqual(second["body"], first["body"])
        self.assertFalse(bypass.get("cached", False))
        self.assertEqual(len(calls), 2)

    def test_gateway_failure_is_not_cached(self):
        calls = []

        def fake_http(url, method, headers, body, timeout_ms):
            calls.append(url)
            if len(calls) == 1:
                raise SD.SourceError("auth", "HTTP 401", status=401)
            return {"data": {"ok": True}}

        gql = lambda query: {"configuration": {"general": {}}}  # noqa: E731
        args = {"endpoint": "https://stashdb.test/graphql", "query": "query{x}", "apiKey": "k"}
        first = SD.do_box_gql(args, gql=gql, http=fake_http)
        second = SD.do_box_gql(args, gql=gql, http=fake_http)
        self.assertFalse(first["ok"])
        self.assertTrue(second["ok"])
        self.assertEqual(len(calls), 2)

    def test_tpdb_int_id_cache_skips_second_request(self):
        calls = []

        def fake_http(url, method, headers, body, timeout_ms):
            calls.append(url)
            return {"_id": 42, "is_parent": True}

        first = SD._tpdb_int_id("k", "performer", "UUID-1", http=fake_http, root=self._tmp.name)
        second = SD._tpdb_int_id("k", "performer", "UUID-1", http=fake_http, root=self._tmp.name)
        self.assertEqual(first, 42)
        self.assertEqual(second, 42)
        self.assertEqual(len(calls), 1)
        self.assertIn("/performers/UUID-1", calls[0])

    def test_tpdb_int_id_cache_stores_negative_miss(self):
        calls = []

        def fake_http(url, method, headers, body, timeout_ms):
            calls.append(url)
            return {"_id": 7, "is_parent": False}

        first = SD._tpdb_int_id("k", "performer", "UUID-2", http=fake_http, root=self._tmp.name)
        second = SD._tpdb_int_id("k", "performer", "UUID-2", http=fake_http, root=self._tmp.name)
        self.assertIsNone(first)
        self.assertIsNone(second)
        self.assertEqual(len(calls), 1)
        self.clock.now += 7 * 3600
        third = SD._tpdb_int_id("k", "performer", "UUID-2", http=fake_http, root=self._tmp.name)
        self.assertIsNone(third)
        self.assertEqual(len(calls), 2)

    def test_tpdb_int_id_cache_cap_and_hit_renewal(self):
        self.assertEqual(SD.TPDB_ID_CACHE_MAX, 20000)
        self.assertEqual(SD.TPDB_ID_TOUCH_AGE_S, 12 * 3600)
        calls = []

        def fake_http(url, method, headers, body, timeout_ms):
            calls.append(url)
            return {"_id": 99, "is_parent": True}

        first = SD._tpdb_int_id("k", "performer", "UUID-3", http=fake_http, root=self._tmp.name)
        self.assertEqual(first, 99)
        self.assertEqual(len(calls), 1)
        self.clock.now += 20 * 24 * 3600
        second = SD._tpdb_int_id("k", "performer", "UUID-3", http=fake_http, root=self._tmp.name)
        self.assertEqual(second, 99)
        self.assertEqual(len(calls), 1)
        self.clock.now += 20 * 24 * 3600
        third = SD._tpdb_int_id("k", "performer", "UUID-3", http=fake_http, root=self._tmp.name)
        self.assertEqual(third, 99)
        self.assertEqual(len(calls), 1)
        self.clock.now += 31 * 24 * 3600
        fourth = SD._tpdb_int_id("k", "performer", "UUID-3", http=fake_http, root=self._tmp.name)
        self.assertEqual(fourth, 99)
        self.assertEqual(len(calls), 2)


class StashBoxesQueryTest(unittest.TestCase):
    def test_reads_max_requests_per_minute(self):
        queries = []

        def gql(query):
            queries.append(query)
            return {"configuration": {"general": {"stashBoxes": [
                {"name": "stashdb", "endpoint": "https://stashdb.org/graphql",
                 "api_key": "k", "max_requests_per_minute": 45}]}}}

        boxes = SD._stash_boxes(gql)
        self.assertIn("max_requests_per_minute", queries[0])
        self.assertEqual(boxes[0]["max_requests_per_minute"], 45)

    def test_falls_back_when_field_unknown(self):
        queries = []

        def gql(query):
            queries.append(query)
            if "max_requests_per_minute" in query:
                raise RuntimeError("Cannot query field 'max_requests_per_minute' on type 'StashBox'.")
            return {"configuration": {"general": {"stashBoxes": [
                {"name": "stashdb", "endpoint": "https://stashdb.org/graphql", "api_key": "k"}]}}}

        boxes = SD._stash_boxes(gql)
        self.assertEqual(len(queries), 2)
        self.assertEqual(boxes[0]["name"], "stashdb")


class BoxStatsTest(unittest.TestCase):
    def setUp(self):
        self._real_root = SD._DATA_ROOT
        self._tmp = tempfile.TemporaryDirectory()
        SD.set_data_root(self._tmp.name)

    def tearDown(self):
        SD.set_data_root(self._real_root)
        self._tmp.cleanup()

    def _two_box_gql(self, query):
        return {"configuration": {"general": {"stashBoxes": [
            {"name": "StashDB", "endpoint": "https://stashdb.org/graphql", "api_key": "k",
             "max_requests_per_minute": 240},
            {"name": "Other", "endpoint": "https://other.test/graphql", "api_key": "k",
             "max_requests_per_minute": 50},
        ]}}}

    def test_rows_filtered_to_current_source(self):
        gql = self._two_box_gql

        rows = SD.do_box_stats(
            {"endpoint": "https://stashdb.org/graphql"}, gql=gql
        )["sources"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["name"], "StashDB")
        self.assertEqual(rows[0]["rpm"], 60)
        self.assertEqual(rows[0]["capRpm"], 60)
        self.assertFalse(rows[0]["roundTracked"])
        self.assertEqual(rows[0]["roundRequests"], 0)
        rows = SD.do_box_stats(
            {"endpoint": "https://other.test/graphql"}, gql=gql
        )["sources"]
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["name"], "Other")
        self.assertEqual(rows[0]["rpm"], 50)
        self.assertIsNone(rows[0]["capRpm"])
        self.assertEqual(SD.do_box_stats({}, gql=gql)["sources"], [])

    def test_round_stats_count_and_peak_in_60s_window(self):
        doc = SD._pacer_load()
        src = SD._pacer_source(doc, "stashdb.org")
        for stamp in (0, 30000, 60000, 60001, 90000):
            SD._pacer_record_round_event(src, "r1", stamp, 100000)
        SD._pacer_save(doc)
        row = SD.do_box_stats(
            {"endpoint": "https://stashdb.org/graphql", "roundId": "r1"},
            gql=self._two_box_gql,
        )["sources"][0]
        self.assertTrue(row["roundTracked"])
        self.assertEqual(row["roundRequests"], 5)
        self.assertEqual(row["roundPeakRpm"], 4)
        missing = SD.do_box_stats(
            {"endpoint": "https://stashdb.org/graphql", "roundId": "r2"},
            gql=self._two_box_gql,
        )["sources"][0]
        self.assertFalse(missing["roundTracked"])
        self.assertEqual(missing["roundRequests"], 0)
        self.assertEqual(missing["roundPeakRpm"], 0)

    def test_box_gql_stats_round_counts_requests_and_skips_cache_hits(self):
        calls = []

        def fake_http(url, method, headers, body, timeout_ms):
            calls.append(url)
            return {"data": {"x": 1}}

        SD._http_json = fake_http
        gql = lambda query: {"configuration": {"general": {}}}  # noqa: E731
        args = {
            "endpoint": "https://stashdb.org/graphql",
            "query": "query{x}",
            "statsRound": "round-a",
        }
        first = SD.do_box_gql(dict(args), gql=gql)
        second = SD.do_box_gql(dict(args), gql=gql)
        self.assertTrue(first["ok"])
        self.assertTrue(second["ok"])
        self.assertEqual(len(calls), 1)
        row = SD.do_box_stats(
            {"endpoint": "https://stashdb.org/graphql", "roundId": "round-a"},
            gql=self._two_box_gql,
        )["sources"][0]
        self.assertTrue(row["roundTracked"])
        self.assertEqual(row["roundRequests"], 1)
        self.assertEqual(row["roundPeakRpm"], 1)

    def test_reset_clears_round_stats_but_keeps_penalty_for_current_source_only(self):
        for key in ("stashdb.org", "other.test"):
            token = SD._QUERY_ROUND.set("r1")
            try:
                SD._reserve_source_slot(key, 1.0)
            finally:
                SD._QUERY_ROUND.reset(token)
        SD._penalize_source("stashdb.org", 2.0, 300)
        result = SD.do_box_stats(
            {"reset": True, "endpoint": "https://stashdb.org/graphql", "roundId": "r1"},
            gql=lambda q: {"configuration": {"general": {}}},
        )
        row = result["sources"][0]
        self.assertEqual(row["key"], "stashdb.org")
        self.assertFalse(row["roundTracked"])
        self.assertEqual(row["roundRequests"], 0)
        self.assertEqual(row["rateLimited"], 0)
        self.assertGreater(row["penaltyUntil"], 0)
        self.assertGreater(row["waitMs"], 0)
        snap = SD._source_stats_snapshot()
        self.assertNotIn("recent", snap["other.test"])
        other = SD.do_box_stats(
            {"endpoint": "https://other.test/graphql", "roundId": "r1"},
            gql=lambda q: {"configuration": {"general": {}}},
        )["sources"]
        self.assertEqual(len(other), 1)
        self.assertEqual(other[0]["key"], "other.test")
        self.assertTrue(other[0]["roundTracked"])
        self.assertEqual(other[0]["roundRequests"], 1)


if __name__ == "__main__":
    unittest.main()
