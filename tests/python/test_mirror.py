# -*- coding: utf-8 -*-
"""镜像与共享 meta：分块、指纹、增量、窗口裁剪、chunk_get、meta 的 rev 语义。

全部在临时目录里跑，不碰真实 plugin-data，也不发网络。
"""
import json
import os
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


def scene(sid, date, performers=("p1",), tags=("Tag A",)):
    return {
        "id": sid,
        "title": "T-" + sid,
        "code": "C-" + sid,
        "details": "d",
        "release_date": date,
        "production_date": "",
        "duration": 100,
        "director": "",
        "urls": [{"url": "https://example.test/" + sid, "site": {"name": "Site"}}],
        "studio": {"id": "s1", "name": "Studio"},
        "performers": [
            {"as": "", "performer": {"id": pid, "name": "Perf " + pid, "gender": "FEMALE"}}
            for pid in performers
        ],
        "tags": [{"id": "t1", "name": nm} for nm in tags],
        "images": [{"url": "https://img.test/" + sid + ".jpg"}],
    }


class MirrorTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        SD.set_data_root(self.tmp.name)
        self.dir = SD._scope_dir(HOST, "perf")

    def tearDown(self):
        SD.set_data_root(None)
        self.tmp.cleanup()

    def catalog(self):
        with open(os.path.join(self.dir, "catalog.json"), encoding="utf-8") as f:
            return json.load(f)

    def chunk(self, key):
        with open(os.path.join(self.dir, "chunk-%s.json" % key), encoding="utf-8") as f:
            return json.load(f)

    # ── 首建 ────────────────────────────────────────────────────────────────
    def test_first_build_writes_catalog_and_week_chunks(self):
        scenes = [
            scene("a1", "2026-12-10"),
            scene("a2", "2026-12-09"),
            scene("b1", "2026-12-03"),  # 上一 ISO 周
            scene("p1", "2027-01-02"),  # 未来 → preview 块
        ]
        out = SD.ingest(HOST, scenes, mode="full", window=30, spill=7)

        self.assertEqual(sorted(out["written"]), sorted(["2026-W50", "2026-W49", "preview"]))
        self.assertEqual(out["rev"], 1)
        for key in ("2026-W50", "2026-W49", "preview"):
            self.assertTrue(os.path.isfile(os.path.join(self.dir, "chunk-%s.json" % key)))

        cat = self.catalog()
        self.assertEqual(cat["fm"], 1)
        self.assertEqual(cat["host"], HOST)
        self.assertEqual(cat["scope"], "perf")
        self.assertEqual(cat["windowDays"], 30)
        self.assertEqual(cat["spillDays"], 7)
        self.assertEqual(cat["rev"], 1)
        self.assertGreater(cat["generatedAt"], 0)
        meta = {m["key"]: m for m in cat["chunks"]}
        self.assertEqual(meta["2026-W50"]["rows"], 2)
        self.assertEqual(meta["2026-W50"]["minDate"], "2026-12-09")
        self.assertEqual(meta["2026-W50"]["maxDate"], "2026-12-10")
        self.assertEqual(len(meta["2026-W50"]["hash"]), 16)
        self.assertGreater(meta["2026-W50"]["bytes"], 0)

    def test_chunk_payload_shape(self):
        SD.ingest(HOST, [scene("a1", "2026-12-10", performers=("p1", "p2"), tags=("A", "B"))],
                  mode="full", window=30)
        ch = self.chunk("2026-W50")
        self.assertEqual(ch["fm"], 1)
        self.assertEqual(ch["rows"], 1)
        self.assertEqual(sorted(ch["perfIndex"].keys()), ["p1", "p2"])
        self.assertEqual(sorted(ch["tagDict"]), ["A", "B"])
        sc = ch["scenes"][0]
        self.assertEqual(sc["performers"], ["p1", "p2"])
        self.assertEqual(len(sc["tags"]), 2)
        self.assertEqual(sc["urls"][0]["sn"], "Site")
        self.assertEqual(sc["images"][0]["url"], "https://img.test/a1.jpg")

    def test_same_date_keeps_source_order(self):
        SD.ingest(HOST, [
            scene("z-last", "2026-12-10"),
            scene("a-first", "2026-12-10"),
            scene("m-mid", "2026-12-10"),
        ], mode="full", window=30)
        ch = self.chunk("2026-W50")
        self.assertEqual([sc["id"] for sc in ch["scenes"]], ["z-last", "a-first", "m-mid"])

    # ── 增量 ────────────────────────────────────────────────────────────────
    def test_incremental_rewrites_only_changed_week(self):
        SD.ingest(HOST, [scene("a1", "2026-12-10"), scene("b1", "2026-12-03")], mode="full")
        before = {m["key"]: m["hash"] for m in self.catalog()["chunks"]}

        out = SD.ingest(HOST, [scene("a2", "2026-12-11"), scene("a1", "2026-12-10")],
                        mode="incr", sweep=True)

        self.assertIn("2026-W50", out["written"])
        self.assertNotIn("2026-W49", out["written"])   # 没进这一轮的周不重写
        after = {m["key"]: m["hash"] for m in self.catalog()["chunks"]}
        self.assertEqual(after["2026-W49"], before["2026-W49"])   # 未变的周指纹不动
        self.assertNotEqual(after["2026-W50"], before["2026-W50"])
        # incr 会把这周的新旧一起合并（本周旧块里的 a1 不能丢）
        rows = {s["id"] for s in self.chunk("2026-W50")["scenes"]}
        self.assertEqual(rows, {"a1", "a2"})

    def test_incr_does_not_shrink_remembered_window(self):
        SD.ingest(HOST, [scene("a1", "2026-12-10")], mode="full", window=30)
        SD.ingest(HOST, [scene("a2", "2026-12-11")], mode="incr", window=90, sweep=True)
        self.assertEqual(self.catalog()["windowDays"], 30)

        SD.ingest(HOST, [scene("a3", "2026-12-12")], mode="full", window=90)
        self.assertEqual(self.catalog()["windowDays"], 90)

    def test_preview_chunk_dropped_when_source_has_none(self):
        SD.ingest(HOST, [scene("p1", "2027-01-02")], mode="full")
        self.assertTrue(os.path.isfile(os.path.join(self.dir, "chunk-preview.json")))
        SD.ingest(HOST, [scene("a1", "2026-12-10")], mode="incr", sweep=True)
        self.assertFalse(os.path.isfile(os.path.join(self.dir, "chunk-preview.json")))
        self.assertEqual([m["key"] for m in self.catalog()["chunks"]], ["2026-W50"])

    # ── 窗口 ────────────────────────────────────────────────────────────────
    def test_smaller_window_prunes_old_chunks(self):
        SD.ingest(HOST, [scene("old", "2026-06-01"), scene("new", "2026-12-10")],
                  mode="full", window=365)
        keys = {m["key"] for m in self.catalog()["chunks"]}
        self.assertIn("2026-W23", keys)

        out = SD.ingest(HOST, [scene("new", "2026-12-10")], mode="full", window=30, spill=7)
        # 全量轮次里没出现的块算「源站已删」，与窗口裁剪是一致的结局
        self.assertIn("2026-W23", out["dropped"] + out["pruned"])
        self.assertFalse(os.path.isfile(os.path.join(self.dir, "chunk-2026-W23.json")))
        self.assertEqual([m["key"] for m in self.catalog()["chunks"]], ["2026-W50"])

    def test_full_drops_chunks_absent_from_source(self):
        SD.ingest(HOST, [scene("a1", "2026-12-10"), scene("b1", "2026-12-03")], mode="full")
        out = SD.ingest(HOST, [scene("a1", "2026-12-10")], mode="full")
        self.assertIn("2026-W49", out["dropped"])
        self.assertEqual([m["key"] for m in self.catalog()["chunks"]], ["2026-W50"])

    # ── studios 口径与 chunk_get ────────────────────────────────────────────
    def test_studios_scope_has_own_catalog(self):
        SD.ingest(HOST, [scene("a1", "2026-12-10")], mode="full", scope="studios",
                  extra={"favSig": SD._fav_sig(["s1", "s2"]), "favCount": 2})
        studios_dir = SD._scope_dir(HOST, "studios")
        self.assertTrue(os.path.isfile(os.path.join(studios_dir, "catalog.json")))
        with open(os.path.join(studios_dir, "catalog.json"), encoding="utf-8") as f:
            cat = json.load(f)
        self.assertEqual(cat["scope"], "studios")
        self.assertEqual(cat["favCount"], 2)
        self.assertEqual(len(cat["favSig"]), 8)
        # 演员口径不受影响
        self.assertFalse(os.path.isfile(os.path.join(self.dir, "catalog.json")))

    def test_chunk_get_catalog_then_keys(self):
        SD.ingest(HOST, [scene("a1", "2026-12-10")], mode="full")
        catalog_only = SD.do_chunk_get({"host": HOST, "scope": "perf"})
        self.assertIn("catalog", catalog_only)
        self.assertEqual(len(catalog_only["catalog"]["chunks"]), 1)

        got = SD.do_chunk_get({"host": HOST, "scope": "perf", "keys": ["2026-W50", "nope"]})
        self.assertEqual(list(got["chunks"].keys()), ["2026-W50"])
        self.assertEqual(got["missing"], ["nope"])
        self.assertEqual(got["rev"], 1)

    def test_mirror_get_returns_catalog_and_only_changed_chunks(self):
        SD.ingest(HOST, [scene("a1", "2026-12-10")], mode="full")
        SD.ingest(HOST, [scene("s1", "2026-12-10")], mode="full", scope="studios")
        perf_cat = SD.do_chunk_get({"host": HOST, "scope": "perf"})["catalog"]
        studios_cat = SD.do_chunk_get({"host": HOST, "scope": "studios"})["catalog"]
        perf_hash = {m["key"]: m["hash"] for m in perf_cat["chunks"]}

        got = SD.do_mirror_get({
            "host": HOST,
            "scopes": {"perf": {}, "studios": {m["key"]: m["hash"] for m in studios_cat["chunks"]}},
        })
        self.assertEqual(sorted(got["scopes"].keys()), ["perf", "studios"])
        self.assertIn("2026-W50", got["scopes"]["perf"]["chunks"])
        self.assertEqual(got["scopes"]["studios"]["chunks"], {})

        reused = SD.do_mirror_get({
            "host": HOST,
            "scopes": {"perf": perf_hash, "studios": {}},
        })
        self.assertEqual(reused["scopes"]["perf"]["chunks"], {})
        self.assertIn("2026-W50", reused["scopes"]["studios"]["chunks"])

        missing = SD.do_mirror_get({"host": "no-such.test", "scopes": {"perf": {}}})
        self.assertIsNone(missing["scopes"]["perf"]["catalog"])

    def test_mirror_get_respects_chunk_budget(self):
        SD.ingest(HOST, [scene("a1", "2026-12-10"), scene("b1", "2026-12-03")], mode="full")
        cat = SD.do_chunk_get({"host": HOST, "scope": "perf"})["catalog"]
        self.assertEqual(len(cat["chunks"]), 2)

        got = SD.do_mirror_get({
            "host": HOST, "scopes": {"perf": {}}, "maxChunkBytes": 1,
        })["scopes"]["perf"]
        self.assertEqual(len(got["chunks"]), 1)
        self.assertTrue(got["more"])

        full = SD.do_mirror_get({
            "host": HOST, "scopes": {"perf": {}}, "maxChunkBytes": 16 * 1024 * 1024,
        })["scopes"]["perf"]
        self.assertEqual(len(full["chunks"]), 2)
        self.assertFalse(full["more"])

    def test_bootstrap_get_reads_all_meta_in_one_call(self):
        SD.meta_save("prefs", 3, {"prefs": {"source": "https://javstash.org/graphql"}})
        SD.meta_save("gender", 2, {"filter": ["FEMALE"]})
        SD.meta_save("follow", 1, {"performers": {"p1": {"stashId": "p1"}}})
        SD.meta_save("read", 4, {"marks": {"ep:s1": 123}})
        SD.do_meta_merge({
            "name": "ignore", "rev": 0,
            "add": {"scenes": {"https://stashdb.org/graphql:s1": {"at": 10, "title": "x"}},
                    "performers": {}},
            "del": [],
        })
        out = SD.do_bootstrap_get({})["meta"]
        self.assertEqual(out["prefs"]["rev"], 3)
        self.assertEqual(out["prefs"]["data"]["prefs"]["source"], "https://javstash.org/graphql")
        self.assertEqual(out["gender"]["data"]["filter"], ["FEMALE"])
        self.assertEqual(out["follow"]["data"]["performers"]["p1"]["stashId"], "p1")
        self.assertEqual(out["read"]["data"]["marks"]["ep:s1"], 123)
        self.assertEqual(out["ignore"]["rev"], 1)
        self.assertEqual(out["ignore"]["trimmed"], 0)
        self.assertEqual(out["ignore"]["ids"]["scenes"]["https://stashdb.org/graphql"], ["s1"])

    def test_bootstrap_get_conditional_rev_and_skip(self):
        SD.meta_save("prefs", 3, {"prefs": {"source": "https://javstash.org/graphql"}})
        SD.meta_save("read", 4, {"marks": {"ep:s1": 123}})
        SD.do_meta_merge({
            "name": "ignore", "rev": 0,
            "add": {"scenes": {"https://stashdb.org/graphql:s1": {"at": 10}},
                    "performers": {}},
            "del": [],
        })
        same = SD.do_bootstrap_get({"revs": {"prefs": 3, "ignore": 1}})["meta"]
        self.assertEqual(same["prefs"], {"rev": 3, "updatedAt": 0, "unchanged": True})
        self.assertEqual(same["ignore"], {"rev": 1, "updatedAt": 0, "unchanged": True})
        self.assertIn("data", same["read"])

        changed = SD.do_bootstrap_get({"revs": {"ignore": 0}})["meta"]["ignore"]
        self.assertEqual(changed["rev"], 1)
        self.assertIn("ids", changed)

        skipped = SD.do_bootstrap_get({"skip": ["prefs", "ignore"]})["meta"]
        self.assertNotIn("prefs", skipped)
        self.assertNotIn("ignore", skipped)
        self.assertIn("follow", skipped)

    def test_chunk_key_for_bad_date(self):
        SD.ingest(HOST, [scene("x", "")], mode="full")
        self.assertIn("0000-W00", [m["key"] for m in self.catalog()["chunks"]])

    # ── meta ────────────────────────────────────────────────────────────────
    def test_meta_put_rev_guard_and_patch_merge(self):
        got = SD.do_meta_get({"name": "read"})
        self.assertEqual((got["rev"], got["data"]), (0, None))

        put = SD.do_meta_put({"name": "read", "rev": 0, "data": {"marks": {"a": 100}}})
        self.assertTrue(put["ok"])
        self.assertEqual(put["rev"], 1)

        stale = SD.do_meta_put({"name": "read", "rev": 0, "data": {"marks": {"a": 200}}})
        self.assertFalse(stale["ok"])
        self.assertTrue(stale["stale"])
        self.assertEqual(stale["rev"], 1)

        patched = SD.do_meta_patch({"name": "read", "rev": 1, "data": {"a": 50, "b": 300}})
        self.assertTrue(patched["ok"])
        data = SD.do_meta_get({"name": "read"})["data"]
        self.assertEqual(data, {"marks": {"a": 100, "b": 300}})   # 旧值更大时不回退

        reset = SD.do_meta_reset({"name": "read"})
        self.assertTrue(reset["ok"])
        self.assertEqual(SD.do_meta_get({"name": "read"})["data"], {})

    def test_meta_patch_repairs_legacy_top_level_marks(self):
        # 兼容旧数据形状：扁平 key 可能落在 data 顶层；读取 / 下次写入要收进 marks
        SD.meta_save("read", 5, {"marks": {"ep:old": 400}, "ep:legacy": 500, "note": "keep"})
        view = SD.do_meta_get({"name": "read"})["data"]
        self.assertEqual(view["marks"], {"ep:old": 400, "ep:legacy": 500})
        self.assertEqual(view["note"], "keep")
        boot = SD.do_bootstrap_get({})["meta"]["read"]["data"]
        self.assertEqual(boot["marks"]["ep:legacy"], 500)

        patched = SD.do_meta_patch({
            "name": "read", "rev": 5, "data": {"ep:new": 600}, "cut": 550,
        })
        self.assertTrue(patched["ok"])
        self.assertEqual(patched["rev"], 6)
        self.assertEqual(patched["added"], 1)
        self.assertEqual(patched["pruned"], 2)
        stored = SD.meta_load("read")["data"]
        self.assertEqual(stored, {"note": "keep", "marks": {"ep:new": 600}})

    def test_meta_unknown_name_rejected(self):
        with self.assertRaises(ValueError):
            SD.do_meta_get({"name": "nope"})

    # ── 维护 ────────────────────────────────────────────────────────────────
    def test_maintenance_reset_clears_sync_tree(self):
        SD.ingest(HOST, [scene("a1", "2026-12-10")], mode="full")
        removed = SD.do_maintenance_reset({})
        self.assertGreaterEqual(removed["removedFiles"], 2)
        self.assertFalse(os.path.isdir(os.path.join(SD.plugin_data_dir(), "sync")))

    def test_maintenance_init_removes_metas_and_sync(self):
        for name in SD.META_NAMES:
            SD.meta_save(name, 1, {"seed": name})
        SD.ingest(HOST, [scene("a1", "2026-12-10")], mode="full")

        result = SD.do_maintenance_init({})
        self.assertEqual(result["metas"], len(SD.META_NAMES))
        self.assertGreaterEqual(result["syncFiles"], 2)
        for name in SD.META_NAMES:
            self.assertFalse(os.path.isfile(SD.meta_path(name)))
        self.assertFalse(os.path.isdir(os.path.join(SD.plugin_data_dir(), "sync")))


class SyncFetchTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        SD.set_data_root(self.tmp.name)

    def tearDown(self):
        SD.set_data_root(None)
        self.tmp.cleanup()

    def fake_gql(self, linked=True):
        def gql(query):
            if "stashBoxes" in query:
                return {"configuration": {"general": {"stashBoxes": [
                    {"name": "stashdb", "endpoint": "https://stashdb.org/graphql", "api_key": "k"},
                ]}}}
            if "findPerformers" in query:
                rows = [{"id": "1", "stash_ids": [
                    {"endpoint": "https://stashdb.org/graphql", "stash_id": "11111111-1111-4111-8111-111111111111"}]}] if linked else []
                return {"findPerformers": {"performers": rows}}
            return {"findStudios": {"studios": []}}

        return gql

    def test_sync_fetch_ingests_box_scenes(self):
        def http(url, method, headers, body, timeout_ms):
            return {"data": {"queryScenes": {"count": 2, "scenes": [
                scene("a1", "2026-12-10"), scene("a2", "2026-12-09")]}}}

        out = SD.do_sync_fetch({"syncMode": "full", "windowDays": 30}, gql=self.fake_gql(),
                               http=http)
        self.assertEqual(len(out["sources"]), 1)
        self.assertTrue(out["sources"][0]["ok"])
        self.assertEqual(out["sources"][0]["rows"], 2)
        self.assertIsInstance(out["sources"][0]["fetchMs"], int)
        self.assertGreaterEqual(out["sources"][0]["fetchMs"], 0)
        cat = SD.do_chunk_get({"host": "stashdb.org"})["catalog"]
        self.assertEqual(cat["windowDays"], 30)

    def test_sync_fetch_reports_source_fetch_ms(self):
        clock = {"t": 1000.0}

        def http(url, method, headers, body, timeout_ms):
            clock["t"] += 0.25
            return {"data": {"queryScenes": {"count": 1, "scenes": [
                scene("a1", "2026-12-10")]}}}

        with mock.patch.object(SD, "_now_monotonic", side_effect=lambda: clock["t"]):
            out = SD.do_sync_fetch({"syncMode": "full", "windowDays": 30},
                                   gql=self.fake_gql(), http=http)
        self.assertTrue(out["sources"][0]["ok"])
        self.assertEqual(out["sources"][0]["fetchMs"], 250)
        self.assertEqual(out["sources"][0]["waitMs"], 0)

    def test_sync_fetch_skips_invalid_linked_stash_ids(self):
        valid = "22222222-2222-4222-8222-222222222222"

        def gql(query):
            if "stashBoxes" in query:
                return {"configuration": {"general": {"stashBoxes": [
                    {"name": "javstash", "endpoint": "https://javstash.org/graphql", "api_key": "k"},
                ]}}}
            if "findPerformers" in query:
                return {"findPerformers": {"performers": [
                    {"id": "269", "name": "Mina Test", "stash_ids": [
                        {"endpoint": "https://javstash.org/graphql", "stash_id": "p2"},
                        {"endpoint": "https://javstash.org/graphql", "stash_id": valid},
                    ]},
                ]}}
            return {"findStudios": {"studios": []}}

        seen = []

        def http(url, method, headers, body, timeout_ms):
            inp = json.loads(body)["variables"]["input"]
            seen.append(inp["performers"]["value"])
            return {"data": {"queryScenes": {"count": 1, "scenes": [
                scene("a1", "2026-12-10")]}}}

        out = SD.do_sync_fetch({"syncMode": "full", "windowDays": 30}, gql=gql, http=http)
        self.assertTrue(out["sources"][0]["ok"])
        self.assertEqual(seen, [[valid]])

    def test_sync_fetch_failure_keeps_catalog_empty(self):
        def http(url, method, headers, body, timeout_ms):
            raise SD.SourceError("auth", "HTTP 401", status=401)

        out = SD.do_sync_fetch({"syncMode": "full"}, gql=self.fake_gql(), http=http)
        self.assertFalse(out["sources"][0]["ok"])
        self.assertIn("401", out["sources"][0]["error"])
        self.assertIsInstance(out["sources"][0]["fetchMs"], int)
        self.assertGreaterEqual(out["sources"][0]["fetchMs"], 0)
        self.assertFalse(os.path.isfile(
            os.path.join(SD._scope_dir("stashdb.org", "perf"), "catalog.json")))

    def test_sync_fetch_skips_box_without_linked_performers(self):
        out = SD.do_sync_fetch({"syncMode": "full"}, gql=self.fake_gql(linked=False),
                               http=lambda *a, **k: {})
        self.assertEqual(out["sources"], [])
        self.assertEqual(out["skipped"][0]["reason"], "no-linked-performers")

    # ── 轻量关注查询 / knownSet 早停 / 7 天对账 / partial 回填 ─────────────
    def test_partial_ingest_merges_keeps_other_actors_and_metadata(self):
        SD.ingest(HOST, [
            scene("a1", "2026-12-10", ("p1",)),
            scene("b1", "2026-12-03", ("p2",)),
        ], mode="full", window=30)
        d = SD._scope_dir(HOST, "perf")
        cat = SD._load_catalog(d)
        cat["generatedAt"] = 111
        cat["fullAt"] = 222
        SD._write_atomic(SD._catalog_path(d), SD._canonical(cat))

        out = SD.ingest(HOST, [scene("a2", "2026-12-11", ("p1",))],
                        mode="full", partial=True, root=self.tmp.name)
        self.assertTrue(out["partial"])
        self.assertEqual(out["dropped"], [])
        after = SD._load_catalog(d)
        self.assertEqual(after["generatedAt"], 111)
        self.assertEqual(after["fullAt"], 222)
        self.assertEqual(after["windowDays"], 30)
        self.assertIn("partialAt", after)
        self.assertEqual(sorted(m["key"] for m in after["chunks"]), ["2026-W49", "2026-W50"])
        ch = SD._read_chunk(d, "2026-W50")
        self.assertEqual(sorted(sc["id"] for sc in ch["scenes"]), ["a1", "a2"])

    def test_box_scenes_known_page_stops_immediately(self):
        known = {"k%d" % i for i in range(500)}
        calls = []

        def http(url, method, headers, body, timeout_ms):
            inp = json.loads(body)["variables"]["input"]
            calls.append(inp["page"])
            return {"data": {"queryScenes": {"count": 2000, "scenes": [
                {"id": "k%d" % i} for i in range(500)]}}}

        out = SD._box_scenes("https://stashdb.org/graphql", "k", ["p1"], "2026-12-01", 20,
                             http=http, known_ids=known)
        self.assertEqual(calls, [1])
        self.assertEqual(len(out), 500)

    def test_box_scenes_known_page_continues_when_new_scene_present(self):
        known = {"k%d" % i for i in range(1, 1000)}
        calls = []

        def http(url, method, headers, body, timeout_ms):
            page = json.loads(body)["variables"]["input"]["page"]
            calls.append(page)
            if page == 1:
                rows = [{"id": "new"}] + [{"id": "k%d" % i} for i in range(1, 500)]
            else:
                rows = [{"id": "k%d" % i} for i in range(500, 1000)]
            return {"data": {"queryScenes": {"count": 2000, "scenes": rows}}}

        out = SD._box_scenes("https://stashdb.org/graphql", "k", ["p1"], "2026-12-01", 20,
                             http=http, known_ids=known)
        self.assertEqual(calls, [1, 2])
        self.assertEqual(len(out), 1000)

    def test_sync_fetch_incr_known_set_avoids_extra_page(self):
        known_scenes = [scene("k%03d" % i, "2026-12-10", ("pb1",)) for i in range(500)]
        SD.ingest(HOST, known_scenes, mode="full", window=30)
        d = SD._scope_dir(HOST, "perf")
        cat = SD._load_catalog(d)
        cat["fullAt"] = int(__import__("time").time())
        SD._write_atomic(SD._catalog_path(d), SD._canonical(cat))
        calls = []

        def http(url, method, headers, body, timeout_ms):
            inp = json.loads(body)["variables"]["input"]
            calls.append(inp["page"])
            return {"data": {"queryScenes": {"count": 2000, "scenes": [
                {"id": "k%03d" % i, "release_date": "2026-12-10", "performers": [], "tags": []}
                for i in range(500)]}}}

        out = SD.do_sync_fetch({"syncMode": "incr", "windowDays": 30}, gql=self.fake_gql(),
                               http=http)
        self.assertTrue(out["sources"][0]["ok"])
        self.assertEqual(calls, [1])

    def test_sync_fetch_incr_triggers_full_after_seven_days(self):
        SD.ingest(HOST, [scene("a1", "2026-12-10")], mode="full", window=30)
        d = SD._scope_dir(HOST, "perf")
        cat = SD._load_catalog(d)
        cat["fullAt"] = 1
        SD._write_atomic(SD._catalog_path(d), SD._canonical(cat))
        seen_dates = []

        def http(url, method, headers, body, timeout_ms):
            inp = json.loads(body)["variables"]["input"]
            seen_dates.append((inp.get("date") or {}).get("value"))
            return {"data": {"queryScenes": {"count": 1, "scenes": [
                scene("a1", "2026-12-10", ("pb1",))]}}}

        out = SD.do_sync_fetch({"syncMode": "incr", "windowDays": 30}, gql=self.fake_gql(),
                               http=http)
        row = out["sources"][0]
        self.assertEqual(row["syncMode"], "full")
        self.assertEqual(seen_dates, ["2026-11-13"])
        self.assertGreater(SD._load_catalog(d)["fullAt"], 1)

    def test_sync_fetch_incr_stays_incremental_within_seven_days(self):
        SD.ingest(HOST, [scene("a1", "2026-12-10")], mode="full", window=30)
        d = SD._scope_dir(HOST, "perf")
        cat = SD._load_catalog(d)
        cat["fullAt"] = int(__import__("time").time())
        SD._write_atomic(SD._catalog_path(d), SD._canonical(cat))
        seen_dates = []

        def http(url, method, headers, body, timeout_ms):
            inp = json.loads(body)["variables"]["input"]
            seen_dates.append((inp.get("date") or {}).get("value"))
            return {"data": {"queryScenes": {"count": 1, "scenes": [
                scene("a1", "2026-12-10", ("pb1",))]}}}

        out = SD.do_sync_fetch({"syncMode": "incr", "windowDays": 30}, gql=self.fake_gql(),
                               http=http)
        self.assertEqual(out["sources"][0]["syncMode"], "incr")
        self.assertEqual(seen_dates, ["2026-12-09"])


