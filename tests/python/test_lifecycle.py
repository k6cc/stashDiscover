# -*- coding: utf-8 -*-
"""演员 / 场景生命周期：补档孤儿改链、手动推送校验、B 型 stash_ids、镜像演员增删同步。"""
import datetime
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from support import ROOT, load_backend, manifest_version  # noqa: E402

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


def make_scene(sid, date, performers=("p1",)):
    return {
        "id": sid,
        "title": "T-" + sid,
        "code": "C-" + sid,
        "details": "",
        "release_date": date,
        "production_date": "",
        "duration": 100,
        "director": "",
        "urls": [],
        "studio": {"id": "s1", "name": "Studio"},
        "performers": [
            {"as": "", "performer": {"id": pid, "name": "Perf " + pid, "gender": "FEMALE"}}
            for pid in performers
        ],
        "tags": [],
        "images": [],
    }


class BackfillLifecycleTests(unittest.TestCase):
    def setUp(self):
        self.engine_mod = load_backend(manifest_version())
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def _ctx(self):
        from backend.backfill import engine

        return engine.Ctx({"server_connection": {}, "args": {}})

    # ── D1：downloaded 原场景被删，改链到新扫描场景 ────────────────────────
    def test_downloaded_scene_deleted_rehomes_record_to_scanned_scene(self):
        from backend.backfill import engine

        ctx = self._ctx()
        queries = []

        def fake_gql(query, variables=None):
            queries.append(query)
            v = variables or {}
            if "findFiles" in query:
                return {
                    "findFiles": {
                        "files": [
                            {"id": "f1", "path": "/lib/a.mp4", "scenes": [{"id": "new9"}]}
                        ]
                    }
                }
            if "findScene" in query and str(v.get("id")) == "old1":
                return {"findScene": None}
            if "findScene" in query and str(v.get("id")) == "new9":
                return {"findScene": {"id": "new9", "files": [{"id": "f1", "path": "/lib/a.mp4"}]}}
            if "sceneMerge" in query:
                raise AssertionError("原场景已删时不应再尝试 sceneMerge")
            raise AssertionError("unexpected query: " + query)

        ctx.gql = fake_gql
        st = {
            "scenes": {
                "old1": {
                    "id": "old1",
                    "status": "downloaded",
                    "code": "C-1",
                    "chosen": {"hash": "h1", "title": "rel"},
                }
            }
        }
        from backend.backfill import history

        appended = []
        with mock.patch.object(
            history, "append_history", side_effect=lambda _ctx, entry: appended.append(entry)
        ):
            out = engine._link_scanned_files(ctx, st, "old1", ["/lib/a.mp4"], found={"/lib/a.mp4": "f1"})
        self.assertTrue(out["ok"])
        self.assertEqual(out["sceneId"], "new9")
        self.assertEqual(out["link"], "rehome")
        self.assertEqual(appended[0]["kind"], "linked")
        self.assertEqual(appended[0]["sceneId"], "new9")
        self.assertEqual(appended[0]["code"], "C-1")
        self.assertNotIn("old1", st["scenes"])
        rec = st["scenes"]["new9"]
        self.assertEqual(rec["id"], "new9")
        self.assertEqual(rec["status"], "imported")
        self.assertEqual(rec["code"], "C-1")

    # ── 第一批 3：手动推送前校验场景存在 ──────────────────────────────────
    def test_push_scene_drops_task_when_scene_deleted(self):
        from backend.backfill import engine

        ctx = self._ctx()
        st = {"scenes": {"42": {"id": "42", "status": "matched", "candidates": []}}}
        with (
            mock.patch.object(engine, "_scene_exists", return_value=False),
            mock.patch.object(engine, "drop_scene_torrents") as dropped,
            mock.patch.object(engine, "save_state") as saved,
        ):
            with self.assertRaises(RuntimeError):
                engine.push_scene(ctx, st, "42", 0)
        self.assertNotIn("42", st["scenes"])
        self.assertEqual(dropped.call_count, 1)
        self.assertEqual(saved.call_count, 1)

    def test_scene_exists_error_keeps_record(self):
        from backend.backfill import engine

        ctx = self._ctx()

        def bad_gql(*_args, **_kwargs):
            raise RuntimeError("stash down")

        ctx.gql = bad_gql
        st = {"scenes": {"42": {"id": "42", "status": "matched", "candidates": []}}}
        self.assertTrue(engine._ensure_scene_for_push(ctx, st, "42"))
        self.assertIn("42", st["scenes"])

    def test_push_scene_archives_task_when_scene_has_files(self):
        from backend.backfill import engine, history

        ctx = self._ctx()
        ctx.gql = lambda q, v=None: {
            "findScene": {"id": "42", "files": [{"id": "f1"}]}
        }
        st = {"scenes": {"42": {"id": "42", "status": "matched", "candidates": []}}}
        with (
            mock.patch.object(engine, "drop_scene_torrents") as dropped,
            mock.patch.object(engine, "save_state") as saved,
            mock.patch.object(history, "append_history") as appended,
        ):
            self.assertFalse(engine._ensure_scene_for_push(ctx, st, "42"))
        self.assertNotIn("42", st["scenes"])
        self.assertEqual(dropped.call_count, 1)
        self.assertEqual(saved.call_count, 1)
        entry = appended.call_args[0][1]
        self.assertEqual(entry["reason"], "已有文件")
        self.assertEqual(entry["deletedFrom"], "待推送")

    def test_push_scene_keeps_task_when_files_query_fails(self):
        from backend.backfill import engine

        ctx = self._ctx()

        def flaky_gql(query, _variables=None):
            if "files" in query:
                raise RuntimeError("stash hiccup")
            return {"findScene": {"id": "42"}}

        ctx.gql = flaky_gql
        st = {"scenes": {"42": {"id": "42", "status": "matched", "candidates": []}}}
        self.assertTrue(engine._ensure_scene_for_push(ctx, st, "42"))
        self.assertIn("42", st["scenes"])

    def test_capture_cleanup_archives_scene_with_files(self):
        from backend.backfill import engine, history

        ctx = self._ctx()

        def fake_gql(query, variables=None):
            v = variables or {}
            if "ids" in v:
                return {"findScenes": {"scenes": [{"id": "42", "files": [{"id": "f1"}]}]}}
            return {"findScenes": {"scenes": []}}

        ctx.gql = fake_gql
        st = {"scenes": {"42": {"id": "42", "status": "matched"}}}
        with (
            mock.patch.object(engine, "drop_scene_torrents") as dropped,
            mock.patch.object(history, "append_history") as appended,
        ):
            engine.capture_scenes(ctx, st)
        self.assertNotIn("42", st["scenes"])
        self.assertEqual(dropped.call_count, 1)
        self.assertEqual(appended.call_args[0][1]["reason"], "已有文件")

    # ── 第一批 4：B 型 link_ready 回填 scene / studio / performer stash_ids ─
    def test_b_type_link_ready_backfills_stash_ids(self):
        from backend.backfill import engine, history, subs

        ctx = self._ctx()
        calls = []

        def fake_gql(query, variables=None):
            v = variables or {}
            calls.append((query, v))
            if "stashBoxes" in query:
                return {
                    "configuration": {
                        "general": {
                            "stashBoxes": [{"endpoint": "https://javstash.org/graphql"}]
                        }
                    }
                }
            if "findScenes" in query:
                return {
                    "findScenes": {
                        "scenes": [
                            {
                                "id": "99",
                                "title": "Scene Title",
                                "code": "C-1",
                                "date": "2026-01-01",
                                "files": [{"id": "f1"}],
                                "stash_ids": [
                                    {"endpoint": "https://other.test/graphql", "stash_id": "old"}
                                ],
                            }
                        ]
                    }
                }
            if "findStudios" in query:
                return {"findStudios": {"studios": [{"id": "st1", "stash_ids": []}]}}
            if "findPerformers" in query:
                name = ((v.get("f") or {}).get("name") or {}).get("value")
                if name == "Alice":
                    return {"findPerformers": {"performers": [{"id": "pf1", "stash_ids": []}]}}
                return {"findPerformers": {"performers": []}}
            if "findScene" in query and "stash_ids" in query:
                return {
                    "findScene": {
                        "stash_ids": [
                            {"endpoint": "https://other.test/graphql", "stash_id": "old"}
                        ]
                    }
                }
            if "sceneUpdate" in query:
                return {"sceneUpdate": {"id": "99"}}
            if "studioUpdate" in query:
                return {"studioUpdate": {"id": "st1"}}
            if "performerUpdate" in query:
                return {"performerUpdate": {"id": "pf1"}}
            if "performerCreate" in query:
                return {"performerCreate": {"id": "pf2"}}
            raise AssertionError("unexpected query: " + query)

        ctx.gql = fake_gql
        st = engine.load_state(ctx)
        subs.subscribe(
            ctx,
            st,
            [
                {
                    "host": "javstash.org",
                    "remoteId": "scene-remote",
                    "code": "C-1",
                    "title": "Scene Title",
                    "studio": "Studio X",
                    "studioId": "studio-remote",
                    "performers": [
                        {"name": "Alice", "id": "alice-source"},
                        {"name": "Bob", "id": "bob-source"},
                    ],
                }
            ],
        )
        key = "src:javstash.org:scene-remote"
        st["scenes"][key]["status"] = "downloaded"
        appended = []
        with mock.patch.object(
            history, "append_history", side_effect=lambda _ctx, entry: appended.append(entry)
        ):
            out = subs.link_ready(ctx, st, key)
        self.assertTrue(out["ok"])
        self.assertEqual(out["sceneId"], "99")
        self.assertNotIn(key, st["scenes"])
        self.assertNotIn(key, st["subs"])

        scene_input = next(v["input"] for q, v in calls if "sceneUpdate" in q)
        self.assertEqual(
            scene_input["stash_ids"],
            [
                {"endpoint": "https://other.test/graphql", "stash_id": "old"},
                {"endpoint": "https://javstash.org/graphql", "stash_id": "scene-remote"},
            ],
        )
        self.assertEqual(scene_input["studio_id"], "st1")
        self.assertEqual(scene_input["performer_ids"], ["pf1", "pf2"])
        studio_input = next(v["input"] for q, v in calls if "studioUpdate" in q)
        self.assertEqual(
            studio_input["stash_ids"],
            [{"endpoint": "https://javstash.org/graphql", "stash_id": "studio-remote"}],
        )
        alice_input = next(
            v["input"] for q, v in calls if "performerUpdate" in q
        )
        self.assertEqual(
            alice_input["stash_ids"],
            [{"endpoint": "https://javstash.org/graphql", "stash_id": "alice-source"}],
        )
        bob_input = next(v["input"] for q, v in calls if "performerCreate" in q)
        self.assertEqual(
            bob_input["stash_ids"],
            [{"endpoint": "https://javstash.org/graphql", "stash_id": "bob-source"}],
        )
        self.assertEqual(appended[0]["sceneId"], "99")
        self.assertEqual(appended[0]["studioId"], "studio-remote")
        self.assertEqual(appended[0]["performerIds"]["Bob"], "bob-source")


