# -*- coding: utf-8 -*-
"""忽略名单：增量合并、rev/stale、1 万条淘汰、分块查询与搜索、id 集。

全部在临时目录里跑，不碰真实 plugin-data，也不发网络。
"""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from support import load_backend, manifest_version  # noqa: E402

SD = load_backend(manifest_version())
EP = "https://stashdb.org/graphql"


def scene_rec(at, title="Title", code="ABC-1", studio="Studio", performers=("A",)):
    return {"at": at, "title": title, "code": code, "studio": studio, "p": list(performers)}


def perf_rec(at, name="Actor", aliases=()):
    return {"at": at, "name": name, "alias_list": list(aliases)}


class IgnoreMergeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        SD.set_data_root(self.tmp.name)

    def tearDown(self):
        SD.set_data_root(None)
        self.tmp.cleanup()

    def test_add_delete_and_rev(self):
        add = SD.do_meta_merge({
            "name": "ignore", "rev": 0,
            "add": {"scenes": {EP + ":s1": scene_rec(10)}, "performers": {}},
            "del": [],
        })
        self.assertTrue(add["ok"])
        self.assertEqual(add["rev"], 1)
        self.assertEqual(add["added"], 1)

        again = SD.do_meta_merge({
            "name": "ignore", "rev": 1,
            "add": {"scenes": {}, "performers": {EP + ":p1": perf_rec(20, aliases=["Alias"])}},
            "del": [],
        })
        self.assertEqual(again["added"], 1)

        deleted = SD.do_meta_merge({
            "name": "ignore", "rev": 2,
            "add": {"scenes": {}, "performers": {}},
            "del": ["scenes:" + EP + ":s1"],
        })
        self.assertEqual(deleted["deleted"], 1)
        data = SD.do_meta_get({"name": "ignore"})["data"]
        self.assertNotIn(EP + ":s1", data["scenes"])
        self.assertIn(EP + ":p1", data["performers"])

    def test_stale_returns_ids_and_does_not_write(self):
        SD.do_meta_merge({"name": "ignore", "rev": 0,
                          "add": {"scenes": {EP + ":s1": scene_rec(1)}}, "del": []})
        got = SD.do_meta_merge({"name": "ignore", "rev": 0,
                                "add": {"scenes": {EP + ":s2": scene_rec(2)}}, "del": []})
        self.assertFalse(got["ok"])
        self.assertTrue(got["stale"])
        self.assertEqual(got["ids"]["scenes"][EP], ["s1"])

    def test_trim_keeps_newest_and_reports_dropped_keys(self):
        old_max = SD.IGNORE_MAX_PER_KIND
        SD.IGNORE_MAX_PER_KIND = 3
        try:
            add = {"scenes": {EP + ":s%d" % i: scene_rec(i) for i in range(1, 5)}}
            got = SD.do_meta_merge({"name": "ignore", "rev": 0, "add": add, "del": []})
            self.assertEqual(got["dropped"], 1)
            self.assertEqual(got["droppedKeys"], ["scenes:" + EP + ":s1"])
            self.assertEqual(got["trimmed"], 1)
            data = SD.do_meta_get({"name": "ignore"})["data"]
            self.assertEqual(sorted(data["scenes"].keys()), [EP + ":s2", EP + ":s3", EP + ":s4"])
        finally:
            SD.IGNORE_MAX_PER_KIND = old_max

    def test_batch_limit(self):
        add = {"scenes": {EP + ":s%d" % i: scene_rec(i) for i in range(SD.IGNORE_MERGE_MAX + 1)}}
        with self.assertRaises(ValueError):
            SD.do_meta_merge({"name": "ignore", "rev": 0, "add": add, "del": []})

    def test_empty_batch_does_not_bump_rev(self):
        SD.do_meta_merge({"name": "ignore", "rev": 0,
                          "add": {"scenes": {EP + ":s1": scene_rec(1)}}, "del": []})
        got = SD.do_meta_merge({"name": "ignore", "rev": 1,
                                "add": {"scenes": {}, "performers": {}},
                                "del": ["scenes:" + EP + ":missing"]})
        self.assertEqual(got["rev"], 1)


class IgnoreQueryTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        SD.set_data_root(self.tmp.name)
        add = {
            "scenes": {
                EP + ":s1": scene_rec(10, title="Alpha", code="ABC-1", performers=("Moe",)),
                EP + ":s2": scene_rec(30, title="Beta", code="XYZ-2"),
                EP + ":s3": scene_rec(20, title="Gamma", code="QQQ-3"),
            },
            "performers": {EP + ":p1": perf_rec(40, name="Moe Amatsuka", aliases=["Moe"])},
        }
        SD.do_meta_merge({"name": "ignore", "rev": 0, "add": add, "del": []})

    def tearDown(self):
        SD.set_data_root(None)
        self.tmp.cleanup()

    def test_order_offset_limit(self):
        page = SD.do_meta_query({"name": "ignore", "kind": "scenes", "offset": 0, "limit": 2})
        self.assertEqual(page["total"], 3)
        self.assertEqual([row["key"] for row in page["rows"]], [EP + ":s2", EP + ":s3"])
        page2 = SD.do_meta_query({"name": "ignore", "kind": "scenes", "offset": 2, "limit": 2})
        self.assertEqual([row["key"] for row in page2["rows"]], [EP + ":s1"])

    def test_search_normalizes_fullwidth_and_separators(self):
        hits = SD.do_meta_query({"name": "ignore", "kind": "scenes", "q": "ＡＢＣ１", "limit": 10})
        self.assertEqual([row["key"] for row in hits["rows"]], [EP + ":s1"])
        by_actor = SD.do_meta_query({"name": "ignore", "kind": "scenes", "q": "moe", "limit": 10})
        self.assertEqual([row["key"] for row in by_actor["rows"]], [EP + ":s1"])
        alias = SD.do_meta_query({"name": "ignore", "kind": "performers", "q": "amatsuka", "limit": 10})
        self.assertEqual([row["key"] for row in alias["rows"]], [EP + ":p1"])

    def test_ids_only_and_rev_only(self):
        ids = SD.do_meta_query({"name": "ignore", "idsOnly": True})
        self.assertEqual(sorted(ids["ids"]["scenes"][EP]), ["s1", "s2", "s3"])
        self.assertEqual(ids["ids"]["performers"][EP], ["p1"])
        peek = SD.do_meta_query({"name": "ignore", "kind": "scenes", "limit": 0})
        self.assertEqual(peek["rev"], ids["rev"])
        self.assertNotIn("rows", peek)
        self.assertTrue(peek["peek"])
        # 文件头快速路径不解析整份，trimmed/total 不保证真值（与原版同口径）
        self.assertEqual(peek["total"], 0)

    def test_meta_peek_rev_rejects_truncated_tail(self):
        SD.meta_save("ignore", 7, {"scenes": {}, "performers": {}, "trimmed": 0})
        self.assertEqual(SD.meta_peek_rev("ignore"), 7)
        p = SD.meta_path("ignore")
        with open(p, "w", encoding="utf-8") as f:
            f.write('{"rev":9,"updatedAt":1,"data":{')
        self.assertIsNone(SD.meta_peek_rev("ignore"))

    def test_limit_capped_and_kind_validated(self):
        page = SD.do_meta_query({"name": "ignore", "kind": "scenes", "limit": 999})
        self.assertLessEqual(page["limit"], SD.META_QUERY_MAX)
        with self.assertRaises(ValueError):
            SD.do_meta_query({"name": "ignore", "kind": "nope"})


if __name__ == "__main__":
    unittest.main()
