# -*- coding: utf-8 -*-
"""服务端短命剧照 worker 入口：由 media ops 以脱离父进程方式拉起。"""
import json
import os
import sys


def main():
    raw = sys.argv[1] if len(sys.argv) > 1 else "{}"
    try:
        payload = json.loads(raw)
    except ValueError:
        return 1
    plugin_dir = str(payload.get("plugin_dir") or "")
    if plugin_dir and plugin_dir not in sys.path:
        sys.path.insert(0, plugin_dir)
    else:
        here = os.path.dirname(os.path.abspath(__file__))
        parent = os.path.dirname(here)
        if parent not in sys.path:
            sys.path.insert(0, parent)
    try:
        from backend.media import shot_worker
    except ImportError:
        from media import shot_worker
    return shot_worker.run(payload)


if __name__ == "__main__":
    sys.exit(main())