class MirrorActorLifecycleTests(unittest.TestCase):
    HOST = "stashdb.org"
    EP = "https://stashdb.org/graphql"
    P1 = "11111111-1111-1111-1111-111111111111"
    P2 = "22222222-2222-2222-2222-222222222222"

    def setUp(self):
        self.sd = load_backend(manifest_version())
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.today = datetime.date.today()
        self.current = [self.P1]

    def _day(self, days):
        return (self.today - datetime.timedelta(days=days)).isoformat()

    def _gql(self, query, variables=None):
        if "stashBoxes" in query:
            return {
                "configuration": {
                    "general": {
                        "stashBoxes": [
                            {"name": "StashDB", "endpoint": self.EP, "api_key": "k"}
                        ]
                    }
                }
            }
        if "findPerformers" in query:
            return {
                "findPerformers": {
                    "performers": [
                        {
                            "id": "local",
                            "name": "x",
                            "stash_ids": [
                                {"endpoint": self.EP, "stash_id": pid} for pid in self.current
                            ],
                        }
                    ]
                }
            }
        return {}

    def _catalog(self, root):
        d = self.sd._scope_dir(self.HOST, "perf", root)
        with open(os.path.join(d, "catalog.json"), encoding="utf-8") as f:
            return json.load(f)

    def _scene_ids(self, root):
        d = self.sd._scope_dir(self.HOST, "perf", root)
        cat = self._catalog(root)
        ids = set()
        for meta in cat["chunks"]:
            with open(os.path.join(d, "chunk-%s.json" % meta["key"]), encoding="utf-8") as f:
                ch = json.load(f)
            ids.update(sc["id"] for sc in ch["scenes"])
        return ids

    def test_actor_added_fetches_window_and_removed_drops_exclusive_scene(self):
        root = self.tmp.name
        self.sd.ingest(
            self.HOST,
            [make_scene("s_base", self._day(3), (self.P1,))],
            mode="full",
            window=30,
            spill=7,
            extra={"linkedIds": [self.P1]},
            root=root,
        )
        calls = []

        def fake_box(ep, key, ids, since, timeout, kind="performers", http=None, known_ids=None, rpm=None):
            calls.append({"ids": list(ids), "since": since})
            if list(ids) == [self.P2]:
                return [make_scene("s_old", self._day(12), (self.P2,))]
            return [make_scene("s_new", self._day(1), (self.P1,))]

        self.current = [self.P1, self.P2]
        with mock.patch.object(self.sd, "_box_scenes", side_effect=fake_box):
            out = self.sd.do_sync_fetch(
                {"syncMode": "incr", "windowDays": 30},
                gql=self._gql,
                http=None,
                root=root,
            )
        self.assertTrue(out["sources"][0]["ok"])
        self.assertEqual(out["sources"][0]["actorAdded"], 1)
        self.assertEqual(out["sources"][0]["removedRows"], 0)
        floor = self._day(30)
        self.assertTrue(
            any(c["ids"] == [self.P2] and c["since"] == floor for c in calls),
            calls,
        )
        ids = self._scene_ids(root)
        self.assertIn("s_old", ids)
        self.assertIn("s_new", ids)
        self.assertEqual(
            sorted(self._catalog(root)["linkedIds"]),
            sorted([self.P1, self.P2]),
        )

        # 删除 p2：只移除仅由 p2 支撑的 s_old，p1 场景保留
        self.current = [self.P1]
        with mock.patch.object(self.sd, "_box_scenes", side_effect=fake_box):
            out = self.sd.do_sync_fetch(
                {"syncMode": "incr", "windowDays": 30},
                gql=self._gql,
                http=None,
                root=root,
            )
        row = out["sources"][0]
        self.assertTrue(row["ok"])
        self.assertEqual(row["actorRemoved"], 1)
        self.assertEqual(row["removedRows"], 1)
        ids = self._scene_ids(root)
        self.assertNotIn("s_old", ids)
        self.assertIn("s_new", ids)
        self.assertIn("s_base", ids)
        self.assertEqual(self._catalog(root)["linkedIds"], [self.P1])

    def test_actor_added_failure_keeps_baseline_and_chunks(self):
        root = self.tmp.name
        self.sd.ingest(
            self.HOST,
            [make_scene("s_base", self._day(3), (self.P1,))],
            mode="full",
            window=30,
            spill=7,
            extra={"linkedIds": [self.P1]},
            root=root,
        )
        before = self._catalog(root)

        def fail_added(ep, key, ids, since, timeout, kind="performers", http=None, known_ids=None):
            if list(ids) == [self.P2]:
                raise RuntimeError("source down")
            return [make_scene("s_new", self._day(1), (self.P1,))]

        self.current = [self.P1, self.P2]
        with mock.patch.object(self.sd, "_box_scenes", side_effect=fail_added):
            out = self.sd.do_sync_fetch(
                {"syncMode": "incr", "windowDays": 30},
                gql=self._gql,
                http=None,
                root=root,
            )
        self.assertFalse(out["sources"][0]["ok"])
        after = self._catalog(root)
        self.assertEqual(after["linkedIds"], before["linkedIds"])
        self.assertEqual(after["rev"], before["rev"])
        self.assertEqual(self._scene_ids(root), {"s_base"})

    def test_perf_fill_new_rebuilds_missing_baseline_without_fetch(self):
        root = self.tmp.name
        self.sd.ingest(
            self.HOST,
            [make_scene("s_base", self._day(3), (self.P1,))],
            mode="full",
            window=30,
            spill=7,
            extra={},
            root=root,
        )
        self.assertNotIn("linkedIds", self._catalog(root))
        with mock.patch.object(self.sd, "_box_scenes") as box:
            out = self.sd.do_perf_fill_new(
                {
                    "host": self.HOST,
                    "endpoint": self.EP,
                    "performerIds": [self.P1],
                    "windowDays": 30,
                },
                gql=self._gql,
                root=root,
            )
        box.assert_not_called()
        self.assertFalse(out["updated"])
        self.assertEqual(out.get("skipped"), "baseline-rebuilt")
        self.assertEqual(self._catalog(root)["linkedIds"], [self.P1])

    def test_perf_fill_new_fetches_only_new_actor_and_updates_baseline(self):
        root = self.tmp.name
        self.sd.ingest(
            self.HOST,
            [make_scene("s_base", self._day(3), (self.P1,))],
            mode="full",
            window=30,
            spill=7,
            extra={"linkedIds": [self.P1]},
            root=root,
        )
        calls = []

        def fake_box(ep, key, ids, since, timeout, kind="performers", http=None, known_ids=None, rpm=None):
            calls.append({"ids": list(ids), "since": since})
            return [make_scene("s_old", self._day(12), (self.P2,))]

        with mock.patch.object(self.sd, "_box_scenes", side_effect=fake_box):
            out = self.sd.do_perf_fill_new(
                {
                    "host": self.HOST,
                    "endpoint": self.EP,
                    "performerIds": [self.P1, self.P2],
                    "windowDays": 30,
                },
                gql=self._gql,
                root=root,
            )
        self.assertTrue(out["updated"])
        self.assertEqual(out["added"], 1)
        self.assertEqual(calls[0]["ids"], [self.P2])
        self.assertEqual(calls[0]["since"], self._day(30))
        self.assertEqual(sorted(self._catalog(root)["linkedIds"]), sorted([self.P1, self.P2]))
        self.assertIn("s_old", self._scene_ids(root))

        again = self.sd.do_perf_fill_new(
            {
                "host": self.HOST,
                "endpoint": self.EP,
                "performerIds": [self.P1, self.P2],
                "windowDays": 30,
            },
            gql=self._gql,
            root=root,
        )
        self.assertFalse(again["updated"])
        self.assertEqual(len(calls), 1)

    def test_perf_fill_new_keeps_baseline_when_fetch_fails(self):
        root = self.tmp.name
        self.sd.ingest(
            self.HOST,
            [make_scene("s_base", self._day(3), (self.P1,))],
            mode="full",
            window=30,
            spill=7,
            extra={"linkedIds": [self.P1]},
            root=root,
        )

        def fail_box(*_args, **_kwargs):
            raise RuntimeError("source down")

        with mock.patch.object(self.sd, "_box_scenes", side_effect=fail_box):
            out = self.sd.do_perf_fill_new(
                {
                    "host": self.HOST,
                    "endpoint": self.EP,
                    "performerIds": [self.P1, self.P2],
                    "windowDays": 30,
                },
                gql=self._gql,
                root=root,
            )
        self.assertFalse(out["updated"])
        self.assertEqual(self._catalog(root)["linkedIds"], [self.P1])


