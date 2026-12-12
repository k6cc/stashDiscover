# -*- coding: utf-8 -*-
"""py 侧源接入层：端点归一化、限流退避、stash-box 取数、TPDB per_page 自学习。

与前端 tests/unit/api/* 一一对应（两份实现，语义一致）。全程无网络：HTTP 层注入假实现。
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from support import load_backend, manifest_version  # noqa: E402

SD = load_backend(manifest_version())
SD._sleep_ms = lambda ms: None  # 测试里不真等


class Clock(object):
    def __init__(self, start=1000000):
        self.now = start

    def __call__(self):
        return self.now


def fake_http(handler):
    calls = []

    def http(url, method, headers, body, timeout_ms):
        calls.append({"url": url, "method": method, "headers": headers, "body": body,
                      "timeout": timeout_ms})
        return handler(url, len(calls) - 1)

    return http, calls


class EndpointsTest(unittest.TestCase):
    def test_only_host_gets_graphql_and_https(self):
        self.assertEqual(SD.equivalent_endpoints("http://stashdb.org"),
                         ["https://stashdb.org/graphql"])

    def test_www_variant_drops_www(self):
        self.assertEqual(SD.equivalent_endpoints("https://www.stashdb.org/graphql"),
                         ["https://stashdb.org/graphql"])

    def test_http_with_path_upgrades(self):
        self.assertEqual(SD.equivalent_endpoints("http://stashdb.org/graphql"),
                         ["https://stashdb.org/graphql"])

    def test_clean_and_bare_and_local_have_no_candidates(self):
        self.assertEqual(SD.equivalent_endpoints("https://stashdb.org/graphql"), [])
        self.assertEqual(SD.equivalent_endpoints("stashdb.org"), [])
        self.assertEqual(SD.equivalent_endpoints("http://127.0.0.1:9998/graphql"), [])
        self.assertEqual(SD.equivalent_endpoints("http://stash-box:9998/graphql"), [])


class GateTest(unittest.TestCase):
    def test_penalty_widens_gap_for_five_minutes(self):
        clock = Clock()
        gate = SD.SourceGate(now_ms=clock)
        gate.penalize("a")
        self.assertEqual(gate.penalized_until("a"), clock.now + SD.PENALTY_MS)
        gate.take("a")
        self.assertGreaterEqual(gate.take("a"), SD.PENALTY_DELAY_MS)

    def test_gap_applies_until_clock_advances(self):
        clock = Clock()
        gate = SD.SourceGate(now_ms=clock)
        gate.set_gap("a", 900)
        self.assertEqual(gate.take("a"), 0)
        self.assertEqual(gate.take("a"), 900)


class RetryPlanTest(unittest.TestCase):
    def test_rate_limit_uses_retry_after_then_backoff(self):
        now = 1000
        error = SD.SourceError("rate-limit", "429", retry_after_ms=2000)
        self.assertEqual(SD.retry_wait_for(error, 0, 9000, 20000, now), 2000)
        self.assertEqual(SD.retry_wait_for(SD.SourceError("rate-limit", "429"), 1, 9000, 20000, now),
                         SD.BACKOFF_BASE_MS * 2)

    def test_gives_up_on_cap_and_budget(self):
        now = 1000
        capped = SD.SourceError("rate-limit", "429", retry_after_ms=SD.RETRY_AFTER_CAP_MS + 1)
        self.assertIsNone(SD.retry_wait_for(capped, 0, 900000, 20000, now))
        self.assertIsNone(SD.retry_wait_for(SD.SourceError("rate-limit", "429"), 0, 2500, 20000, now))
        self.assertIsNone(SD.retry_wait_for(SD.SourceError("rate-limit", "429"),
                                           SD.MAX_RETRIES, 900000, 20000, now))

    def test_network_retries_once_only(self):
        now = 1000
        error = SD.SourceError("unreachable", "network")
        self.assertEqual(SD.retry_wait_for(error, 0, 90000, 20000, now), SD.SOFT_RETRY_MS)
        self.assertIsNone(SD.retry_wait_for(error, 1, 90000, 20000, now))
        self.assertIsNone(SD.retry_wait_for(SD.SourceError("auth", "401"), 0, 90000, 20000, now))


class BoxGqlTest(unittest.TestCase):
    def test_success_unwraps_data(self):
        http, calls = fake_http(lambda url, i: {"data": {"queryScenes": {"count": 1, "scenes": []}}})
        data = SD.box_gql("https://stashdb.test/graphql", "key", "query{q}", {}, http=http)
        self.assertEqual(data["queryScenes"]["count"], 1)
        self.assertEqual(calls[0]["headers"]["ApiKey"], "key")

    def test_429_retries_then_succeeds(self):
        state = {"n": 0}

        def handler(url, index):
            state["n"] += 1
            if index == 0:
                raise SD.SourceError("rate-limit", "HTTP 429", status=429, retry_after_ms=1000)
            return {"data": {"ok": True}}

        http, calls = fake_http(handler)
        gate = SD.SourceGate(now_ms=Clock())
        data = SD.box_gql("https://stashdb.test/graphql", "", "q", {}, gate=gate, http=http)
        self.assertTrue(data["ok"])
        self.assertEqual(len(calls), 2)

    def test_rate_limit_exhausted(self):
        def handler(url, index):
            raise SD.SourceError("rate-limit", "HTTP 429", status=429, retry_after_ms=1)

        http, calls = fake_http(handler)
        gate = SD.SourceGate(now_ms=Clock())
        with self.assertRaises(SD.SourceError) as ctx:
            SD.box_gql("https://stashdb.test/graphql", "", "q", {}, gate=gate, http=http)
        self.assertEqual(ctx.exception.kind, "rate-limit")
        self.assertEqual(len(calls), 3)

    def test_endpoint_heal_on_network_error(self):
        def handler(url, index):
            if url.startswith("http://"):
                raise SD.SourceError("unreachable", "Failed to fetch")
            return {"data": {"ok": True}}

        http, calls = fake_http(handler)
        rewritten = {}
        data = SD.box_gql("http://stashdb.test", "", "q", {}, rewritten=rewritten, http=http)
        self.assertTrue(data["ok"])
        self.assertEqual(rewritten["http://stashdb.test"], "https://stashdb.test/graphql")
        self.assertTrue(any(call["url"] == "https://stashdb.test/graphql" for call in calls))

    def test_graphql_errors_become_source_error(self):
        http, _ = fake_http(lambda url, i: {"errors": [{"message": "boom"}]})
        with self.assertRaises(SD.SourceError) as ctx:
            SD.box_gql("https://stashdb.test/graphql", "", "q", {}, http=http)
        self.assertEqual(ctx.exception.kind, "source")


class TpdbTest(unittest.TestCase):
    def test_per_page_learning_from_422(self):
        def handler(url, index):
            if "per_page=100" in url:
                raise SD.SourceError("source", "HTTP 422", status=422,
                                     body='{"message":"The per page field must not be greater than 25"}')
            return {"data": [], "meta": {"total": 0, "current_page": 1, "last_page": 1}}

        http, calls = fake_http(handler)
        gate = SD.SourceGate(now_ms=Clock())
        SD.tpdb_page("/scenes?per_page=100&page=1", "key", gate=gate, http=http)
        self.assertEqual(len(calls), 2)
        self.assertIn("per_page=25", calls[1]["url"])
        self.assertEqual(SD.per_page_from_error('{"message":"must not be greater than 25"}'), 25)
        self.assertEqual(SD.per_page_from_error("nonsense"), SD.PER_PAGE_DEFAULT)

    def test_scene_per_page_caps_at_learned_value(self):
        self.assertEqual(SD.scene_per_page(100), 100)
        self.assertEqual(SD.scene_per_page(100, 25), 25)
        self.assertEqual(SD.scene_per_page(500, 25), 25)


class ResolveSourceTest(unittest.TestCase):
    def test_order_preferred_endpoint_then_fragment_then_first(self):
        boxes = [
            {"name": "a", "endpoint": "https://stashdb.org/graphql"},
            {"name": "b", "endpoint": "https://javstash.org/graphql"},
        ]
        self.assertEqual(
            SD.resolve_source(boxes, preferred_endpoint="https://javstash.org/graphql")["name"], "b")
        self.assertEqual(SD.resolve_source(boxes, preferred_box="javstash")["name"], "b")
        self.assertEqual(SD.resolve_source(boxes)["name"], "a")
        self.assertIsNone(SD.resolve_source([]))


if __name__ == "__main__":
    unittest.main()
