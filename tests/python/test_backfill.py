"""补档引擎已随 3.0 内嵌：入口分发、记录裁剪、重新订阅、任务声明的契约测试。"""

import io
import json
import os
import re
import sys
import tempfile
import time
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from support import MANIFEST, ROOT, load_backend

if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))


class BackfillDispatchTests(unittest.TestCase):
    def setUp(self):
        self.backend = load_backend("9.9.9")
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def _payload(self, mode, **args):
        return {"server_connection": {}, "args": {"mode": mode, **args}}

    def test_engine_imports_from_dist_layout(self):
        from backend.backfill import engine, ops

        self.assertIn("bootstrap", engine.OPS)
        self.assertTrue(callable(ops.run))
        self.assertEqual(engine.DATA_SUBDIR, "backfill")

    def test_version_injected_into_engine(self):
        from backend.backfill import engine, ops

        with mock.patch.object(engine, "load_state", return_value={"control": {}}):
            with mock.patch.object(engine, "data_dir", return_value=self.tmp.name):
                ops.run(self._payload("backfill_control"), "9.9.9")
        self.assertEqual(engine.PLUGIN_VERSION, "9.9.9")

    def test_control_defaults_all_off(self):
        from backend.backfill import engine, ops

        with mock.patch.object(engine, "data_dir", return_value=self.tmp.name):
            out = ops.run(self._payload("backfill_control"), "9.9.9")
        ctrl = out["control"]
        self.assertTrue(ctrl["enabled"])
        self.assertFalse(ctrl["autoSearch"])
        self.assertFalse(ctrl["autoPush"])
        self.assertFalse(ctrl["autoImport"])

    def test_master_switch_can_disable_backfill_and_tick(self):
        from backend.backfill import engine, ops

        with mock.patch.object(engine, "data_dir", return_value=self.tmp.name):
            out = ops.run(self._payload("backfill_control"), "9.9.9")
            self.assertTrue(out["control"]["enabled"])
            out = ops.run(
                self._payload("backfill_control", save="1", enabled=False),
                "9.9.9",
            )
            self.assertFalse(out["control"]["enabled"])
        with (
            mock.patch.object(engine, "load_state", return_value={"control": {"enabled": False}}),
            mock.patch.object(engine, "daemon_status", return_value={"alive": False}),
        ):
            tick = engine.do_tick(engine.Ctx(self._payload("backfill_tick")))
        self.assertTrue(tick.get("disabled"))
        self.assertEqual(tick.get("actions"), [])

    def test_config_key_mapping(self):
        from backend.backfill import engine

        cfg = engine._normalize_config(
            {
                "downloaderType": "qB",
                "downloaderPassword": "secret",
                "downloaderUrl": "http://qb:8080",
            }
        )
        self.assertEqual(cfg["downloader"], "qB")
        self.assertEqual(cfg["downloaderKey"], "secret")
        self.assertEqual(cfg["downloaderUrl"], "http://qb:8080")
        cfg2 = engine._normalize_config({"downloader": "motrix", "downloaderKey": "k"})
        self.assertEqual(cfg2["downloader"], "motrix")
        self.assertEqual(cfg2["downloaderKey"], "k")

    def test_entry_dispatches_backfill_mode(self):
        from backend.backfill import ops

        captured = {}

        def fake_run(payload, version):
            captured["version"] = version
            return {"autoSearch": False}

        with mock.patch.object(ops, "run", side_effect=fake_run):
            buf = io.StringIO()
            with redirect_stdout(buf):
                result = self.backend.run_plugin_operation(self._payload("backfill_control"))
        self.assertTrue(result["ok"])
        self.assertFalse(result["autoSearch"])
        self.assertEqual(captured["version"], "9.9.9")

    def test_unknown_backfill_mode_returns_error_not_raise(self):
        result = self.backend.run_plugin_operation(self._payload("backfill_nope"))
        self.assertFalse(result["ok"])
        self.assertIn("Unknown backfill mode", result["error"])

    def test_unknown_task_is_reported(self):
        result = self.backend.run_plugin_operation(
            {"server_connection": {}, "args": {"mode": "task", "task": "Nope"}}
        )
        self.assertFalse(result["ok"])
        self.assertIn("Unknown backfill task", result["error"])

    def test_capsule_combines_status_history_and_progress(self):
        from backend.backfill import ops

        with (
            mock.patch.object(ops, "_wrap_progress", return_value={"torrents": [], "conn": {}}) as prog,
            mock.patch.object(ops, "do_status", return_value={"counts": {"push": 2}}) as status,
            mock.patch.object(ops, "do_history", return_value={"items": [{"at": 1}]}) as hist,
        ):
            out = ops.run(self._payload("backfill_capsule"), "9.9.9")
        self.assertEqual(out["status"], {"counts": {"push": 2}})
        self.assertEqual(out["history"], {"items": [{"at": 1}]})
        self.assertEqual(out["progress"], {"torrents": [], "conn": {}})
        self.assertEqual(prog.call_count, 1)
        self.assertEqual(status.call_count, 1)
        self.assertEqual(hist.call_count, 1)


class BackfillStateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        patcher = mock.patch("backend.backfill.engine.data_dir", return_value=self.tmp.name)
        patcher.start()
        self.addCleanup(patcher.stop)
        from backend.backfill import engine

        self.engine = engine
        self.ctx = engine.Ctx({"server_connection": {}, "args": {}})

    def test_save_auto_switch_starts_daemon_automatically(self):
        ctx = self.engine.Ctx(
            {
                "server_connection": {},
                "args": {"mode": "backfill_control", "save": "1", "autoSearch": True},
            }
        )
        with mock.patch.object(self.engine, "start_worker", return_value=4321) as started:
            out = self.engine.do_control(ctx)
        self.assertEqual(started.call_count, 1)
        self.assertTrue(out["control"]["enabled"])
        self.assertTrue(out["control"]["autoSearch"])
        self.assertTrue(self.engine.get_want(self.ctx))
        self.assertFalse(self.engine.get_stop(self.ctx))

    def test_save_all_auto_off_does_not_start_daemon(self):
        self.engine.set_want(self.ctx, True)
        ctx = self.engine.Ctx(
            {
                "server_connection": {},
                "args": {
                    "mode": "backfill_control",
                    "save": "1",
                    "autoSearch": False,
                    "autoPush": False,
                    "autoImport": False,
                },
            }
        )
        with mock.patch.object(self.engine, "start_worker") as started:
            self.engine.do_control(ctx)
        self.assertEqual(started.call_count, 0)
        self.assertFalse(self.engine.get_want(self.ctx))

    def test_master_off_does_not_start_daemon_and_clears_want(self):
        self.engine.set_want(self.ctx, True)
        ctx = self.engine.Ctx(
            {
                "server_connection": {},
                "args": {
                    "mode": "backfill_control",
                    "save": "1",
                    "enabled": False,
                    "autoSearch": True,
                },
            }
        )
        with mock.patch.object(self.engine, "start_worker") as started:
            out = self.engine.do_control(ctx)
        self.assertEqual(started.call_count, 0)
        self.assertFalse(out["control"]["enabled"])
        self.assertTrue(self.engine.get_stop(self.ctx))
        self.assertFalse(self.engine.get_want(self.ctx))

    def test_pace_search_stop_interrupts_pacing_gap(self):
        st = {"search": {"last": int(time.time())}}
        ctrl = {"searchGap": 60, "searchPerHour": 0}
        checks = []

        def stop():
            checks.append(1)
            return len(checks) >= 2

        started = time.time()
        with self.assertRaises(self.engine.TickStopped):
            self.engine.pace_search(st, ctrl, stop=stop)
        self.assertLess(time.time() - started, 2.0)
        self.assertGreaterEqual(len(checks), 2)

    def test_worker_run_tick_aborts_immediately_when_stop_requested(self):
        st = self.engine.load_state(self.ctx)
        st["control"] = {"enabled": True, "autoSearch": True}
        self.engine.save_state(self.ctx, st)
        ctrl = self.engine.get_control(st)
        with (
            mock.patch.object(self.engine, "pipeline_kind", return_value="self"),
            mock.patch.object(self.engine, "get_stop", return_value=True),
        ):
            with self.assertRaises(self.engine.TickStopped):
                self.engine.run_tick(self.ctx, st, ctrl, "worker")

    def test_state_files_split_by_mode_and_share_control_fields(self):
        self.engine.save_settings(self.ctx, {"pipeline": "self"})
        st = self.engine.load_state(self.ctx)
        st["control"] = {"enabled": True, "linkCover": False, "autoSearch": True, "maxTotalGB": 5}
        st["scenes"]["src:tpdb:one"] = {"id": "src:tpdb:one", "status": "captured"}
        self.engine.save_state(self.ctx, st, own=("control",))
        st = self.engine.load_state(self.ctx)
        st["scenes"]["src:tpdb:one"] = {"id": "src:tpdb:one", "status": "captured"}
        self.engine.save_state(self.ctx, st)
        self.assertTrue(os.path.isfile(os.path.join(self.tmp.name, "state.json")))
        self.assertFalse(os.path.isfile(os.path.join(self.tmp.name, "state-whisparr.json")))

        self.engine.save_settings(self.ctx, {"pipeline": "whisparr"})
        stw = self.engine.load_state(self.ctx)
        self.assertEqual(stw.get("scenes"), {})
        ctrl = self.engine.get_control(stw)
        self.assertTrue(ctrl["enabled"])
        self.assertFalse(ctrl["linkCover"])
        self.assertFalse(ctrl["autoSearch"])
        stw["scenes"]["src:tpdb:two"] = {"id": "src:tpdb:two", "status": "captured"}
        self.engine.save_state(self.ctx, stw)
        stw["control"]["autoPush"] = True
        self.engine.save_state(self.ctx, stw, own=("control",))
        self.assertTrue(os.path.isfile(os.path.join(self.tmp.name, "state-whisparr.json")))

        self.engine.save_settings(self.ctx, {"pipeline": "self"})
        back = self.engine.load_state(self.ctx)
        self.assertIn("src:tpdb:one", back.get("scenes", {}))
        self.assertNotIn("src:tpdb:two", back.get("scenes", {}))
        bctrl = self.engine.get_control(back)
        self.assertTrue(bctrl["autoSearch"])
        self.assertFalse(bctrl["autoPush"])

    def test_manual_push_subscribes_and_pushes_selected_result(self):
        from backend.backfill import ops, subs

        item = {
            "host": "tpdb",
            "remoteId": "abc",
            "code": "ABC-1",
            "title": "Title",
            "performers": [],
        }
        result = {
            "title": "Title.1080p.torrent",
            "magnet": "magnet:?xt=urn:btih:" + "a" * 40,
            "link": "",
            "size": 1024,
            "seeders": 3,
            "leechers": 1,
            "indexer": "idx",
        }
        payload = {
            "server_connection": {},
            "args": {"mode": "backfill_push_manual", "item": item, "result": result},
        }
        with (
            mock.patch.object(ops, "_code_dedupe", return_value=False),
            mock.patch.object(subs, "key_for", return_value="src:tpdb:abc"),
            mock.patch.object(
                self.engine, "push_scene", return_value={"ok": True, "hash": "h1"}
            ) as pushed,
        ):
            out = ops.run(payload, "9.9.9")
        self.assertTrue(out.get("ok"))
        self.assertTrue(out.get("subscribed"))
        self.assertEqual(pushed.call_count, 1)
        st = self.engine.load_state(self.ctx)
        self.assertIn("src:tpdb:abc", st["scenes"])
        with mock.patch.object(ops, "_code_dedupe", return_value=False):
            dup = ops.run(payload, "9.9.9")
        self.assertTrue(dup.get("duplicate"))
        self.assertEqual(dup.get("message"), "已在订阅中")

    def test_whisparr_stash_id_reads_snapshot_source(self):
        from backend.backfill import engine

        self.assertEqual(
            engine.whisparr_stash_id({"host": "stashdb.org", "remoteId": "abc-123"}), "abc-123"
        )
        self.assertEqual(
            engine.whisparr_stash_id({"id": "src:stashdb.org:xyz-9"}), "xyz-9"
        )
        self.assertEqual(engine.whisparr_stash_id({"host": "javstash.org", "remoteId": "j1"}), "")

    def test_whisparr_send_creates_task_record_and_pushes(self):
        from backend.backfill import ops

        item = {
            "host": "stashdb.org",
            "remoteId": "abc",
            "code": "ABC-1",
            "title": "Title",
            "performers": [],
        }
        ctx = self.engine.Ctx(
            {"server_connection": {}, "args": {"mode": "backfill_whisparr_send", "item": item}}
        )
        with (
            mock.patch.object(self.engine, "state_mode", return_value="whisparr"),
            mock.patch.object(ops, "_code_dedupe", return_value=False),
            mock.patch.object(
                self.engine, "push_scene", return_value={"ok": True, "hash": "abc"}
            ) as pushed,
        ):
            out = ops.do_whisparr_send(ctx)
        self.assertTrue(out.get("ok"))
        self.assertTrue(out.get("subscribed"))
        self.assertEqual(out.get("sceneId"), "src:stashdb.org:abc")
        self.assertEqual(pushed.call_count, 1)
        with (
            mock.patch.object(self.engine, "state_mode", return_value="whisparr"),
            mock.patch.object(ops, "_code_dedupe", return_value=False),
            mock.patch.object(self.engine, "push_scene", return_value={"ok": True}),
        ):
            st = self.engine.load_state(ctx)
            self.assertEqual(st["scenes"]["src:stashdb.org:abc"]["status"], "captured")
            st["scenes"]["src:stashdb.org:abc"]["status"] = "pushed"
            self.engine.save_state(ctx, st)
            dup = ops.do_whisparr_send(ctx)
        self.assertTrue(dup.get("duplicate"))
        self.assertEqual(dup.get("message"), "已在 Whisparr")

    def test_auto_import_empty_control_starts_worker_and_resets_capture(self):
        st = self.engine.load_state(self.ctx)
        st["lastCapture"] = 123456
        st["control"] = {"enabled": True, "autoImportEmpty": False}
        self.engine.save_state(self.ctx, st)
        ctx = self.engine.Ctx(
            {
                "server_connection": {},
                "args": {
                    "mode": "backfill_control",
                    "save": "1",
                    "autoImportEmpty": True,
                },
            }
        )
        with mock.patch.object(self.engine, "start_worker", return_value=4321) as started:
            out = self.engine.do_control(ctx)
        self.assertEqual(started.call_count, 1)
        self.assertTrue(out["control"]["autoImportEmpty"])
        self.assertEqual(self.engine.load_state(self.ctx).get("lastCapture"), 0)

    def test_auto_import_empty_defaults_off_and_is_shared_control(self):
        self.assertFalse(self.engine.get_control({"control": {}})["autoImportEmpty"])
        ctrl = {"enabled": True, "autoSearch": False, "autoPush": False, "autoImport": False}
        self.assertFalse(self.engine.auto_daemon_wanted(ctrl))
        self.assertTrue(self.engine.auto_daemon_wanted({**ctrl, "autoImportEmpty": True}))
        self.assertFalse(
            self.engine.auto_daemon_wanted(
                {**ctrl, "enabled": False, "autoImportEmpty": True}
            )
        )

    def test_import_empty_scenes_pages_full_library_and_skips_existing(self):
        from backend.backfill import ops

        total = 205
        ctx = self.engine.Ctx({"server_connection": {}, "args": {"mode": "backfill_import_empty"}})

        def fake_gql(_query, variables=None):
            v = variables or {}
            n = int(v.get("n") or 100)
            p = int(v.get("p") or 1)
            start = (p - 1) * n + 1
            end = min(p * n, total)
            return {
                "findScenes": {
                    "count": total,
                    "scenes": [
                        {"id": str(i), "title": f"Scene {i}", "code": f"ABC-{i}"}
                        for i in range(start, end + 1)
                    ],
                }
            }

        ctx.gql = fake_gql
        st = {"scenes": {"5": {"id": "5", "status": "matched"}}}
        with (
            mock.patch.object(ops, "_code_dedupe", return_value=False),
            mock.patch.object(ops.subs, "cleanup_conflicts"),
        ):
            added, scanned, count = ops.import_empty_scenes(ctx, st, full=True)
        self.assertEqual(count, total)
        self.assertEqual(scanned, total)
        self.assertEqual(added, total - 1)
        self.assertEqual(st["scenes"]["5"]["status"], "matched")
        self.assertEqual(st["scenes"]["201"]["src"], "A")
        self.assertEqual(st["scenes"]["201"]["status"], "captured")

    def test_auto_import_skips_scenes_with_deleted_history(self):
        from backend.backfill import history, ops

        history.append_history(self.ctx, {"kind": "deleted", "at": 1, "sceneId": "5"})
        history.append_history(self.ctx, {"kind": "linked", "at": 2, "sceneId": "6"})
        st = {"scenes": {}}

        def fake_gql(_query, variables=None):
            return {
                "findScenes": {
                    "count": 3,
                    "scenes": [
                        {"id": "5", "code": "DEL-005", "title": "Deleted"},
                        {"id": "6", "code": "LNK-006", "title": "Linked empty"},
                        {"id": "7", "code": "NEW-007", "title": "New"},
                    ],
                }
            }

        with (
            mock.patch.object(self.ctx, "gql", fake_gql),
            mock.patch.object(ops, "_code_dedupe", return_value=False),
        ):
            added, scanned, total = ops.import_empty_scenes(self.ctx, st, limit=300)
        self.assertEqual((added, scanned, total), (2, 3, 3))
        self.assertNotIn("5", st["scenes"])
        self.assertIn("6", st["scenes"])
        self.assertIn("7", st["scenes"])

    def test_import_scan_marks_deleted_and_pick_clears_history(self):
        from backend.backfill import engine, history, ops

        history.append_history(
            self.ctx,
            {"kind": "deleted", "at": 1, "sceneId": "5", "code": "DEL-005"},
        )
        history.append_history(
            self.ctx,
            {"kind": "deleted", "at": 2, "sceneId": "9", "code": "DEL-009"},
        )
        scene = {"id": "5", "code": "DEL-005", "title": "Deleted", "studio": None, "performers": [], "tags": []}

        def fake_gql(_query, variables=None):
            if variables and variables.get("ids"):
                return {"findScenes": {"scenes": [scene]}}
            return {"findScenes": {"count": 1, "scenes": [scene]}}

        with mock.patch.object(self.ctx, "gql", fake_gql):
            scan = ops.do_import_scan(self.ctx)
        self.assertEqual(scan["scenes"][0]["id"], "5")
        self.assertTrue(scan["scenes"][0]["deleted"])
        self.assertFalse(scan["scenes"][0]["subscribed"])

        self.ctx.args.clear()
        self.ctx.args["ids"] = ["5"]
        with mock.patch.object(self.ctx, "gql", fake_gql):
            picked = ops.do_import_pick(self.ctx)
        self.assertEqual(picked["added"], ["5"])
        left = [row for row in history.load_history(self.ctx) if row.get("kind") == "deleted"]
        self.assertEqual([row.get("sceneId") for row in left], ["9"])
        self.assertIn("5", engine.load_state(self.ctx)["scenes"])

    def test_deleting_deleted_history_relocks_next_auto_import(self):
        from backend.backfill import history, ops

        self._set_auto_import_empty(True)
        history.append_history(
            self.ctx,
            {"kind": "deleted", "at": 1, "sceneId": "5", "code": "DEL-005"},
        )
        self.ctx.args.clear()
        self.ctx.args["item"] = {"kind": "deleted", "at": 1, "sceneId": "5", "code": "DEL-005"}
        ops.do_history_delete(self.ctx)
        self.assertIn("5", history.load_relock(self.ctx))

        scene = {"id": "5", "code": "DEL-005", "title": "Deleted", "studio": None, "performers": [], "tags": []}
        st = {"scenes": {}}
        with (
            mock.patch.object(
                self.ctx,
                "gql",
                return_value={"findScenes": {"count": 1, "scenes": [scene]}},
            ),
            mock.patch.object(ops, "_code_dedupe", return_value=False),
        ):
            added, _, _ = ops.import_empty_scenes(self.ctx, st)
        self.assertEqual(added, 1)
        self.assertGreater(int(st["scenes"]["5"].get("holdAt") or 0), 0)
        self.assertNotIn("5", history.load_relock(self.ctx))

    def test_deleting_deleted_history_without_auto_import_keeps_no_relock(self):
        from backend.backfill import history, ops

        history.append_history(self.ctx, {"kind": "deleted", "at": 1, "sceneId": "5"})
        self.ctx.args.clear()
        self.ctx.args["item"] = {"kind": "deleted", "at": 1, "sceneId": "5"}
        ops.do_history_delete(self.ctx)
        self.assertEqual(history.load_relock(self.ctx), set())

    def test_manual_import_clears_pending_relock(self):
        from backend.backfill import engine, history, ops

        self._set_auto_import_empty(True)
        history.append_history(self.ctx, {"kind": "deleted", "at": 1, "sceneId": "5"})
        self.ctx.args.clear()
        self.ctx.args["item"] = {"kind": "deleted", "at": 1, "sceneId": "5"}
        ops.do_history_delete(self.ctx)
        self.assertIn("5", history.load_relock(self.ctx))

        scene = {"id": "5", "code": "DEL-005", "title": "Deleted", "studio": None, "performers": [], "tags": []}
        self.ctx.args.clear()
        self.ctx.args["ids"] = ["5"]
        with mock.patch.object(
            self.ctx,
            "gql",
            return_value={"findScenes": {"scenes": [scene]}},
        ):
            picked = ops.do_import_pick(self.ctx)
        self.assertEqual(picked["added"], ["5"])
        self.assertFalse(history.load_relock(self.ctx))
        self.assertNotIn("holdAt", engine.load_state(self.ctx)["scenes"]["5"])

    def test_deleting_nonexistent_deleted_history_skips_relock(self):
        from backend.backfill import history, ops

        self._set_auto_import_empty(True)
        entry = {
            "kind": "deleted",
            "at": 1,
            "sceneId": "5",
            "reason": "场景不存在",
        }
        history.append_history(self.ctx, entry)
        self.ctx.args.clear()
        self.ctx.args["item"] = dict(entry)
        ops.do_history_delete(self.ctx)
        self.assertFalse(history.load_relock(self.ctx))

    def test_auto_import_sweeps_missing_and_filled_tasks(self):
        from backend.backfill import history, ops

        st = {
            "scenes": {
                "5": {"id": "5", "status": "captured", "code": "A-5"},
                "6": {"id": "6", "status": "no_result", "code": "A-6"},
                "7": {"id": "7", "status": "captured", "code": "A-7"},
                "8": {"id": "8", "status": "pushed", "code": "A-8"},
                "9": {"id": "9", "status": "imported", "code": "A-9"},
                "src:stashdb.org:x": {
                    "id": "src:stashdb.org:x",
                    "status": "captured",
                    "title": "Remote",
                },
            }
        }
        queried = []

        def fake_gql(query, variables=None):
            if "findScenes(ids:" in query:
                queried.extend(variables["ids"])
                return {
                    "findScenes": {
                        "scenes": [
                            {"id": "6", "files": []},
                            {"id": "7", "files": [{"id": "f1"}]},
                            {"id": "8", "files": [{"id": "f2"}]},
                        ]
                    }
                }
            return {
                "findScenes": {
                    "count": 1,
                    "scenes": [{"id": "10", "code": "A-10", "title": "Ten"}],
                }
            }

        with (
            mock.patch.object(self.ctx, "gql", fake_gql),
            mock.patch.object(ops, "_code_dedupe", return_value=False),
        ):
            added, _, _ = ops.import_empty_scenes(self.ctx, st)
        self.assertEqual(added, 1)
        self.assertEqual(set(queried), {"5", "6", "7", "8"})
        self.assertNotIn("5", st["scenes"])
        self.assertIn("6", st["scenes"])
        self.assertGreater(int(st["scenes"]["6"].get("chkAt") or 0), 0)
        self.assertNotIn("7", st["scenes"])
        self.assertIn("8", st["scenes"])
        self.assertGreater(int(st["scenes"]["8"].get("chkAt") or 0), 0)
        self.assertIn("9", st["scenes"])
        self.assertIn("10", st["scenes"])
        self.assertIn("src:stashdb.org:x", st["scenes"])
        rows = {
            row.get("sceneId"): row.get("reason")
            for row in history.load_history(self.ctx)
            if row.get("kind") == "deleted"
        }
        self.assertEqual(rows, {"5": "场景不存在", "7": "已有文件"})

    def test_auto_import_sweep_skips_when_check_query_fails(self):
        from backend.backfill import ops

        st = {"scenes": {"5": {"id": "5", "status": "captured", "code": "A-5"}}}

        def fake_gql(query, variables=None):
            if "findScenes(ids:" in query:
                raise RuntimeError("stash hiccup")
            return {
                "findScenes": {
                    "count": 1,
                    "scenes": [{"id": "10", "code": "A-10", "title": "Ten"}],
                }
            }

        with (
            mock.patch.object(self.ctx, "gql", fake_gql),
            mock.patch.object(ops, "_code_dedupe", return_value=False),
        ):
            ops.import_empty_scenes(self.ctx, st)
        self.assertIn("5", st["scenes"])
        self.assertIn("10", st["scenes"])

    def _set_auto_import_empty(self, on):
        ctx = self.engine.Ctx(
            {
                "server_connection": {},
                "args": {
                    "mode": "backfill_control",
                    "save": "1",
                    "autoImportEmpty": bool(on),
                },
            }
        )
        with mock.patch.object(self.engine, "start_worker", return_value=4321):
            self.engine.do_control(ctx)

    def test_do_import_empty_saves_timestamp_and_counts(self):
        from backend.backfill import ops

        ctx = self.engine.Ctx({"server_connection": {}, "args": {"mode": "backfill_import_empty"}})
        with (
            mock.patch.object(self.engine, "sync_pipeline"),
            mock.patch.object(ops, "import_empty_scenes", return_value=(4, 12, 12)),
        ):
            out = ops.do_import_empty(ctx)
        self.assertEqual(out, {"ok": True, "added": 4, "scanned": 12, "total": 12})
        st = self.engine.load_state(ctx)
        self.assertGreater(int(st.get("lastCapture") or 0), 0)

    def test_save_reports_daemon_start_failure_without_failing_save(self):
        ctx = self.engine.Ctx(
            {
                "server_connection": {},
                "args": {"mode": "backfill_control", "save": "1", "autoPush": True},
            }
        )
        with mock.patch.object(
            self.engine, "start_worker", side_effect=RuntimeError("boom")
        ):
            out = self.engine.do_control(ctx)
        self.assertTrue(out["control"]["autoPush"])
        self.assertEqual(out.get("daemonError"), "boom")
        self.assertFalse(self.engine.get_want(self.ctx))

    def test_worker_auto_starts_from_control_even_without_prior_want(self):
        st = self.engine.load_state(self.ctx)
        st["control"] = {"enabled": True, "autoSearch": True}
        self.engine.save_state(self.ctx, st)
        self.assertFalse(self.engine.get_want(self.ctx))
        ctx = self.engine.Ctx(
            {"server_connection": {}, "args": {"mode": "backfill_worker", "action": "auto"}}
        )
        with mock.patch.object(self.engine, "start_worker", return_value=4321) as started:
            out = self.engine.do_worker(ctx)
        self.assertEqual(started.call_count, 1)
        self.assertTrue(out.get("revived"))

    def test_worker_auto_skips_when_auto_switches_off(self):
        st = self.engine.load_state(self.ctx)
        st["control"] = {"enabled": True, "autoSearch": False}
        self.engine.save_state(self.ctx, st)
        ctx = self.engine.Ctx(
            {"server_connection": {}, "args": {"mode": "backfill_worker", "action": "auto"}}
        )
        with mock.patch.object(self.engine, "start_worker") as started:
            out = self.engine.do_worker(ctx)
        self.assertEqual(started.call_count, 0)
        self.assertFalse(out.get("revived"))

    def test_history_trimmed_to_1000_oldest_dropped(self):
        from backend.backfill import history

        for i in range(1005):
            history.append_history(self.ctx, {"kind": "deleted", "at": i, "sceneId": str(i)})
        items = history.load_history(self.ctx)
        self.assertEqual(len(items), 1000)
        self.assertEqual(items[0]["at"], 5)
        self.assertEqual(items[-1]["at"], 1004)

    def test_subscribe_b_type_and_duplicate_skip(self):
        from backend.backfill import engine, subs

        st = engine.load_state(self.ctx)
        item = {
            "host": "tpdb",
            "remoteId": "abc",
            "code": "ABC-123",
            "title": "Some Title",
            "performers": ["Alice"],
            "links": ["https://example.com/1"],
        }
        out = subs.subscribe(self.ctx, st, [item])
        key = "src:tpdb:abc"
        self.assertEqual(out["added"], [key])
        self.assertIn(key, st["scenes"])
        self.assertEqual(st["scenes"][key]["status"], "captured")
        self.assertIn(key, st["subs"])
        # 重复订阅被跳过
        again = subs.subscribe(self.ctx, st, [item])
        self.assertEqual(again["added"], [])
        self.assertEqual(again["skipped"][0]["reason"], "already")

    def test_import_supersedes_same_source_task_into_history(self):
        from backend.backfill import engine, history, ops, subs

        st = engine.load_state(self.ctx)
        subs.subscribe(
            self.ctx,
            st,
            [{"host": "stashdb.org", "remoteId": "r1", "code": "ABC-001", "title": "Old"}],
        )
        scene = {
            "id": "77",
            "code": "ABC-001",
            "title": "Library",
            "stash_ids": [{"endpoint": "https://stashdb.org/graphql", "stash_id": "r1"}],
        }
        with (
            mock.patch.object(history, "append_history") as appended,
            mock.patch.object(engine, "drop_scene_torrents") as dropped,
        ):
            added = ops._import_one_scene(self.ctx, st, scene, code_dedupe=False)
        self.assertTrue(added)
        self.assertIn("77", st["scenes"])
        self.assertNotIn("src:stashdb.org:r1", st["scenes"])
        self.assertNotIn("src:stashdb.org:r1", st["subs"])
        self.assertEqual(dropped.call_count, 1)
        entry = appended.call_args[0][1]
        self.assertEqual(entry["kind"], "deleted")
        self.assertEqual(entry["reason"], "同源同 ID")
        self.assertEqual(entry["host"], "stashdb.org")
        self.assertEqual(entry["remoteId"], "r1")

    def test_import_code_dedupe_cleans_same_code_task(self):
        from backend.backfill import engine, history, ops, subs

        st = engine.load_state(self.ctx)
        subs.subscribe(
            self.ctx,
            st,
            [{"host": "other.test", "remoteId": "x1", "code": "ABC-002", "title": "Old"}],
        )
        scene = {
            "id": "88",
            "code": "ABC-002",
            "title": "Library",
            "stash_ids": [{"endpoint": "https://stashdb.org/graphql", "stash_id": "r2"}],
        }
        with (
            mock.patch.object(history, "append_history") as appended,
            mock.patch.object(engine, "drop_scene_torrents"),
        ):
            ops._import_one_scene(self.ctx, st, scene, code_dedupe=False)
        self.assertIn("src:other.test:x1", st["scenes"])
        self.assertEqual(appended.call_count, 0)

        st2 = engine.load_state(self.ctx)
        st2["scenes"].clear()
        st2.setdefault("subs", {}).clear()
        subs.subscribe(
            self.ctx,
            st2,
            [{"host": "other.test", "remoteId": "x1", "code": "ABC-002", "title": "Old"}],
        )
        with (
            mock.patch.object(history, "append_history") as appended2,
            mock.patch.object(engine, "drop_scene_torrents"),
        ):
            ops._import_one_scene(self.ctx, st2, scene, code_dedupe=True)
        self.assertNotIn("src:other.test:x1", st2["scenes"])
        self.assertEqual(appended2.call_args[0][1]["reason"], "同番号去重")

    def test_b_type_search_terms_from_snapshot(self):
        from backend.backfill import engine

        terms = engine.search_terms(
            {
                "code": "ABC-123",
                "title": "Some Title",
                "date": "2026-01-02",
                "studio": {"name": "Studio X"},
                "performers": [{"name": "Alice"}],
            }
        )
        self.assertEqual(terms[0], ("code", "ABC-123"))

    def test_delete_writes_history_and_resubscribe_dedupes(self):
        from backend.backfill import engine, history, ops, subs

        st = engine.load_state(self.ctx)
        subs.subscribe(self.ctx, st, [{"host": "tpdb", "remoteId": "r1", "code": "R-1"}])
        engine.save_state(self.ctx, st)

        args = self.ctx.args
        args.update({"ids": ["src:tpdb:r1"]})
        res = ops.do_delete(self.ctx)
        self.assertEqual(res["removed"], ["src:tpdb:r1"])
        items = history.load_history(self.ctx)
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["kind"], "deleted")
        self.assertEqual(items[0]["deletedFrom"], "待搜索")
        self.assertFalse(items[0]["torrentRemoved"])

        # 重新订阅：第一次成功，第二次因已在订阅中而置灰
        args.clear()
        args["item"] = items[0]
        first = ops.do_resubscribe(self.ctx)
        self.assertTrue(first["ok"])
        second = ops.do_resubscribe(self.ctx)
        self.assertFalse(second["ok"])
        self.assertTrue(second["duplicate"])
        self.assertEqual(second["message"], "已在订阅中")

    def test_delete_downloads_link_downloader_by_bucket(self):
        from backend.backfill import engine, history, ops

        class FakeDL:
            def __init__(self, infos):
                self.infos = infos
                self.deleted = []

            def login(self):
                return None

            def info(self, hashes=None):
                want = set(hashes or [])
                return [t for t in self.infos if t["hash"] in want]

            def delete(self, h, delete_files=False):
                self.deleted.append((h, delete_files))

        fake = FakeDL(
            [
                {"hash": "h_live", "state": "downloading"},
                {"hash": "h_paused", "state": "pausedDL"},
                {"hash": "h_await", "state": "uploading"},
                {"hash": "h_fail", "state": "uploading"},
                {"hash": "h_other", "state": "downloading"},
            ]
        )
        st = engine.load_state(self.ctx)
        st["scenes"] = {
            "a": {"id": "a", "status": "pushed", "chosen": {"hash": "h_live"}},
            "b": {"id": "b", "status": "pushed", "chosen": {"hash": "h_paused"}},
            "c": {"id": "c", "status": "downloaded", "chosen": {"hash": "h_await"}},
            "d": {
                "id": "d",
                "status": "downloaded",
                "importError": "link failed",
                "chosen": {"hash": "h_fail"},
            },
            "e": {"id": "e", "status": "pushed", "chosen": {"hash": "h_missing"}},
            "other": {"id": "other", "status": "pushed", "chosen": {"hash": "h_other"}},
        }
        engine.save_state(self.ctx, st)
        self.ctx.args["ids"] = ["a", "b", "c", "d", "e"]
        with (
            mock.patch.object(self.ctx, "gql", return_value={"configuration": {"plugins": {}}}),
            mock.patch.object(engine, "make_downloader", return_value=fake),
        ):
            out = ops.do_delete(self.ctx)
        self.assertEqual(out["removed"], ["a", "b", "c", "d", "e"])
        self.assertCountEqual(
            fake.deleted,
            [("h_live", True), ("h_paused", True), ("h_await", False), ("h_fail", False)],
        )
        # 未选中的其他插件任务不受影响
        left = engine.load_state(self.ctx)["scenes"]
        self.assertIn("other", left)
        self.assertEqual(fake.infos[4]["hash"], "h_other")
        items = {x.get("sceneId"): x for x in history.load_history(self.ctx)}
        self.assertEqual(items["a"]["deletedFrom"], "下载中")
        self.assertEqual(items["b"]["deletedFrom"], "已暂停")
        self.assertEqual(items["c"]["deletedFrom"], "待关联")
        self.assertEqual(items["d"]["deletedFrom"], "关联失败")
        self.assertEqual(items["e"]["deletedFrom"], "任务丢失")
        self.assertTrue(items["a"]["torrentRemoved"])
        self.assertTrue(items["c"]["torrentRemoved"])
        self.assertFalse(items["e"]["torrentRemoved"])

    def test_capsule_takes_first_nonzero_group(self):
        from backend.backfill import engine, ops

        st = engine.load_state(self.ctx)
        st["scenes"] = {
            "1": {"id": "1", "status": "matched"},
            "2": {"id": "2", "status": "low_confidence"},
            "3": {"id": "3", "status": "captured"},
            "4": {"id": "4", "status": "downloaded"},
            "5": {"id": "5", "status": "pushed"},
        }
        engine.save_state(self.ctx, st)
        with mock.patch.object(self.ctx, "gql", return_value={"configuration": {"plugins": {}}}):
            out = ops.do_status(self.ctx)
        self.assertEqual(out["counts"]["push"], 1)
        self.assertEqual(out["counts"]["judge"], 1)
        self.assertEqual(out["counts"]["seek"], 1)
        # 订阅 = 第一个非零组（待推送 1）；下载 = 待关联优先于下载中（1）
        self.assertEqual(out["capsule"]["sub"], 1)
        self.assertEqual(out["capsule"]["dl"], 1)
        self.assertFalse(out["capsule"]["warn"])

    def test_list_returns_scenes_and_subs(self):
        from backend.backfill import engine, ops

        st = engine.load_state(self.ctx)
        st["scenes"] = {
            "src:tpdb:z": {"id": "src:tpdb:z", "status": "captured", "title": "Z"},
            "7": {"id": "7", "status": "matched", "title": "Seven"},
        }
        st["subs"] = {"src:tpdb:z": {"host": "tpdb", "remoteId": "z"}}
        engine.save_state(self.ctx, st)
        with mock.patch.object(self.ctx, "gql", return_value={"configuration": {"plugins": {}}}):
            out = ops.do_list(self.ctx)
        ids = {r["id"] for r in out["scenes"]}
        self.assertEqual(ids, {"src:tpdb:z", "7"})
        self.assertIn("src:tpdb:z", out["subs"])

    def test_history_returns_newest_first(self):
        from backend.backfill import history, ops

        history.append_history(self.ctx, {"kind": "linked", "at": 100})
        history.append_history(self.ctx, {"kind": "deleted", "at": 200})
        out = ops.do_history(self.ctx)
        self.assertEqual([r["at"] for r in out["items"]], [200, 100])
        self.assertEqual(out["total"], 2)

    def test_history_delete_removes_only_matching_entry(self):
        from backend.backfill import history, ops

        one = {"kind": "linked", "at": 100, "sceneId": "s1", "code": "ABC-001"}
        two = {"kind": "deleted", "at": 200, "sceneId": "s2", "code": "ABC-002"}
        history.append_history(self.ctx, one)
        history.append_history(self.ctx, two)
        self.ctx.args["item"] = dict(one)
        out = ops.do_history_delete(self.ctx)
        self.assertTrue(out["ok"])
        self.assertEqual(out["removed"], 1)
        left = history.load_history(self.ctx)
        self.assertEqual(left, [two])
        self.ctx.args["item"] = dict(one)
        with self.assertRaisesRegex(RuntimeError, "not found"):
            ops.do_history_delete(self.ctx)

    def test_subscribe_a_type_scene_id(self):
        from backend.backfill import engine, ops

        scene = {
            "id": "42",
            "title": "A scene",
            "code": "A-42",
            "performers": [{"name": "Bob"}],
            "studio": {"name": "S"},
            "paths": {"screenshot": "/x.jpg"},
            "stash_ids": [],
            "tags": [],
        }
        gql = mock.Mock(
            return_value={"findScenes": {"scenes": [scene]}, "configuration": {"plugins": {}}}
        )
        self.ctx.args["items"] = [{"sceneId": "42"}]
        with mock.patch.object(self.ctx, "gql", gql):
            out = ops.do_subscribe(self.ctx)
        self.assertIn("42", out["added"])
        st = engine.load_state(self.ctx)
        self.assertEqual(st["scenes"]["42"]["status"], "captured")
        self.assertEqual(st["scenes"]["42"]["src"], "A")


