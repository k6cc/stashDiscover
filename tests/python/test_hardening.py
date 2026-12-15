# -*- coding: utf-8 -*-
"""加固三条欠账：跨进程 meta 锁、full 截断保护、已读立即落盘。

锁的用例真的起子进程：同进程内两把线程锁测不出「跨进程」。
"""
import json
import os
import subprocess
import sys
import tempfile
import textwrap
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from support import load_backend, manifest_version  # noqa: E402

SD = load_backend(manifest_version())
SD.set_today("2026-12-13")

HOST = "stashdb.org"

PROBE = textwrap.dedent(
    """
    import sys, time
    sys.path.insert(0, sys.argv[1])
    from support import load_backend, manifest_version
    SD = load_backend(manifest_version())
    SD.set_data_root(sys.argv[2])
    t0 = time.time()
    try:
        with SD._cross_lock(sys.argv[3], timeout=float(sys.argv[4])):
            print("got %.2f" % (time.time() - t0))
    except ValueError:
        print("blocked %.2f" % (time.time() - t0))
    """
)


def scene(sid, date):
    return {"id": sid, "title": "T-" + sid, "release_date": date}


class CrossProcessLockTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        SD.set_data_root(self.tmp.name)

    def tearDown(self):
        SD.set_data_root(None)
        self.tmp.cleanup()

    def probe(self, name, timeout):
        out = subprocess.run(
            [sys.executable, "-c", PROBE,
             str(Path(__file__).resolve().parent), self.tmp.name, name, str(timeout)],
            capture_output=True, text=True, timeout=60,
        )
        self.assertEqual(out.returncode, 0, out.stderr)
        return out.stdout.strip()

    def test_second_process_is_blocked_until_release(self):
        with SD._cross_lock("meta", timeout=1):
            self.assertTrue(self.probe("meta", 0.3).startswith("blocked"))
        # 释放后子进程能立刻拿到
        self.assertTrue(self.probe("meta", 5).startswith("got"))

    def test_lock_files_are_per_name(self):
        with SD._cross_lock("meta", timeout=1):
            self.assertTrue(self.probe("sync", 0.3).startswith("got"))


class MetaWriteUsesFileLockTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        SD.set_data_root(self.tmp.name)
        self.saved_timeout = SD.LOCK_TIMEOUT_S
        SD.LOCK_TIMEOUT_S = 0.5

    def tearDown(self):
        SD.LOCK_TIMEOUT_S = self.saved_timeout
        SD.set_data_root(None)
        self.tmp.cleanup()

    def test_meta_put_waits_for_file_lock(self):
        """别的进程持锁时，meta_put 不该悄悄写穿（超时后按普通错误回报）。"""
        fragment = {
            "server_connection": {
                "Scheme": "http", "Host": "0.0.0.0", "Port": 9999,
                "SessionCookie": {"Name": "session", "Value": "x"},
                "Dir": self.tmp.name, "PluginDir": self.tmp.name,
            },
            "args": {"mode": "meta_put", "name": "gender", "rev": 0, "data": {"a": 1}},
        }
        with SD._cross_lock("meta", timeout=1):
            out = SD.run_plugin_operation(fragment)
        self.assertFalse(out["ok"])
        self.assertIn("另一个插件进程", out.get("error") or "")
        self.assertEqual(SD.meta_load("gender", root=self.tmp.name)["rev"], 0)


class TruncationGuardTest(unittest.TestCase):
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

    def test_full_truncated_keeps_old_chunks(self):
        scenes = [scene("s%03d" % i, "2026-12-1%d" % (i % 5)) for i in range(40)]
        SD.ingest(HOST, scenes, mode="full", window=365, spill=7)
        before = [m["key"] for m in self.catalog()["chunks"]]
        self.assertGreaterEqual(len(before), 2)

        out = SD.ingest(HOST, [scene("s000", "2026-12-11")], mode="full", window=365, spill=7)
        self.assertTrue(out["truncationSuspected"])
        self.assertEqual(out["dropped"], [])
        self.assertTrue(out["keptStale"])
        self.assertTrue(self.catalog().get("truncated"))
        for key in before:
            self.assertTrue(os.path.isfile(os.path.join(self.dir, "chunk-%s.json" % key)))

    def test_full_steady_state_still_drops(self):
        scenes = [scene("s%03d" % i, "2026-12-11") for i in range(40)]
        SD.ingest(HOST, scenes, mode="full", window=365, spill=7)
        out = SD.ingest(HOST, scenes[:39], mode="full", window=365, spill=7)
        self.assertFalse(out["truncationSuspected"])
        self.assertEqual(out["keptStale"], [])
        self.assertNotIn("truncated", self.catalog())

    def test_small_library_never_flagged(self):
        """上一轮不到 20 条时不猜截断，免得小库永远删不掉旧块。"""
        SD.ingest(HOST, [scene("a1", "2026-12-10"), scene("a2", "2026-12-03")], mode="full")
        out = SD.ingest(HOST, [scene("a1", "2026-12-10")], mode="full")
        self.assertFalse(out["truncationSuspected"])
        self.assertIn("2026-W49", out["dropped"])

    def test_incr_never_flagged(self):
        scenes = [scene("s%03d" % i, "2026-12-11") for i in range(40)]
        SD.ingest(HOST, scenes, mode="full", window=365, spill=7)
        out = SD.ingest(HOST, [scene("s000", "2026-12-11")], mode="incr", sweep=True)
        self.assertFalse(out["truncationSuspected"])


if __name__ == "__main__":
    unittest.main()
