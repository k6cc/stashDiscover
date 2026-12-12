# -*- coding: utf-8 -*-
"""后端入口的最简契约：能 import、能报版本、runPluginOperation 有回路。"""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from support import BACKEND, VERSION_TOKEN, load_backend, manifest_version  # noqa: E402


class VersionTest(unittest.TestCase):
    def test_source_has_injection_point(self):
        self.assertIn(VERSION_TOKEN, BACKEND.read_text(encoding="utf-8"))

    def test_injected_version_matches_manifest(self):
        module = load_backend(manifest_version())
        self.assertEqual(module.read_version(), manifest_version())

    def test_run_plugin_operation_reports_version(self):
        version = manifest_version()
        result = load_backend(version).run_plugin_operation({"args": {"mode": "ping"}})
        self.assertEqual(result["version"], version)
        self.assertEqual(result["mode"], "ping")
        self.assertIsNone(result["error"])


if __name__ == "__main__":
    unittest.main()
