# -*- coding: utf-8 -*-
"""共演名单与演员资料服务端缓存：单文件 1024、只回前 96、变化块增量。"""
import json
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
from support import load_backend, manifest_version  # noqa: E402

SD = load_backend(manifest_version())
SD.set_today("2026-12-20")

HOST = "javstash.org"
A1 = "11111111-1111-4111-8111-111111111111"
B1 = "22222222-2222-4222-8222-222222222222"


class CostarsSyncTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        SD.set_data_root(self.tmp.name)
        self.dir = SD._scope_dir(HOST, "perf")
        os.makedirs(self.dir, exist_ok=True)
        self.write_mirror(
            [
                {
                    "id": "s1",
                    "release_date": "2026-12-18",
                    "code": "ABC-1",
                    "studio": {"id": "st1", "name": "Studio"},
                    "performers": [A1, B1],
                }
            ],
            {A1: {"n": "Anchor", "g": "FEMALE"}, B1: {"n": "Co Star", "g": "FEMALE"}},
            linked=[A1],
        )

    def tearDown(self):
        SD.set_data_root(None)
        self.tmp.cleanup()

    def write_mirror(self, scenes, perf_index, linked):
        cat = {
            "fm": 1,
            "rev": 1,
            "windowDays": 30,
            "chunks": [{"key": "a"}],
        }
        if linked is not None:
            cat["linkedIds"] = linked
        with open(os.path.join(self.dir, "catalog.json"), "w", encoding="utf-8") as f:
            json.dump(cat, f)
        with open(os.path.join(self.dir, "chunk-a.json"), "w", encoding="utf-8") as f:
            json.dump({"fm": 1, "key": "a", "perfIndex": perf_index, "scenes": scenes}, f)

    def sync(self, gql=None, **args):
        payload = {"host": HOST, "endpoint": "https://" + HOST + "/graphql"}
        payload.update(args)
        return SD.do_costars_sync(payload, gql=gql or self.fake_gql, root=self.tmp.name)

    @staticmethod
    def fake_gql(query):
        if "findPerformers" in query:
            return {
                "findPerformers": {
                    "performers": [
                        {
                            "name": "Anchor",
                            "stash_ids": [
                                {"endpoint": "https://" + HOST + "/graphql", "stash_id": A1}
                            ],
                        }
                    ]
                }
            }
        if "findScenes" in query:
            return {"findScenes": {"scenes": []}}
        if "stashBoxes" in query:
            return {"configuration": {"general": {"stashBoxes": []}}}
        return {"configuration": {"plugins": {SD.PLUGIN_ID: {"codeDedupe": False}}}}

    def profile(self, pid):
        return {
            pid: {
                "image": "https://img.test/" + pid + ".jpg",
                "images": [
                    "https://img.test/" + pid + ".jpg",
                    "https://img.test/" + pid + "-2.jpg",
                ],
                "aliases": ["Alias " + pid],
                "birthdate": "1995-02-03",
                "country": "JP",
            }
        }

    def test_live_linked_anchor_excludes_local_actor_when_catalog_baseline_missing(self):
        path = os.path.join(self.dir, "catalog.json")
        with open(path, encoding="utf-8") as f:
            cat = json.load(f)
        cat.pop("linkedIds", None)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(cat, f)
        with mock.patch.object(
            SD, "_costar_box_for_host", return_value={"endpoint": "https://x/graphql", "api_key": "k"}
        ), mock.patch.object(SD, "_box_performer_profiles", side_effect=lambda ep, key, ids, **kw: self.profile(B1)):
            out = self.sync()
        self.assertEqual(out["ranks"], [B1])
        self.assertNotIn("A1", out["ranks"])
    def test_first_sync_returns_only_top96_and_single_cache_file(self):
        with mock.patch.object(
            SD, "_costar_box_for_host", return_value={"endpoint": "https://x/graphql", "api_key": "k"}
        ), mock.patch.object(SD, "_box_performer_profiles", side_effect=lambda ep, key, ids, **kw: self.profile(B1)):
            out = self.sync()
        self.assertEqual(out["ranks"], [B1])
        self.assertEqual(out["removed"], [])
        self.assertEqual(len(out["changed"]), 1)
        entry = out["changed"][0]
        self.assertEqual(entry["image"], f"https://img.test/{B1}.jpg")
        self.assertEqual(
            entry["images"],
            [f"https://img.test/{B1}.jpg", f"https://img.test/{B1}-2.jpg"],
        )
        self.assertEqual(entry["aliases"], [f"Alias {B1}"])
        self.assertEqual(entry["birthdate"], "1995-02-03")
        self.assertEqual(entry["country"], "JP")
        self.assertIsInstance(out["profileMs"], int)
        self.assertTrue(out["profileOk"])
        data_dir = SD.plugin_data_dir(None)
        files = [n for n in os.listdir(data_dir) if n.startswith("actor-cache-")]
        self.assertEqual(files, ["actor-cache-javstash.org.json"])
        with open(os.path.join(data_dir, files[0]), encoding="utf-8") as f:
            doc = json.load(f)
        self.assertIn(B1, doc["actors"])
        self.assertEqual(doc["actors"][B1]["image"], f"https://img.test/{B1}.jpg")
        self.assertEqual(
            doc["actors"][B1]["images"],
            [f"https://img.test/{B1}.jpg", f"https://img.test/{B1}-2.jpg"],
        )

    def test_legacy_cache_without_images_refetches_fresh_actor(self):
        now_ms = int(time.time() * 1000)
        actors = {
            B1: {
                "image": "https://img.test/old.jpg",
                "aliases": ["Old Alias"],
                "birthdate": "1995-02-03",
                "country": "JP",
                "at": now_ms,
                "used": now_ms,
            }
        }
        SD._actor_cache_save(HOST, {"actors": actors}, self.tmp.name)
        with mock.patch.object(
            SD, "_costar_box_for_host", return_value={"endpoint": "https://x/graphql", "api_key": "k"}
        ), mock.patch.object(SD, "_box_performer_profiles", side_effect=lambda ep, key, ids, **kw: self.profile(B1)) as fetch:
            out = self.sync()
        fetch.assert_called_once()
        self.assertEqual(
            out["changed"][0]["images"],
            [f"https://img.test/{B1}.jpg", f"https://img.test/{B1}-2.jpg"],
        )

    def test_incremental_only_returns_changed_entry_and_no_ranks_when_same(self):
        with mock.patch.object(
            SD, "_costar_box_for_host", return_value={"endpoint": "https://x/graphql", "api_key": "k"}
        ), mock.patch.object(SD, "_box_performer_profiles", side_effect=lambda ep, key, ids, **kw: self.profile(B1)):
            first = self.sync()
        known = {first["changed"][0]["id"]: first["changed"][0]["ver"]}
        with mock.patch.object(
            SD, "_costar_box_for_host", return_value={"endpoint": "https://x/graphql", "api_key": "k"}
        ), mock.patch.object(SD, "_box_performer_profiles") as fetch:
            second = self.sync(known=known, ranksHash=first["ranksHash"])
        fetch.assert_not_called()
        self.assertEqual(second["changed"], [])
        self.assertEqual(second["removed"], [])
        self.assertNotIn("ranks", second)
        self.assertNotIn("profileMs", second)
        self.assertEqual(second["ranksHash"], first["ranksHash"])

        stale = {**known, B1: "old-ver"}
        with mock.patch.object(
            SD, "_costar_box_for_host", return_value={"endpoint": "https://x/graphql", "api_key": "k"}
        ), mock.patch.object(SD, "_box_performer_profiles", side_effect=lambda ep, key, ids, **kw: self.profile(B1)):
            third = self.sync(known=stale, ranksHash=first["ranksHash"], force=True)
        self.assertEqual([e["id"] for e in third["changed"]], [B1])
        self.assertEqual(third["changed"][0]["ver"], first["changed"][0]["ver"])
        self.assertNotIn("ranks", third)

    def test_cache_evicts_lru_beyond_1024(self):
        actors = {}
        for idx in range(1025):
            pid = "p%04d" % idx
            actors[pid] = {
                "image": "",
                "aliases": [],
                "birthdate": "",
                "country": "",
                "at": 1,
                "used": idx,
            }
        SD._actor_cache_save(HOST, {"actors": actors}, self.tmp.name)
        with mock.patch.object(
            SD, "_costar_box_for_host", return_value={"endpoint": "https://x/graphql", "api_key": "k"}
        ), mock.patch.object(SD, "_box_performer_profiles", side_effect=lambda ep, key, ids, **kw: self.profile(B1)):
            self.sync()
        with open(os.path.join(SD.plugin_data_dir(None), "actor-cache-javstash.org.json"), encoding="utf-8") as f:
            doc = json.load(f)
        self.assertLessEqual(len(doc["actors"]), 1024)
        self.assertNotIn("p0000", doc["actors"])
        self.assertIn(B1, doc["actors"])

    def test_mirror_missing_is_retryable_and_does_not_cache(self):
        os.remove(os.path.join(self.dir, "catalog.json"))
        out = self.sync()
        self.assertIs(out["ok"], False)
        self.assertIs(out["retryable"], True)
        self.assertNotIn("ranks", out)
        data_dir = SD.plugin_data_dir(None)
        files = [n for n in os.listdir(data_dir) if n.startswith("actor-cache-")] if os.path.isdir(data_dir) else []
        self.assertEqual(files, [])

    def test_owned_scan_failure_marks_degraded(self):
        def failing_gql(query):
            if "findScenes" in query:
                raise RuntimeError("stash unavailable")
            return self.fake_gql(query)

        with mock.patch.object(
            SD, "_costar_box_for_host", return_value={"endpoint": "https://x/graphql", "api_key": "k"}
        ), mock.patch.object(SD, "_box_performer_profiles", side_effect=lambda ep, key, ids, **kw: self.profile(B1)):
            out = self.sync(gql=failing_gql)
        self.assertIn("owned", out.get("degraded", []))
        self.assertEqual(out["ranks"], [B1])

    def test_profile_failure_keeps_old_actor_check_time_and_marks_degraded(self):
        with mock.patch.object(SD.time, "time", return_value=1000.0), mock.patch.object(
            SD, "_costar_box_for_host", return_value={"endpoint": "https://x/graphql", "api_key": "k"}
        ), mock.patch.object(SD, "_box_performer_profiles", side_effect=lambda ep, key, ids, **kw: self.profile(B1)):
            first = self.sync()
        known = {first["changed"][0]["id"]: first["changed"][0]["ver"]}
        with mock.patch.object(SD.time, "time", return_value=5000.0), mock.patch.object(
            SD, "_costar_box_for_host", return_value={"endpoint": "https://x/graphql", "api_key": "k"}
        ), mock.patch.object(SD, "_box_performer_profiles", side_effect=RuntimeError("box down")):
            second = self.sync(known=known, ranksHash=first["ranksHash"], force=True)
        self.assertIn("profiles", second.get("degraded", []))
        with open(os.path.join(SD.plugin_data_dir(None), "actor-cache-javstash.org.json"), encoding="utf-8") as f:
            doc = json.load(f)
        self.assertEqual(doc["actors"][B1]["at"], 1_000_000)
        self.assertEqual(doc["actors"][B1]["image"], f"https://img.test/{B1}.jpg")

    def test_box_missing_marks_degraded_without_writing_profile_check_time(self):
        with mock.patch.object(SD, "_costar_box_for_host", return_value=None):
            out = self.sync()
        self.assertIn("box", out.get("degraded", []))
        self.assertEqual(out["ranks"], [B1])
        with open(os.path.join(SD.plugin_data_dir(None), "actor-cache-javstash.org.json"), encoding="utf-8") as f:
            doc = json.load(f)
        self.assertNotIn(B1, doc["actors"])


if __name__ == "__main__":
    unittest.main()
