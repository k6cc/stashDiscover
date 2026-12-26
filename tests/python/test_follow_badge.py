# -*- coding: utf-8 -*-
"""关注轮询后端化：共享角标计算、计时重置、跨设备一致性与 worker due 判定。"""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from support import load_backend, manifest_version  # noqa: E402

SD = load_backend(manifest_version())
SD.set_today("2026-12-13")

HOST = "stashdb.org"
EP = "https://stashdb.org/graphql"
EP2 = "https://femdb.example/graphql"


def scene(sid, date, performers=("p1",)):
    return {
        "id": sid,
        "title": "T-" + sid,
        "release_date": date,
        "performers": [
            {"performer": {"id": pid, "name": "Perf " + pid, "gender": "FEMALE"}}
            for pid in performers
        ],
    }


def box_row(ep=EP, name="stashdb"):
    return {"name": name, "endpoint": ep, "api_key": "k"}


class FollowBadgeBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        SD.set_data_root(self.tmp.name)
        SD.set_today("2026-12-13")

    def tearDown(self):
        SD.set_data_root(None)

    def meta(self, name, data, rev=1):
        SD.meta_save(name, rev, data)

    def seed(self, scenes=None, follow=("p1", "p2"), prefs=None):
        scenes = scenes if scenes is not None else [
            scene("s1", "2026-12-10", ("p1",)),
            scene("s2", "2026-12-09", ("p1", "p2")),
            scene("s-read", "2026-12-08", ("p1",)),
            scene("s-ign", "2026-12-07", ("p1",)),
            scene("s-owned", "2026-12-11", ("p1",)),
            scene("s-old", "2026-10-01", ("p1",)),
            scene("s-prev", "2026-12-20", ("p1",)),
            scene("s-prev2", "2026-12-15", ("p1", "p2")),
        ]
        SD.ingest(HOST, scenes, mode="full", window=30, scope="perf")
        follows = {}
        for pid in follow:
            follows[pid] = {"stashId": pid, "endpoint": EP, "name": "Perf " + pid}
        self.meta("follow", {"performers": follows})
        self.meta("read", {"marks": {
            (EP + ":s-read").lower(): 1000,
        }})
        self.meta("ignore", {
            "performers": {},
            "scenes": {(EP + ":s-ign").lower(): {"at": 1000}},
        })
        self.meta("prefs", {
            "prefs": {"source": prefs or EP, "recentDays": 30,
                      "notifyPreviewScenes": False},
            "import": {"scene": {}, "performer": {}},
            "notify": True,
        })

    def gql(self, boxes=None, owned=()):
        boxes = [box_row()] if boxes is None else boxes
        owned_rows = [
            {"stash_ids": [{"endpoint": EP, "stash_id": sid}]} for sid in owned
        ]

        def run(query):
            if "stashBoxes" in query:
                return {"configuration": {"general": {"stashBoxes": boxes}}}
            if "findScenes" in query:
                return {"findScenes": {"scenes": owned_rows}}
            if "findPerformers" in query:
                return {"findPerformers": {"performers": [
                    {"id": "1", "stash_ids": [{"endpoint": EP,
                        "stash_id": "11111111-1111-4111-8111-111111111111"}]}
                ]}}
            if "findStudios" in query:
                return {"findStudios": {"studios": []}}
            return {}

        return run