class DispatchTest(unittest.TestCase):
    """run_plugin_operation 收的是 Stash 的完整 fragment，不是纯 args。

    真实故障：分发时把 payload 当第二个位置参数传给了 handler，而那个参数是测试用的
    root，于是 plugin_data_dir 拿 dict 的 repr 当路径，Windows 报 WinError 123。
    """

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        SD.set_data_root(self.tmp.name)

    def tearDown(self):
        SD.set_data_root(None)
        self.tmp.cleanup()

    def fragment(self, mode, **args):
        return {
            "server_connection": {
                "Scheme": "http",
                "Host": "0.0.0.0",
                "Port": 9999,
                "SessionCookie": {"Name": "session", "Value": "x"},
                "Dir": self.tmp.name,
                "PluginDir": self.tmp.name,
            },
            "args": dict(mode=mode, **args),
        }

    def test_sync_put_does_not_treat_fragment_as_root(self):
        out = SD.run_plugin_operation(self.fragment(
            "sync_put", host="accept.test", windowDays=30,
            scenes=[scene("a1", "2026-12-10")]))
        self.assertTrue(out["ok"], out.get("error"))
        self.assertEqual(out["rev"], 1)
        self.assertTrue(os.path.isfile(os.path.join(
            SD._scope_dir("accept.test", "perf"), "catalog.json")))

    def test_meta_put_works_through_dispatch(self):
        out = SD.run_plugin_operation(self.fragment(
            "meta_put", name="read", rev=0, data={"marks": {"a": 1}}))
        self.assertTrue(out["ok"], out.get("error"))
        self.assertEqual(SD.do_meta_get({"name": "read"})["data"], {"marks": {"a": 1}})

    def test_unknown_mode_reports_error(self):
        out = SD.run_plugin_operation(self.fragment("nope"))
        self.assertFalse(out["ok"])
        self.assertIn("Unknown mode", out["error"])

    def test_server_gql_builds_endpoint_from_scheme_host_port(self):
        seen = {}

        def http(url, method, headers, body, timeout_ms):
            seen.update(url=url, headers=headers)
            return {"data": {"configuration": {"general": {"stashBoxes": []}}}}

        gql = SD._server_gql(self.fragment("ping"))
        original = SD._http_json
        SD._http_json = http
        try:
            gql("query{a}")
        finally:
            SD._http_json = original
        self.assertEqual(seen["url"], "http://127.0.0.1:9999/graphql")
        self.assertEqual(seen["headers"]["Cookie"], "session=x")


if __name__ == "__main__":
    unittest.main()