class BackfillMergedSettingsTests(unittest.TestCase):
    def test_normalize_config_falls_back_to_legacy_jackett(self):
        from backend.backfill import engine

        cfg = engine._normalize_config({
            "jackettUrl": "http://h:9117",
            "jackettApiKey": "old",
            "jackettTimeout": "75",
        })
        self.assertEqual(engine.indexer_url(cfg), "http://h:9117")
        self.assertEqual(engine.indexer_kind(cfg), "jackett")
        self.assertEqual(cfg["indexerApiKey"], "old")
        self.assertEqual(engine.net_timeout(cfg), 75)

    def test_normalize_config_prefers_merged_fields(self):
        from backend.backfill import engine

        cfg = engine._normalize_config({
            "jackettUrl": "http://old:9117",
            "jackettApiKey": "old",
            "jackettTimeout": "75",
            "indexer": "prowlarr",
            "indexerUrl": "http://prowlarr:9696",
            "indexerApiKey": "new",
            "netTimeout": "60",
        })
        self.assertEqual(engine.indexer_url(cfg), "http://prowlarr:9696")
        self.assertEqual(engine.indexer_kind(cfg), "prowlarr")
        self.assertEqual(cfg["indexerApiKey"], "new")
        self.assertEqual(engine.net_timeout(cfg), 60)

    def test_push_category_round_trip_keeps_empty(self):
        from backend.backfill import engine

        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(engine, "data_dir", return_value=tmp):
                ctx = engine.Ctx({"server_connection": {}, "args": {}})
                self.assertEqual(engine.load_settings(ctx)["pushCategory"], "")
                saved = engine.save_settings(ctx, {"pushCategory": " movies "})
                self.assertEqual(saved["pushCategory"], "movies")
                self.assertEqual(engine.load_settings(ctx)["pushCategory"], "movies")
                saved = engine.save_settings(ctx, {"pushCategory": "  "})
                self.assertEqual(saved["pushCategory"], "")
                self.assertEqual(engine.load_settings(ctx)["pushCategory"], "")
                self.assertTrue(Path(tmp, "settings.json").is_file())

    def test_backfill_data_dir_prefers_server_dir(self):
        from backend.backfill import engine

        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            config_dir = base / "custom-config"
            config_dir.mkdir()
            plugin_dir = config_dir / "plugins" / "k6cc" / "stashDiscover"
            plugin_dir.mkdir(parents=True)
            ctx = engine.Ctx({"server_connection": {"Dir": str(config_dir)}, "args": {}})
            ctx.plugin_dir = str(plugin_dir)
            self.assertEqual(ctx.config_dir(), str(config_dir))
            self.assertEqual(
                Path(engine.data_dir(ctx)), config_dir / "plugin-data" / "stashDiscover" / "backfill"
            )

    def test_backfill_data_dir_isolated_from_original_scenebackfill(self):
        from backend.backfill import engine

        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            (base / "config.yml").write_text("api_key: x\n", encoding="utf-8")
            plugin_dir = base / "plugins" / "k6cc" / "stashDiscover"
            plugin_dir.mkdir(parents=True)
            old_dir = base / "plugin-data" / "SceneBackfill"
            old_dir.mkdir(parents=True)
            old_text = '{"pushCategory": "OLD_SB", "whisparrProfile": "999"}'
            (old_dir / "settings.json").write_text(old_text, encoding="utf-8")
            ctx = engine.Ctx({"server_connection": {}, "args": {}})
            ctx.plugin_dir = str(plugin_dir)
            data = Path(engine.data_dir(ctx))
            self.assertEqual(data, base / "plugin-data" / "stashDiscover" / "backfill")
            loaded = engine.load_settings(ctx)
            self.assertEqual(loaded["pushCategory"], "")
            self.assertEqual(loaded["whisparrProfile"], "")
            self.assertEqual((old_dir / "settings.json").read_text(encoding="utf-8"), old_text)

    def test_push_category_readable_with_discover_page_disabled(self):
        from backend.backfill import engine

        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(engine, "data_dir", return_value=tmp):
                ctx = engine.Ctx({"server_connection": {}, "args": {}})
                engine.save_settings(ctx, {"pushCategory": "movies"})
                ctx.gql = mock.Mock(
                    return_value={
                        "configuration": {
                            "plugins": {"stashDiscover": {"enableDiscoverPage": False}}
                        }
                    }
                )
                out = engine.do_settings(ctx)
                self.assertEqual(out["pushCategory"], "movies")

    def test_whisparr_settings_defaults_and_roundtrip(self):
        from backend.backfill import engine

        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(engine, "data_dir", return_value=tmp):
                ctx = engine.Ctx({"server_connection": {}, "args": {}})
                defaults = engine.load_settings(ctx)
                self.assertEqual(defaults["whisparrRoot"], "")
                self.assertTrue(defaults["whisparrMonitored"])
                self.assertTrue(defaults["whisparrSearchOnAdd"])
                self.assertEqual(defaults["whisparrTags"], [])
                engine.save_settings(
                    ctx,
                    {
                        "whisparrRoot": "/downloads/whisparr",
                        "whisparrMonitored": False,
                        "whisparrSearchOnAdd": False,
                        "whisparrTags": [4, "2", 4, 0],
                    },
                )
                loaded = engine.load_settings(ctx)
                self.assertEqual(loaded["whisparrRoot"], "/downloads/whisparr")
                self.assertFalse(loaded["whisparrMonitored"])
                self.assertFalse(loaded["whisparrSearchOnAdd"])
                self.assertEqual(loaded["whisparrTags"], [4, 2])
                view = engine.settings_view({}, loaded)
                self.assertEqual(view["whisparrRoot"], "/downloads/whisparr")
                self.assertFalse(view["whisparrMonitored"])
                self.assertEqual(view["whisparrTags"], [4, 2])

    def test_whisparr_root_mappings_roundtrip_and_resolve(self):
        from backend.backfill import engine

        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(engine, "data_dir", return_value=tmp):
                ctx = engine.Ctx({"server_connection": {}, "args": {}})
                engine.save_settings(
                    ctx,
                    {
                        "whisparrRoots": [
                            {"root": "/media", "stashPath": "/stash"},
                            {"root": "/media/4k", "stashPath": "/stash-4k"},
                            {"root": "/media", "stashPath": "/stash"},
                        ]
                    },
                )
                loaded = engine.load_settings(ctx)
                self.assertEqual(
                    loaded["whisparrRoots"],
                    [
                        {"root": "/media", "stashPath": "/stash"},
                        {"root": "/media/4k", "stashPath": "/stash-4k"},
                    ],
                )
                view = engine.settings_view({}, loaded)
                self.assertEqual(view["whisparrRoots"], loaded["whisparrRoots"])
                out = engine.do_settings_update(
                    engine.Ctx(
                        {
                            "server_connection": {},
                            "args": {
                                "values": {
                                    "whisparrRoots": [
                                        {"root": "/media", "stash_path": "/mapped"}
                                    ]
                                }
                            },
                        }
                    )
                )
                self.assertEqual(
                    out["settings"]["whisparrRoots"],
                    [{"root": "/media", "stashPath": "/mapped"}],
                )

        class FakeW:
            root_pref = ""
            calls = 0

            def roots(self):
                FakeW.calls += 1
                return ["/media", "/media/4k"]

        settings = {
            "whisparrRoots": [
                {"root": "/media", "stashPath": "/stash"},
                {"root": "/media/4k", "stashPath": "/stash-4k"},
            ]
        }
        W = FakeW()
        self.assertEqual(
            engine.whisparr_stash_path({}, W, "/media/4k/a.mp4", settings=settings),
            "/stash-4k/a.mp4",
        )
        self.assertEqual(
            engine.whisparr_stash_path({}, W, "/media/a.mp4", settings=settings),
            "/stash/a.mp4",
        )
        self.assertEqual(
            engine.whisparr_stash_path(
                {}, W, "/old/a.mp4", settings=settings, fallback=("/old", "/old-stash")
            ),
            "/old-stash/a.mp4",
        )
        self.assertEqual(
            engine.whisparr_stash_path(
                {"whisparrStashRoot": "/legacy-stash"},
                W,
                "/media/a.mp4",
                settings={"whisparrRoot": "/media"},
            ),
            "/media/a.mp4",
        )
        self.assertEqual(engine.whisparr_target_for_root({}, settings, "/media/4k"), "/stash-4k")
        self.assertEqual(engine.whisparr_target_for_root({}, settings, "/unknown"), "")

    def test_whisparr_add_scene_uses_saved_options(self):
        from backend.backfill import engine

        cfg = {"whisparrUrl": "http://w:6969", "whisparrApiKey": "k", "pipeline": "whisparr"}
        W = engine.Whisparr(
            cfg,
            profile="2",
            options={
                "whisparrRoot": "/media/b",
                "whisparrMonitored": False,
                "whisparrSearchOnAdd": False,
                "whisparrTags": [3, 5],
            },
        )
        posted = []

        def fake_call(method, path, params=None, body=None, timeout=25):
            if method == "GET" and path == "movie":
                return []
            if method == "GET" and path == "rootfolder":
                return [{"path": "/media/a"}, {"path": "/media/b"}]
            if method == "GET" and path == "qualityprofile":
                return [{"id": 2, "name": "HD"}]
            if method == "POST" and path == "movie":
                posted.append(body)
                return {"id": 11}
            raise AssertionError((method, path))

        W._call = fake_call
        out = W.add_scene("sid-1", "Title", "2026")
        self.assertEqual(out["id"], 11)
        self.assertEqual(posted[0]["rootFolderPath"], "/media/b")
        self.assertFalse(posted[0]["monitored"])
        self.assertEqual(posted[0]["tags"], [3, 5])
        self.assertEqual(posted[0]["addOptions"], {"searchForMovie": False})
        self.assertEqual(posted[0]["qualityProfileId"], 2)
        self.assertEqual(posted[0]["year"], 2026)

        W.root_pref = "/media/missing"
        with self.assertRaises(engine.WhisparrError):
            W.resolve_root()

    def test_settings_lists_whisparr_roots_and_tags(self):
        from backend.backfill import engine

        class FakeW:
            def __init__(self, cfg):
                pass

            def profiles(self):
                return [{"id": 1, "name": "Any"}]

            def roots(self):
                return ["/downloads/whisparr"]

            def tags(self):
                return [{"id": 7, "label": "batch"}]

        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(engine, "data_dir", return_value=tmp):
                ctx = engine.Ctx({"server_connection": {}, "args": {}})
                ctx.gql = mock.Mock(
                    return_value={
                        "configuration": {
                            "general": {"stashes": [{"path": "/data/scenes"}]},
                            "plugins": {
                                "stashDiscover": {
                                    "whisparrUrl": "http://w:6969",
                                    "whisparrApiKey": "k",
                                    "enableDiscoverPage": True,
                                }
                            },
                        }
                    }
                )
                with mock.patch.object(engine, "Whisparr", FakeW):
                    out = engine.do_settings(ctx)
                self.assertEqual(out["roots"], ["/downloads/whisparr"])
                self.assertEqual(out["tags"], [{"id": 7, "label": "batch"}])
                self.assertEqual(out["profiles"], [{"id": 1, "name": "Any"}])
                self.assertEqual(out["stashRoots"], ["/data/scenes"])

    def test_whisparr_root_create_forwards_path_and_returns_roots(self):
        from backend.backfill import engine

        created = []

        class FakeW:
            def __init__(self, cfg):
                pass

            def login(self):
                return "Whisparr v3"

            def add_root(self, path):
                created.append(path)
                return ["/a", path]

            @staticmethod
            def _same_root(a, b):
                def norm(value):
                    return str(value or "").replace("\\", "/").rstrip("/").casefold()

                return norm(a) == norm(b)

        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(engine, "data_dir", return_value=tmp):
                ctx = engine.Ctx(
                    {
                        "server_connection": {},
                        "args": {"mode": "backfill_whisparr_root_create", "path": "/a/new"},
                    }
                )
                ctx.gql = mock.Mock(
                    return_value={
                        "configuration": {
                            "plugins": {
                                "stashDiscover": {
                                    "whisparrUrl": "http://w:6969",
                                    "whisparrApiKey": "k",
                                }
                            }
                        }
                    }
                )
                with mock.patch.object(engine, "Whisparr", FakeW):
                    out = engine.do_whisparr_root_create(ctx)
                self.assertTrue(out["ok"])
                self.assertEqual(out["path"], "/a/new")
                self.assertEqual(out["roots"], ["/a", "/a/new"])
                self.assertEqual(created, ["/a/new"])

    def test_whisparr_tag_create_forwards_label_and_returns_tags(self):
        from backend.backfill import engine

        created = []

        class FakeW:
            def __init__(self, cfg):
                pass

            def login(self):
                return "Whisparr v3"

            def add_tag(self, label):
                created.append(label)
                return [{"id": 7, "label": "batch"}, {"id": 9, "label": label}]

        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(engine, "data_dir", return_value=tmp):
                ctx = engine.Ctx(
                    {
                        "server_connection": {},
                        "args": {"mode": "backfill_whisparr_tag_create", "label": "new-tag"},
                    }
                )
                ctx.gql = mock.Mock(
                    return_value={
                        "configuration": {
                            "plugins": {
                                "stashDiscover": {
                                    "whisparrUrl": "http://w:6969",
                                    "whisparrApiKey": "k",
                                }
                            }
                        }
                    }
                )
                with mock.patch.object(engine, "Whisparr", FakeW):
                    out = engine.do_whisparr_tag_create(ctx)
                self.assertTrue(out["ok"])
                self.assertEqual(out["label"], "new-tag")
                self.assertEqual(out["tag"], {"id": 9, "label": "new-tag"})
                self.assertEqual(
                    out["tags"],
                    [{"id": 7, "label": "batch"}, {"id": 9, "label": "new-tag"}],
                )
                self.assertEqual(created, ["new-tag"])

                bad = engine.Ctx(
                    {
                        "server_connection": {},
                        "args": {"mode": "backfill_whisparr_tag_create", "label": "Bad Tag"},
                    }
                )
                bad.gql = ctx.gql
                with self.assertRaises(RuntimeError):
                    engine.do_whisparr_tag_create(bad)