class FollowBadgeComputeTests(FollowBadgeBase):
    def test_unread_matches_frontend_rules(self):
        self.seed()
        docs = SD._follow_docs()
        box = {"host": HOST, "endpoint": EP}
        owned = [(EP + ":s-owned").lower()]
        unread, gen_at = SD._follow_compute_unread(box, docs, owned_keys=owned)
        # p1: s1,s2,s-prev2(预告不计) = 2；p2: s2 = 1；已读/忽略/已入库/超窗/预告全部排除
        self.assertEqual(unread, 3)
        self.assertGreater(gen_at, 0)

    def test_preview_counted_adds_preview_scenes(self):
        self.seed()
        self.meta("prefs", {
            "prefs": {"source": EP, "recentDays": 30, "notifyPreviewScenes": True},
            "import": {"scene": {}, "performer": {}},
            "notify": True,
        })
        docs = SD._follow_docs()
        box = {"host": HOST, "endpoint": EP}
        unread, _ = SD._follow_compute_unread(box, docs, owned_keys=[])
        # p1: s1,s2,s-owned,s-prev,s-prev2=5；p2: s2,s-prev2=2 → 7
        self.assertEqual(unread, 7)

    def test_ignored_performer_group_excluded(self):
        self.seed()
        self.meta("ignore", {
            "performers": {(EP + ":p2").lower(): {"at": 1000}},
            "scenes": {(EP + ":s-ign").lower(): {"at": 1000}},
        })
        docs = SD._follow_docs()
        unread, _ = SD._follow_compute_unread(
            {"host": HOST, "endpoint": EP}, docs, owned_keys=[]
        )
        # p1: s1,s2,s-owned = 3；p2 被忽略
        self.assertEqual(unread, 3)

    def test_no_follow_zero(self):
        self.seed(follow=())
        docs = SD._follow_docs()
        unread, _ = SD._follow_compute_unread(
            {"host": HOST, "endpoint": EP}, docs, owned_keys=[]
        )
        self.assertEqual(unread, 0)

    def test_owned_codes_filter_same_code_when_dedupe_enabled(self):
        coded = scene("s-code", "2026-12-10", ("p1",))
        coded["code"] = "ABC-001"
        self.seed(scenes=[coded], follow=("p1",))
        docs = SD._follow_docs()
        box = {"host": HOST, "endpoint": EP}
        unread, _ = SD._follow_compute_unread(box, docs, owned_keys=[])
        self.assertEqual(unread, 1)
        unread, _ = SD._follow_compute_unread(
            box, docs, owned_keys=[], owned_codes=["abc-001"]
        )
        self.assertEqual(unread, 0)

    def test_owned_scan_queries_codes_only_when_dedupe_enabled(self):
        queries = []

        def gql(query):
            queries.append(query)
            return {
                "findScenes": {"scenes": [{
                    "code": "ABC-001",
                    "stash_ids": [{"endpoint": EP, "stash_id": "s1"}],
                }]}
            }

        plain = SD._follow_owned_scan(gql, False)
        self.assertNotIn("code stash_ids", queries[-1])
        self.assertEqual(plain["codes"], [])
        coded = SD._follow_owned_scan(gql, True)
        self.assertIn("code stash_ids", queries[-1])
        self.assertEqual(coded["codes"], ["abc-001"])
        self.assertEqual(coded["keys"], [(EP + ":s1").lower()])


