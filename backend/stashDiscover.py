# -*- coding: utf-8 -*-
"""stashDiscover 后端入口。

P0 只提供版本常量与一条最简 runPluginOperation 回路，用来验证
「dist 里的 py 能 import、能报出版本」；真正的 ops/services 从 P2 起填充。
"""
import json
import sys

# 构建时由 build.mjs 用 src/plugin/stashDiscover.yml 的 version 替换
PLUGIN_VERSION = "__PLUGIN_VERSION__"

PLUGIN_ID = "stashDiscover"


def read_version():
    """当前构建的插件版本。"""
    return PLUGIN_VERSION


def run_plugin_operation(payload):
    """最简 runPluginOperation：回版本与 mode，不做任何业务。"""
    args = payload.get("args") if isinstance(payload, dict) else None
    mode = args.get("mode") if isinstance(args, dict) else None
    return {
        "output": "ok",
        "error": None,
        "version": read_version(),
        "mode": mode,
    }


def main():
    raw = sys.stdin.read()
    try:
        payload = json.loads(raw) if raw.strip() else {}
    except json.JSONDecodeError:
        payload = {}
    print(json.dumps(run_plugin_operation(payload)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