class MirrorStudioLifecycleTests(unittest.TestCase):
    HOST = "stashdb.org"
    EP = "https://stashdb.org/graphql"
    S1 = "33333333-3333-3333-3333-333333333333"
    S2 = "44444444-4444-4444-4444-444444444444"

    def setUp(self):
        self.sd = load_backend(manifest_version())
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.today = datetime.date.today()
        self.current = [self.S1]

    def _day(self, days):
        return (self.today - datetime.timedelta(days=days)).isoformat()

    def _gql(self, query, variables=None):
        if "stashBoxes" in query:
            return {
                "configuration": {
                    "general": {
                        "stashBoxes": [
                            {"name": "StashDB", "endpoint": self.EP, "api_key": "k"}
                        ]
                    }
                }
            }
        if "findStudios" in query:
            return {
                "findStudios": {
                    "studios": [
                        {
                            "id": "local",
                            "name": "x",
                            "stash_ids": [
                                {"endpoint": self.EP, "stash_id": sid} for sid in self.current
                            ],
                        }
                    ]
                }
            }
        return {}

    def _catalog(self, root):
        d = self.sd._scope_dir(self.HOST, "studios", root)
        with open(os.path.join(d, "catalog.json"), encoding="utf-8") as f:
            return json.load(f)

    def _scene_ids(self, root):
        d = self.sd._scope_dir(self.HOST, "studios", root)
        cat = self._catalog(root)
        ids = set()
        for meta in cat["chunks"]:
            with open(os.path.join(d, "chunk-%s.json" % meta["key"]), encoding="utf-8") as f:
                ch = json.load(f)
            ids.update(sc["id"] for sc in ch["scenes"])
        return ids

    def _scene(self, sid, day, studio_id):
        sc = make_scene(sid, self._day(day))
        sc["studio"] = {"id": studio_id, "name": "Studio " + studio_id[-1]}
        return sc

    def test_studio_added_fetches_window_and_removed_drops_scenes(self):
        root = self.tmp.name
        self.sd.ingest(
            self.HOST,
            [self._scene("s_base", 3, self.S1)],
            mode="full",
            window=30,
            spill=7,
            scope="studios",
            extra={"linkedIds": [self.S1]},
            root=root,
        )
        calls = []

        def fake_box(ep, key, ids, since, timeout, kind="performers", http=None, known_ids=None, rpm=None):
            calls.append({"ids": list(ids), "since": since})
            if list(ids) == [self.S2]:
                return [self._scene("s_old", 12, self.S2)]
            return [self._scene("s_new", 1, self.S1)]

        self.current = [self.S1, self.S2]
        with mock.patch.object(self.sd, "_box_scenes", side_effect=fake_box):
            out = self.sd.do_sync_fetch(
                {"scope": "studios", "syncMode": "incr", "windowDays": 30},
                gql=self._gql,
                http=None,
                root=root,
            )
        row = out["sources"][0]
        self.assertTrue(row["ok"])
        self.assertEqual(row["actorAdded"], 1)
        self.assertEqual(row["removedRows"], 0)
        self.assertTrue(
            any(c["ids"] == [self.S2] and c["since"] == self._day(30) for c in calls),
            calls,
        )
        self.assertIn("s_old", self._scene_ids(root))
        self.assertIn("s_new", self._scene_ids(root))
        self.assertEqual(sorted(self._catalog(root)["linkedIds"]), sorted([self.S1, self.S2]))

        self.current = [self.S1]
        with mock.patch.object(self.sd, "_box_scenes", side_effect=fake_box):
            out = self.sd.do_sync_fetch(
                {"scope": "studios", "syncMode": "incr", "windowDays": 30},
                gql=self._gql,
                http=None,
                root=root,
            )
        row = out["sources"][0]
        self.assertTrue(row["ok"])
        self.assertEqual(row["actorRemoved"], 1)
        self.assertEqual(row["removedRows"], 1)
        ids = self._scene_ids(root)
        self.assertNotIn("s_old", ids)
        self.assertIn("s_new", ids)
        self.assertIn("s_base", ids)
        self.assertEqual(self._catalog(root)["linkedIds"], [self.S1])


if __name__ == "__main__":
    unittest.main()