class FollowBadgeAliasTests(FollowBadgeBase):
    ALIAS = "stashdb"

    def test_endpoint_alias_helpers(self):
        self.assertTrue(SD._same_box_endpoint(self.ALIAS, EP))
        self.assertTrue(SD._same_box_endpoint("https://www.stashdb.org/graphql", EP))
        self.assertTrue(SD._same_box_endpoint("http://stashdb.org/graphql", EP))
        self.assertFalse(SD._same_box_endpoint(EP2, EP))
        self.assertTrue(SD._same_box_endpoint("", ""))
        self.assertFalse(SD._same_box_endpoint("", EP))

    def test_follow_target_matches_alias_endpoint_and_ignored_performer(self):
        self.seed()
        self.meta("follow", {"performers": {
            "p1": {"stashId": "p1", "endpoint": self.ALIAS, "name": "Perf p1"},
            "p2": {"stashId": "p2", "endpoint": EP, "name": "Perf p2"},
        }})
        self.meta("ignore", {
            "performers": {(EP + ":p2").lower(): {"at": 1000}},
            "scenes": {(EP + ":s-ign").lower(): {"at": 1000}},
        })
        docs = SD._follow_docs()
        # 选中的源是规范端点：关注记录里写成别名/规范端点都算，p2 被忽略
        self.assertEqual(SD._follow_target_ids(docs, EP), ["p1"])
        # 反过来用别名端点查询，也能识别规范端点记录
        self.assertEqual(SD._follow_target_ids(docs, self.ALIAS), ["p1"])

    def test_unread_matches_alias_keys_in_ignore_owned_read(self):
        self.seed()
        self.meta("follow", {"performers": {
            "p1": {"stashId": "p1", "endpoint": self.ALIAS, "name": "Perf p1"},
            "p2": {"stashId": "p2", "endpoint": EP, "name": "Perf p2"},
        }})
        self.meta("read", {"marks": {(self.ALIAS + ":s-read").lower(): 1000}})
        self.meta("ignore", {
            "performers": {},
            "scenes": {(self.ALIAS + ":s-ign").lower(): {"at": 1000}},
        })
        docs = SD._follow_docs()
        owned = [(self.ALIAS + ":s-owned").lower()]
        unread, _ = SD._follow_compute_unread(
            {"host": HOST, "endpoint": EP}, docs, owned_keys=owned
        )
        # 与精确键同口径：p1 s1,s2 + p2 s2 = 3；别名键的已读/忽略/已入库照样排除
        self.assertEqual(unread, 3)

    def test_follow_pick_box_matches_alias_prefs_source(self):
        boxes = SD._follow_boxes([box_row(EP, "stashdb")])
        picked = SD._follow_pick_box(boxes, self.ALIAS)
        self.assertIsNotNone(picked)
        self.assertEqual(picked["endpoint"], EP)


