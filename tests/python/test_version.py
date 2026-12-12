# -*- coding: utf-8 -*-
"""后端入口的最简契约：能 import、能报版本、runPluginOperation 有回路。

版本号不在源码里手写：构建时把 VERSION_TOKEN 换成 src/plugin/stashDiscover.yml
的 version（见 build.mjs），所以这里按同一规则在内存里注入后加载源码。
"""
import re
import types
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend" / "stashDiscover.py"
MANIFEST = ROOT / "src" / "plugin" / "stashDiscover.yml"
VERSION_TOKEN = "__PLUGIN_VERSION__"


def manifest_version():
    text = MANIFEST.read_text(encoding="utf-8")
    matched = re.search(r"^version:\s*['\"]?([^'\"\s#]+)", text, re.M)
    assert matched, "清单里读不到 version"
    return matched.group(1)


def load_backend(version=None):
    source = BACKEND.read_text(encoding="utf-8")
    if version is not None:
        source = source.replace(VERSION_TOKEN, version)
    module = types.ModuleType("stashDiscover_under_test")
    exec(compile(source, str(BACKEND), "exec"), module.__dict__)
    return module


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
