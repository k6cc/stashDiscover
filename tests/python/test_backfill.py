"""补档引擎已随 3.0 内嵌：入口分发、记录裁剪、重新订阅、任务声明的契约测试。"""

import io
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
