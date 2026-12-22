# -*- coding: utf-8 -*-
"""关注轮询后台守护进程入口。

由 `stashDiscover.py` 的 `follow_badge_get` 按需拉起：独立进程、脱离调用方会话，
持有 `follow-worker` 文件锁单实例运行，由 `run_follow_worker` 驱动每 6 小时轮询。
"""
import importlib.util
import json
import os
import sys


def _load_backend():
    here = os.path.dirname(os.path.abspath(__file__))
    candidates = [
        os.path.join(os.path.dirname(here), "stashDiscover.py"),
        os.path.join(here, "stashDiscover.py"),
    ]
    for path in candidates:
        if os.path.isfile(path):
            spec = importlib.util.spec_from_file_location("stashDiscover_follow_runtime", path)
            if spec is None or spec.loader is None:
                continue
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
            return module
    raise RuntimeError("stashDiscover backend entry not found")


def main():
    raw = sys.argv[1] if len(sys.argv) > 1 else "{}"
    try:
        conn = json.loads(raw) if raw.strip() else {}
    except ValueError:
        conn = {}
    backend = _load_backend()
    return backend.run_follow_worker(conn)


if __name__ == "__main__":
    raise SystemExit(main() or 0)