class FollowBadgeSharedTests(FollowBadgeBase):
    def test_badge_get_shared_snapshot_immediate_across_clients(self):
        self.seed()
        g = self.gql(owned=("s-owned",))
        now = 1_800_000_000_000
        first = SD.do_follow_badge_get({}, gql=g, now_ms=now)
        second = SD.do_follow_badge_get({}, gql=g, now_ms=now + 1234)
        self.assertEqual(first["unread"], 3)
        self.assertEqual(second["unread"], first["unread"])
        self.assertEqual(second["host"], HOST)
        self.assertEqual(second["updatedAt"], now)
        on_disk = SD.follow_badge_load()
        self.assertEqual(on_disk["unread"], 3)
        self.assertEqual(on_disk["signature"], first and SD._follow_signature(
            {"host": HOST, "endpoint": EP}, SD._follow_docs()
        ))

    def test_badge_get_recomputes_when_server_meta_changes(self):
        self.seed()
        g = self.gql()
        now = 1_800_000_000_000
        first = SD.do_follow_badge_get({}, gql=g, now_ms=now)
        self.assertEqual(first["unread"], 4)  # p1 s1,s2,s-owned + p2 s2
        SD.meta_save("read", 2, {"marks": {
            (EP + ":s1").lower(): 2000,
            (EP + ":s2").lower(): 2000,
            (EP + ":s-owned").lower(): 2000,
            (EP + ":s-read").lower(): 2000,
        }})
        second = SD.do_follow_badge_get({}, gql=g, now_ms=now + 10)
        self.assertEqual(second["unread"], 0)
        self.assertEqual(second["lastAt"], first["lastAt"])

    def test_source_switch_clears_timer_for_new_source(self):
        self.seed()
        g = self.gql()
        now = 1_800_000_000_000
        first = SD.do_follow_badge_get({}, gql=g, now_ms=now)
        self.assertEqual(first["lastAt"], 0)
        SD._follow_badge_save({
            **SD.follow_badge_load(), "lastAt": now, "nextAt": now + SD.FOLLOW_POLL_MS,
        })
        self.meta("prefs", {
            "prefs": {"source": EP2, "recentDays": 30},
            "import": {"scene": {}, "performer": {}},
            "notify": True,
        }, rev=2)
        g2 = self.gql(boxes=[box_row(EP, "stashdb"), box_row(EP2, "femdb")])
        out = SD.do_follow_badge_get({}, gql=g2, now_ms=now + 5000)
        self.assertEqual(out["endpoint"], EP2)
        self.assertEqual(out["lastAt"], 0)
        self.assertEqual(out["unread"], 0)

    def test_sync_fetch_resets_timer_and_returns_badge(self):
        self.seed()
        g = self.gql(owned=("s-owned",))

        def http(url, method, headers, body, timeout_ms):
            return {"data": {"queryScenes": {"count": 2, "scenes": [
                scene("s1", "2026-12-10", ("p1",)),
                scene("s2", "2026-12-09", ("p1", "p2")),
            ]}}}

        out = SD.do_sync_fetch({"syncMode": "full", "windowDays": 30}, gql=g, http=http)
        self.assertTrue(out["sources"][0]["ok"])
        badge = out.get("badge")
        self.assertIsNotNone(badge)
        self.assertEqual(badge["unread"], 3)
        self.assertGreater(badge["lastAt"], 0)
        self.assertEqual(badge["nextAt"], badge["lastAt"] + SD.FOLLOW_POLL_MS)
        saved = SD.follow_badge_load()
        self.assertEqual(saved["lastAt"], badge["lastAt"])
        self.assertEqual(saved["nextAt"], saved["lastAt"] + SD.FOLLOW_POLL_MS)

    def test_manual_refresh_resets_six_hour_timer_forward(self):
        self.seed()
        docs = SD._follow_docs()
        box = {"host": HOST, "endpoint": EP}
        old = 1_800_000_000_000
        SD._follow_recompute(box, docs, owned_keys=[], reset_timer=True,
                             source="refresh", now_ms=old)
        self.assertEqual(SD.follow_badge_load()["nextAt"], old + SD.FOLLOW_POLL_MS)
        later = old + 2 * 3600 * 1000
        SD._follow_recompute(box, docs, owned_keys=[], reset_timer=True,
                             source="refresh", now_ms=later)
        saved = SD.follow_badge_load()
        self.assertEqual(saved["lastAt"], later)
        self.assertEqual(saved["nextAt"], later + SD.FOLLOW_POLL_MS)