class BackfillPathDefaultsTests(unittest.TestCase):
    def test_download_paths_defaults(self):
        from backend.backfill import engine

        self.assertEqual(engine.download_paths({}), ("/downloads", "/downloads"))
        self.assertEqual(
            engine.download_paths({"savePath": "/dl", "stashPath": ""}),
            ("/dl", "/dl"),
        )
        self.assertEqual(
            engine.download_paths({"savePath": "/dl", "stashPath": "/mnt/dl"}),
            ("/dl", "/mnt/dl"),
        )

    def test_selftest_accepts_empty_save_path_with_stash_path_set(self):
        from backend.backfill import engine

        class Ctx:
            zh = True

            def config(self):
                return engine._normalize_config({"savePath": "", "stashPath": tmp})

        with tempfile.TemporaryDirectory() as tmp:
            with (
                mock.patch.object(engine, "load_settings", return_value={}),
                mock.patch.object(engine, "load_state", return_value={}),
                mock.patch.object(engine, "make_downloader", side_effect=RuntimeError("off")),
            ):
                out = engine.do_selftest(Ctx())
        checks = {row["key"]: row for row in out["checks"]}
        self.assertTrue(checks["savePath"]["ok"])
        self.assertEqual(checks["savePath"]["detail"], "/downloads")
        self.assertTrue(checks["downloadPath"]["ok"])
        self.assertEqual(checks["downloadPath"]["detail"], tmp)

    def test_selftest_falls_back_empty_stash_path_to_save_path(self):
        from backend.backfill import engine

        class Ctx:
            zh = True

            def config(self):
                return engine._normalize_config({"savePath": "/dl", "stashPath": ""})

        with tempfile.TemporaryDirectory():
            with (
                mock.patch.object(engine, "load_settings", return_value={}),
                mock.patch.object(engine, "load_state", return_value={}),
                mock.patch.object(engine, "make_downloader", side_effect=RuntimeError("off")),
                mock.patch.object(engine.os.path, "isdir", return_value=True),
                mock.patch.object(engine.os, "access", return_value=True),
                mock.patch.object(engine.os.path, "exists", return_value=True),
                mock.patch.object(engine.shutil, "disk_usage", side_effect=OSError("n/a")),
            ):
                out = engine.do_selftest(Ctx())
        checks = {row["key"]: row for row in out["checks"]}
        self.assertTrue(checks["savePath"]["ok"])
        self.assertEqual(checks["savePath"]["detail"], "/dl")
        self.assertTrue(checks["downloadPath"]["ok"])
        self.assertEqual(checks["downloadPath"]["detail"], "/dl")

    def test_selftest_download_path_must_be_inside_library(self):
        from backend.backfill import engine

        class Ctx:
            zh = True

            def config(self):
                return engine._normalize_config({"savePath": "/dl", "stashPath": "/dl"})

            def gql(self, query):
                return {"configuration": {"general": {"stashes": [{"path": "/library"}]}}}

        with tempfile.TemporaryDirectory():
            with (
                mock.patch.object(engine, "load_settings", return_value={}),
                mock.patch.object(engine, "load_state", return_value={}),
                mock.patch.object(engine, "make_downloader", side_effect=RuntimeError("off")),
                mock.patch.object(engine.os.path, "isdir", return_value=True),
                mock.patch.object(engine.os, "access", return_value=True),
                mock.patch.object(engine.shutil, "disk_usage", side_effect=OSError("n/a")),
            ):
                out = engine.do_selftest(Ctx())
        checks = {row["key"]: row for row in out["checks"]}
        self.assertFalse(checks["downloadPath"]["ok"])
        self.assertEqual(checks["downloadPath"]["state"], "bad")
        self.assertIn("不在库路径内", checks["downloadPath"]["detail"])

    def test_path_checks_same_mapped_and_remote_qb(self):
        from backend.backfill import engine

        class Ctx:
            zh = True

            def __init__(self, root):
                self.root = root

            def gql(self, query):
                return {"configuration": {"general": {"stashes": [{"path": self.root}]}}}

        with tempfile.TemporaryDirectory() as tmp:
            inside = os.path.join(tmp, "dl")
            os.makedirs(inside)
            cfg = engine._normalize_config({"savePath": inside, "stashPath": inside})
            ok, state, detail, _ = engine.stash_side_path_check(Ctx(tmp), cfg)
            self.assertTrue(ok)
            self.assertEqual(state, "ok")
            self.assertEqual(detail, inside)
            outside = os.path.join(tmp, "other")
            os.makedirs(outside)
            cfg_out = engine._normalize_config({"savePath": outside, "stashPath": outside})
            ok_out, state_out, detail_out, hint_out = engine.stash_side_path_check(Ctx(inside), cfg_out)
            self.assertFalse(ok_out)
            self.assertEqual(state_out, "bad")
            self.assertIn("不在库路径内", detail_out)
            self.assertIn(inside, hint_out)
            ok_map, state_map, detail_map, _ = engine.path_mapping_check(Ctx(tmp), cfg)
            self.assertTrue(ok_map)
            self.assertEqual(state_map, "ok")
            self.assertIn("两侧路径相同", detail_map)
            mapped = engine._normalize_config({"savePath": "/dl", "stashPath": "/mnt/dl"})
            ok_map2, state_map2, detail_map2, hint_map2 = engine.path_mapping_check(Ctx(tmp), mapped)
            self.assertTrue(ok_map2)
            self.assertEqual(state_map2, "unknown")
            self.assertIn("/dl", detail_map2)
            self.assertIn("/mnt/dl", detail_map2)
            self.assertIn("两侧路径不同", hint_map2)
            diff_cfg = engine._normalize_config({
                "downloaderType": "qbittorrent",
                "downloaderUrl": "http://qb:8080",
                "savePath": "/dl",
                "stashPath": "/mnt/dl",
            })
            du = mock.Mock(free=100 * 1024**3, total=200 * 1024**3)
            with (
                mock.patch.object(engine.shutil, "disk_usage", return_value=du),
                mock.patch.object(engine, "_qb_free_space", return_value=98 * 1024**3),
            ):
                ok_same_space, state_same_space, _, hint_same_space = (
                    engine.path_mapping_check(Ctx(tmp), diff_cfg, dlc=object())
                )
            self.assertTrue(ok_same_space)
            self.assertEqual(state_same_space, "unknown")
            self.assertIn("可用空间一致", hint_same_space)
            with (
                mock.patch.object(engine.shutil, "disk_usage", return_value=du),
                mock.patch.object(engine, "_qb_free_space", return_value=90 * 1024**3),
            ):
                ok_diff_space, state_diff_space, _, hint_diff_space = (
                    engine.path_mapping_check(Ctx(tmp), diff_cfg, dlc=object())
                )
            self.assertFalse(ok_diff_space)
            self.assertEqual(state_diff_space, "bad")
            self.assertIn("可用空间不一致", hint_diff_space)
            with (
                mock.patch.object(engine.shutil, "disk_usage", return_value=du),
                mock.patch.object(engine, "_qb_free_space", return_value=0),
            ):
                ok_no_space, state_no_space, _, hint_no_space = (
                    engine.path_mapping_check(Ctx(tmp), diff_cfg, dlc=object())
                )
            self.assertTrue(ok_no_space)
            self.assertEqual(state_no_space, "unknown")
            self.assertIn("确认挂载", hint_no_space)
            remote = engine._normalize_config({
                "downloaderUrl": "http://qb:8080",
                "savePath": "/downloads",
            })
            ok_remote, state_remote, detail_remote, _ = engine.downloader_side_path_check(
                Ctx(tmp), remote, dlc_error="off"
            )
            self.assertTrue(ok_remote)
            self.assertEqual(state_remote, "unknown")
            self.assertEqual(detail_remote, "/downloads")


