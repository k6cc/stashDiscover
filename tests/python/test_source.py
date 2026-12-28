# -*- coding: utf-8 -*-
"""py 侧取数：stash-box（`_box_api`）与 TPDB REST（`_tpdb_api`）的重试与节流口径。

口径按原版 v2.10.1：3 次重试、1.5s×n 退避、4xx（含 429）直接抛不重试、
TPDB 每次尝试前 0.4s 串行节流。全程无网络：HTTP 层注入假实现，sleep 换成记录器。
"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from support import load_backend, manifest_version  # noqa: E402

SD = load_backend(manifest_version())


class FakeClock(object):
    """替掉模块里的 time：只记 sleep，不真等。"""

    def __init__(self):
        self.sleeps = []

    def sleep(self, seconds):
        self.sleeps.append(round(seconds, 3))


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
        self.assertEqual(calls[0]["url"], "https://stashdb.test/graphql")
        self.assertEqual(self.clock.sleeps, [])

    def test_endpoint_gets_graphql_suffix(self):
        http, calls = fake_http(lambda url, i: {"data": {"queryScenes": {}}})
        SD._box_api("https://stashdb.test/", "", {}, 20, http=http)
        self.assertEqual(calls[0]["url"], "https://stashdb.test/graphql")

    def test_429_raises_without_retry(self):
        def handler(url, index):
            raise SD.SourceError("rate-limit", "HTTP 429", status=429, retry_after_ms=1000)

        http, calls = fake_http(handler)
        with self.assertRaises(SD.SourceError) as ctx:
            SD._box_api("https://stashdb.test/graphql", "", {}, 20, http=http)
        self.assertEqual(ctx.exception.kind, "rate-limit")
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.clock.sleeps, [])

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
    def test_success_sends_bearer_and_waits_gap(self):
        http, calls = fake_http(lambda url, i: {"data": [], "meta": {"last_page": 1}})
        body = SD._tpdb_api("key", "/scenes?page=1", http=http)
        self.assertEqual(body["meta"]["last_page"], 1)
        self.assertEqual(calls[0]["headers"]["Authorization"], "Bearer key")
        self.assertEqual(calls[0]["url"], SD.TPDB_REST_BASE + "/scenes?page=1")
        self.assertEqual(self.clock.sleeps, [SD.TPDB_REST_GAP])

    def test_404_returns_none(self):
        def handler(url, index):
            raise SD.SourceError("source", "HTTP 404", status=404)

        http, calls = fake_http(handler)
        self.assertIsNone(SD._tpdb_api("key", "/performers/x", http=http))
        self.assertEqual(len(calls), 1)
        self.assertEqual(self.clock.sleeps, [SD.TPDB_REST_GAP])

    def test_429_raises_without_retry(self):
        def handler(url, index):
            raise SD.SourceError("rate-limit", "HTTP 429", status=429)

        http, calls = fake_http(handler)
        with self.assertRaises(SD.SourceError) as ctx:
            SD._tpdb_api("key", "/scenes", http=http)
        self.assertEqual(ctx.exception.kind, "rate-limit")
        self.assertEqual(len(calls), 1)

    def test_5xx_retries_and_keeps_gap_before_every_attempt(self):
        def handler(url, index):
            raise SD.SourceError("source", "HTTP 503", status=503)

        http, calls = fake_http(handler)
        with self.assertRaises(SD.SourceError):
            SD._tpdb_api("key", "/scenes", http=http)
        self.assertEqual(len(calls), 3)
        # 每次尝试前 0.4s，退避 1.5s / 3.0s
        self.assertEqual(self.clock.sleeps,
                         [SD.TPDB_REST_GAP, 1.5, SD.TPDB_REST_GAP, 3.0, SD.TPDB_REST_GAP])

    def test_gap_constant_matches_original(self):
        self.assertEqual(SD.TPDB_REST_GAP, 0.4)


class PaceClock(object):
    def __init__(self):
        self.now = 1000.0
        self.sleeps = []

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.sleeps.append(round(seconds, 3))
        self.now += seconds


class BoxPaceTest(unittest.TestCase):
    def setUp(self):
        self.clock = PaceClock()
        self._real_time = SD.time
        SD.time = self.clock
        self._real_http = SD._http_json
        SD._BOX_LAST_DISPATCH.clear()

    def tearDown(self):
        SD._http_json = self._real_http
        SD.time = self._real_time
        SD._BOX_LAST_DISPATCH.clear()

    def test_same_endpoint_paces_remaining_gap(self):
        SD._pace_box_request("https://stashdb.test/graphql")
        self.clock.now += 0.1
        SD._pace_box_request("https://stashdb.test/graphql")
        self.assertEqual(self.clock.sleeps, [0.2])

    def test_different_endpoint_does_not_share_gap(self):
        SD._pace_box_request("https://stashdb.test/graphql")
        SD._pace_box_request("https://other.test/graphql")
        self.assertEqual(self.clock.sleeps, [])

    def test_sync_and_costars_share_gate(self):
        calls = []

        def http(url, method, headers, body, timeout_ms):
            calls.append(url)
            return {"data": {"queryScenes": {"count": 0, "scenes": []}}}

        SD._http_json = http
        SD._box_api("https://stashdb.test/graphql", "key", {"input": {}}, 20)
        SD._box_performer_profiles("https://stashdb.test/graphql", "key", ["p1"])
        self.assertEqual(len(calls), 2)
        self.assertEqual(self.clock.sleeps, [SD.BOX_REQUEST_GAP_MS / 1000.0])


if __name__ == "__main__":
    unittest.main()