class FollowWorkerTests(FollowBadgeBase):
    def test_worker_waits_until_six_hours_due(self):
        self.seed()
        now = 1_800_000_000_000
        SD._follow_recompute(
            {"host": HOST, "endpoint": EP}, SD._follow_docs(), owned_keys=[],
            reset_timer=True, source="refresh", now_ms=now,
        )
        g = self.gql()
        with mock.patch.object(SD, "_follow_poll_now") as poll:
            out = SD.follow_worker_step(g, now_ms=now + SD.FOLLOW_POLL_MS - 1)
            self.assertFalse(out["polled"])
            poll.assert_not_called()
            out2 = SD.follow_worker_step(g, now_ms=now + SD.FOLLOW_POLL_MS)
            poll.assert_called_once()
            self.assertTrue(out2.get("ok"))

    def test_worker_poll_without_follow_writes_timer_but_no_network_timing(self):
        self.seed(follow=())
        g = self.gql()
        now = 1_800_000_000_000
        out = SD.follow_worker_step(g, now_ms=now)
        self.assertTrue(out["ok"])
        self.assertTrue(out["polled"])
        saved = SD.follow_badge_load()
        self.assertEqual(saved["unread"], 0)
        self.assertEqual(saved["lastAt"], now)
        self.assertEqual(saved["nextAt"], now + SD.FOLLOW_POLL_MS)
        # 没有关注演员时不会请求源站：不伪造「关注轮询」网络耗时
        self.assertEqual(saved["lastPollAt"], 0)
        self.assertEqual(saved["lastMs"], 0)
        self.assertFalse(saved["lastOk"])
        shared = SD.do_follow_badge_get({}, gql=g, now_ms=now + 100)
        self.assertEqual(shared["lastPollAt"], 0)
        self.assertFalse(shared["lastOk"])
        self.assertEqual(shared["lastMs"], 0)

    def test_worker_poll_source_success_records_fetch_ms(self):
        self.seed()
        g = self.gql()
        now = 1_800_000_000_000
        SD._follow_recompute(
            {"host": HOST, "endpoint": EP}, SD._follow_docs(), owned_keys=[],
            reset_timer=True, source="refresh", now_ms=now - SD.FOLLOW_POLL_MS,
        )
        fake_sync = {"sources": [{"host": HOST, "scope": "perf", "ok": True, "fetchMs": 236}]}
        with mock.patch.object(SD, "do_sync_fetch", return_value=fake_sync):
            out = SD._follow_poll_now(g, now_ms=now)
        self.assertTrue(out["ok"])
        self.assertTrue(out["polled"])
        self.assertTrue(out["badge"]["lastOk"])
        self.assertEqual(out["badge"]["lastPollAt"], now)
        self.assertEqual(out["badge"]["lastMs"], 236)
        saved = SD.follow_badge_load()
        self.assertEqual(saved["lastMs"], 236)
        self.assertEqual(saved["lastPollAt"], now)
        self.assertTrue(saved["lastOk"])

    def test_worker_poll_source_failure_records_failed_fetch_ms(self):
        self.seed()
        g = self.gql()
        now = 1_800_000_000_000
        fake_sync = {"sources": [{"host": HOST, "scope": "perf", "ok": False, "fetchMs": 512}]}
        with mock.patch.object(SD, "do_sync_fetch", return_value=fake_sync):
            out = SD._follow_poll_now(g, now_ms=now)
        self.assertFalse(out["ok"])
        self.assertEqual(out["error"], "source-fetch-failed")
        self.assertFalse(out["badge"]["lastOk"])
        self.assertEqual(out["badge"]["lastPollAt"], now)
        self.assertEqual(out["badge"]["lastMs"], 512)
        shared = SD.do_follow_badge_get({}, gql=g, now_ms=now + 100)
        self.assertFalse(shared["lastOk"])
        self.assertEqual(shared["lastPollAt"], now)
        self.assertEqual(shared["lastMs"], 512)

    def test_worker_single_instance_lock_and_script_present(self):
        script = Path(SD.__file__).parent / "follow_worker.py"
        self.assertTrue(script.is_file())
        self.assertFalse(SD._follow_worker_active())
        with SD._cross_lock(SD.FOLLOW_WORKER_LOCK, timeout=0):
            self.assertTrue(SD._follow_worker_active())
        self.assertFalse(SD._follow_worker_active())

    def test_ensure_worker_spawns_detached_once(self):
        with (
            mock.patch.object(SD, "_follow_worker_active", return_value=False),
            mock.patch.object(SD.subprocess, "Popen") as popen,
        ):
            out = SD._follow_ensure_worker({"server_connection": {"Dir": self.tmp.name}})
        self.assertTrue(out["started"])
        self.assertTrue(out["alive"])
        args = popen.call_args.args[0]
        self.assertTrue(str(args[0]).lower().endswith("python.exe") or "python" in str(args[0]).lower())
        self.assertTrue(str(args[1]).endswith("follow_worker.py"))

    def test_worker_run_once_without_follow_returns_result(self):
        self.seed(follow=())
        g = self.gql()
        with mock.patch.object(SD, "_server_gql", return_value=g):
            out = SD.run_follow_worker({"Dir": self.tmp.name}, once=True)
        self.assertTrue(out["ok"])
        self.assertTrue(out["polled"])

    def test_follow_poll_queries_only_followed_and_backfills_shared_mirror(self):
        self.seed(scenes=[scene("s-old", "2026-12-10", ("p1",))], follow=("p1",))
        now = 1_800_000_000_000
        SD._follow_poll_state_save(HOST, EP, "2026-12-11", now - 1000, now_ms=now)
        d = SD._scope_dir(HOST, "perf")
        cat_before = SD._load_catalog(d)
        seen = []

        def http(url, method, headers, body, timeout_ms):
            inp = json.loads(body)["variables"]["input"]
            seen.append(inp)
            return {"data": {"queryScenes": {"count": 2, "scenes": [
                scene("s-new", "2026-12-12", ("p1",)),
                scene("s-old", "2026-12-10", ("p1",)),
            ]}}}

        with mock.patch.object(SD, "_http_json", side_effect=http):
            out = SD._follow_poll_now(self.gql(), now_ms=now)
        self.assertTrue(out["ok"])
        self.assertTrue(out["polled"])
        self.assertEqual(len(seen), 1)
        self.assertEqual(seen[0]["performers"]["value"], ["p1"])
        self.assertEqual(seen[0]["date"]["value"], "2026-12-10")
        self.assertEqual(out["badge"]["unread"], 2)
        cat_after = SD._load_catalog(d)
        self.assertEqual(cat_after["generatedAt"], cat_before["generatedAt"])
        self.assertGreater(cat_after["rev"], cat_before["rev"])
        ids = set()
        for meta in cat_after["chunks"]:
            ch = SD._read_chunk(d, meta["key"]) or {}
            ids.update(str(sc.get("id")) for sc in ch.get("scenes") or [])
        self.assertTrue({"s-old", "s-new"}.issubset(ids))
        poll_state = SD._follow_poll_state_load()
        self.assertEqual(poll_state["watermark"], "2026-12-12")
        self.assertEqual(poll_state["fullAt"], now - 1000)
        self.assertEqual(poll_state["at"], now)

    def test_follow_poll_first_run_and_seven_day_reconcile_use_full_window(self):
        self.seed(scenes=[scene("s-old", "2026-12-10", ("p1",))], follow=("p1",))
        now = 1_800_000_000_000
        seen = []

        def http(url, method, headers, body, timeout_ms):
            inp = json.loads(body)["variables"]["input"]
            seen.append(inp)
            return {"data": {"queryScenes": {"count": 1, "scenes": [
                scene("s-new", "2026-12-11", ("p1",))]}}}

        with mock.patch.object(SD, "_http_json", side_effect=http):
            out = SD._follow_poll_now(self.gql(), now_ms=now)
        self.assertTrue(out["ok"])
        self.assertEqual(seen[0]["date"]["value"], "2026-11-13")
        self.assertEqual(SD._follow_poll_state_load()["fullAt"], now)

        later = now + SD.FOLLOW_POLL_MS
        SD._follow_poll_state_save(
            HOST, EP, "2026-12-11", later - SD.FOLLOW_RECONCILE_MS - 1, now_ms=later)
        seen.clear()
        with mock.patch.object(SD, "_http_json", side_effect=http):
            out2 = SD._follow_poll_now(self.gql(), now_ms=later)
        self.assertTrue(out2["ok"])
        self.assertEqual(seen[0]["date"]["value"], "2026-11-13")
        self.assertEqual(SD._follow_poll_state_load()["fullAt"], later)


class FollowWorkerLogTests(FollowBadgeBase):
    def test_worker_log_rotates_at_256kb(self):
        log = Path(SD._follow_data_file("follow-worker.log", self.tmp.name))
        log.write_text("x" * (SD.FOLLOW_WORKER_LOG_MAX + 10), encoding="utf-8")
        SD._follow_worker_log("hello rotation", self.tmp.name)
        rotated = Path(str(log) + ".1")
        self.assertTrue(rotated.is_file())
        self.assertGreaterEqual(rotated.stat().st_size, SD.FOLLOW_WORKER_LOG_MAX)
        self.assertIn("hello rotation", log.read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()
