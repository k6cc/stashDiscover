# -*- coding: utf-8 -*-
"""py 测试共用：按构建规则加载后端模块（版本号在内存里注入，不写盘）。"""
import re
import types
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
    """按 build.mjs 的注入规则加载后端模块。"""
    source = BACKEND.read_text(encoding="utf-8")
    if version is not None:
        source = source.replace(VERSION_TOKEN, version)
    module = types.ModuleType("stashDiscover_under_test")
    # 真实运行时 Stash 用文件路径启动插件，__file__ 一定存在；exec 里补上同语义
    module.__file__ = str(BACKEND)
    exec(compile(source, str(BACKEND), "exec"), module.__dict__)
    return module