class BackfillPathProbeTests(unittest.TestCase):
    def test_downloader_path_probe_ok_and_invisible(self):
        from backend.backfill import engine

        class Ctx:
            zh = True

            def __init__(self):
                self.calls = 0

            def gql(self, query):
                return {"configuration": {"general": {"stashes": []}}}

            def arg(self, key, default=None):
                return default

            def config(self):
                return {}

        class FakeQB:
            def __init__(self, visible):
                self.visible = visible

            def api(self, path):
                if not self.visible:
                    return "[]"
                marker = [x for x in os.listdir(self.root) if x.startswith(".sd-probe-")]
                return json.dumps(marker)

        with tempfile.TemporaryDirectory() as tmp:
            cfg = engine._normalize_config({
                "downloaderType": "qb",
                "downloaderUrl": "http://qb:8080",
                "savePath": "/downloads",
                "stashPath": tmp,
                "pathProbe": True,
            })
            qb = FakeQB(True)
            qb.root = tmp
            ok, state, detail, hint = engine.path_mapping_check(Ctx(), cfg, dlc=qb)
            self.assertTrue(ok)
            self.assertEqual(state, "ok")
            self.assertIn("两侧可见", hint)
            self.assertEqual([x for x in os.listdir(tmp) if x.startswith(".sd-probe-")], [])
            qb.visible = False
            ok2, state2, _, hint2 = engine.path_mapping_check(Ctx(), cfg, dlc=qb)
            self.assertFalse(ok2)
            self.assertEqual(state2, "bad")
            self.assertIn("不可见", hint2)
            self.assertEqual([x for x in os.listdir(tmp) if x.startswith(".sd-probe-")], [])

    def test_whisparr_probe_mapping_ok_and_cleanup(self):
        from backend.backfill import engine

        class FakeW:
            def __init__(self, visible):
                self.visible = visible

            def filesystem_names(self, root):
                if not self.visible:
                    return set()
                return {x.casefold() for x in os.listdir(self.root)}

        with tempfile.TemporaryDirectory() as tmp:
            w = FakeW(True)
            w.root = tmp
            ok, reason, detail = engine._probe_whisparr_mapping(
                w, {"root": "/media", "stashPath": tmp}
            )
            self.assertTrue(ok)
            self.assertEqual(reason, "ok")
            self.assertEqual([x for x in os.listdir(tmp) if x.startswith(".sd-probe-")], [])
            w.visible = False
            ok2, reason2, _ = engine._probe_whisparr_mapping(
                w, {"root": "/media", "stashPath": tmp}
            )
            self.assertFalse(ok2)
            self.assertEqual(reason2, "invisible")
            self.assertEqual([x for x in os.listdir(tmp) if x.startswith(".sd-probe-")], [])


class BackfillManifestTests(unittest.TestCase):
    def test_yml_tasks_match_ops_tasks(self):
        from backend.backfill import ops

        text = Path(MANIFEST).read_text(encoding="utf-8")
        block = text.split("tasks:", 1)[1].split("\nui:", 1)[0]
        names = re.findall(r'^\s{2}- name:\s*"([^"]+)"', block, re.M)
        blocks = block.split("  - name:")[1:]
        backfill = [part for part in blocks if part.lstrip().startswith('"Backfill:')]
        names = [name for name in names if name.startswith("Backfill:")]
        tasks = [re.search(r"^\s+task:\s*(\w+)", part, re.M).group(1) for part in backfill]
        modes = [re.search(r"^\s+mode:\s*(\w+)", part, re.M).group(1) for part in backfill]
        self.assertEqual(len(names), 3)
        self.assertEqual(len(tasks), 3)
        self.assertEqual(tasks, list(ops.TASKS))
        self.assertTrue(all(m == "task" for m in modes))


if __name__ == "__main__":
    unittest.main()
