"""补档「关联」后的剧照 / 封面 / 合集落盘任务。

关联成功时只登记一个任务（写场景自定义字段 ssd_link_media="1" 作为与
JavShotsAuto 的避让标记），真正的下载与建库在后台 tick 里按队列逐条执行，
失败不影响「已关联」这个结果本身。

状态单独存放在 backfill 数据目录下的 link_media.json，按 sceneId 一条：

    {"items": {sceneId: {status, shots:{done,total}, cover, gallery, group,
                         error, attempts, nextAt, createdAt, updatedAt, ...}}}

status: queued / running / done / skipped / failed（queued/running/done 为
活跃态，skipped/failed 为终态；failed 会自动重试 MAX_ATTEMPTS 次）。
"""

import base64
import json
import os
import re
import shutil
import subprocess
import tempfile
import time
import urllib.parse

from ..media import ops as media_ops
from ..media import rules as media_rules
from ..media import store as media_store

try:
    from . import engine
except ImportError:  # pragma: no cover - 打包后被外层模块导入时走绝对导入
    from backend.backfill import engine


LINK_MEDIA_FLAG = "ssd_link_media"
STATE_FILE = "link_media.json"
MAX_ENTRIES = 1000
MAX_ATTEMPTS = 3
RETRY_DELAYS = (30, 120)
STALE_RUNNING_S = 15 * 60
SCAN_TIMEOUT_S = 60

MIN_SHOT_W = 300
MIN_SHOT_H = 200
MIN_SHOT_BYTES = 20 * 1024
MAX_SHOT_BYTES = 12 * 1024 * 1024

POSTER_NAME_SUFFIX = "-poster.jpg"
FANART_NAME_SUFFIX = "-fanart.jpg"
POSTER_LANDSCAPE_RATIO = 1.2
PORTRAIT_RATIO_W = 1032
PORTRAIT_RATIO_H = 1468
BIG_POSTER_W = 600
BIG_FANART_W = 1600
MIN_POSTER_W = 300
MIN_POSTER_BYTES = 5 * 1024

R18_JSON_URL = "https://r18.dev/videos/vod/movies/detail/-/combined=%s/json"
CODE_RE = re.compile(r"^([A-Za-z]{2,10})-(\d{2,6})$")
R18_ID_RE = re.compile(r"r18\.dev/videos/vod/movies/detail/-/id=([A-Za-z0-9-]+)", re.IGNORECASE)
MULTIPART_RE = re.compile(r"[-_](?:(?:cd|disc|part|pt)\d+|[a-z])$", re.IGNORECASE)
PL_RE = re.compile(r"pl\.(?:jpe?g|png|webp)(?:$|\?)", re.IGNORECASE)
TITLE_SUFFIX_PATTERNS = [
    r"CD\d+",
    r"Disc\d+",
    r"Part\d+",
    r"Pt\d+",
    r"[a-zA-Z]",
    r"\d+K",
    r"无码|无插件|破解|中文字幕|字幕|高清|超清",
]

SCENE_QUERY = """
query($id: ID!) {
  findScene(id: $id) {
    id title code details urls date rating100
    custom_fields
    files { path }
    galleries { id }
    groups { group { id } }
    performers { id }
    studio { id }
    tags { id }
  }
}
"""


# ─── 状态文件 ────────────────────────────────────────────────────────────


def state_path(ctx):
    return os.path.join(engine.data_dir(ctx), STATE_FILE)


def _now():
    return int(time.time())


def _empty_state():
    return {"version": 1, "items": {}}


def _normalize_state(raw):
    state = _empty_state()
    if not isinstance(raw, dict):
        return state
    items = raw.get("items")
    if isinstance(items, dict):
        state["items"] = {
            str(k): dict(v) for k, v in items.items() if isinstance(v, dict)
        }
    return state


def _load(ctx):
    try:
        with open(state_path(ctx), encoding="utf-8") as handle:
            return _normalize_state(json.load(handle))
    except (OSError, ValueError):
        return _empty_state()


def _save(ctx, state):
    path = state_path(ctx)
    tmp = path + ".tmp-%d" % os.getpid()
    text = json.dumps(state, ensure_ascii=False, separators=(",", ":"))
    with open(tmp, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(text)
    os.replace(tmp, path)


def _lock_path(ctx):
    return os.path.join(engine.data_dir(ctx), STATE_FILE + ".lock")


class _Locked:
    """跨进程互斥（fcntl / msvcrt），拿不到锁直接抛错由调用方重试。"""

    def __init__(self, ctx):
        self._path = _lock_path(ctx)
        self._fh = None

    def __enter__(self):
        fh = open(self._path, "a+b")
        self._fh = fh
        try:
            import fcntl  # type: ignore

            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            return
        except ImportError:
            pass
        except OSError as exc:
            fh.close()
            self._fh = None
            raise ValueError("link_media busy") from exc
        try:
            import msvcrt  # type: ignore
        except ImportError:
            return
        if os.fstat(fh.fileno()).st_size == 0:
            fh.write(b"\0")
            fh.flush()
        deadline = time.time() + 5.0
        while True:
            try:
                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                return
            except OSError as exc:
                if time.time() >= deadline:
                    fh.close()
                    self._fh = None
                    raise ValueError("link_media busy") from exc
                time.sleep(0.05)

    def __exit__(self, *_exc):
        fh = self._fh
        self._fh = None
        if fh is None:
            return False
        try:
            try:
                import msvcrt  # type: ignore

                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
            except ImportError:
                import fcntl  # type: ignore

                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
        except OSError:
            pass
        try:
            fh.close()
        except OSError:
            pass
        return False


def _prune(items):
    if len(items) <= MAX_ENTRIES:
        return
    terminal = [
        (int(v.get("updatedAt") or 0), k)
        for k, v in items.items()
        if v.get("status") in ("done", "skipped", "failed")
    ]
    terminal.sort()
    for _, key in terminal:
        if len(items) <= MAX_ENTRIES:
            break
        items.pop(key, None)


# ─── 对外 API ────────────────────────────────────────────────────────────


def pending(ctx):
    """队列里是否有待办/在跑的任务（tick 判忙、ticker 延长轮询间隔用）。"""
    data = _load(ctx)
    for item in (data.get("items") or {}).values():
        if item.get("status") in ("queued", "running"):
            return True
    return False


def status_map(ctx):
    """{sceneId: 媒体状态}，读 history 时按 sceneId 附到 linked 记录上。"""
    data = _load(ctx)
    out = {}
    for sid, item in (data.get("items") or {}).items():
        row = {
            "status": str(item.get("status") or ""),
            "shots": {
                "done": int((item.get("shots") or {}).get("done") or 0),
                "total": int((item.get("shots") or {}).get("total") or 0),
            },
            "cover": str(item.get("cover") or ""),
            "gallery": str(item.get("gallery") or ""),
            "group": str(item.get("group") or ""),
            "error": str(item.get("error") or ""),
            "updatedAt": int(item.get("updatedAt") or 0),
        }
        raw_opts = item.get("options")
        if isinstance(raw_opts, dict):
            opts = _normalize_options(raw_opts)
            row["options"] = {k: bool(opts.get(k)) for k in LINK_OPTION_KEYS}
        out[str(sid)] = row
    return out


def status_for(ctx, scene_id):
    return status_map(ctx).get(str(scene_id or ""))


LINK_OPTION_KEYS = ("cover", "shots", "gallery", "group")


def _normalize_options(raw, legacy=False):
    """把控制项或任务快照归一成 {cover, shots, gallery, group, shotDir, shotLimit}。

    legacy=True 用于旧版本入队、没有 options 快照的任务：按旧行为四项全做。
    """
    if not isinstance(raw, dict):
        if not legacy:
            raw = {}
        else:
            return {
                "cover": True,
                "shots": True,
                "gallery": True,
                "group": True,
                "shotDir": engine.LINK_SHOT_DIR_DEFAULT,
                "shotLimit": engine.LINK_SHOT_LIMIT_DEFAULT,
            }
    cover = bool(raw.get("cover"))
    shots = bool(raw.get("shots"))
    return {
        "cover": cover,
        "shots": shots,
        # 图库必须有海报或剧照作为素材，联动在服务端再兜一次。
        "gallery": bool(raw.get("gallery")) and (cover or shots),
        "group": bool(raw.get("group")),
        "shotDir": engine.normalize_link_shot_dir(raw.get("shotDir")),
        "shotLimit": engine.normalize_link_shot_limit(raw.get("shotLimit")),
    }


def _options_from_control(ctrl):
    ctrl = ctrl or {}
    return _normalize_options(
        {
            "cover": bool(ctrl.get("linkCover")),
            "shots": bool(ctrl.get("linkShots")),
            "gallery": bool(ctrl.get("linkGallery")),
            "group": bool(ctrl.get("linkGroup")),
            "shotDir": ctrl.get("linkShotDir"),
            "shotLimit": ctrl.get("linkShotLimit"),
        }
    )


def _options_enabled(opts):
    return any(bool((opts or {}).get(k)) for k in LINK_OPTION_KEYS)


def _item_options(item):
    raw = (item or {}).get("options")
    if isinstance(raw, dict):
        return _normalize_options(raw)
    return _normalize_options(None, legacy=True)


def on_linked(ctx, st, scene_id, rec=None, host="", remote_id=""):
    """关联成功钩子：至少一个保存开关开着才写 marker + 入队，毫秒级返回。"""
    try:
        ctrl = engine.get_control(st)
        opts = _options_from_control(ctrl)
        if not _options_enabled(opts):
            return False
        sid = str(scene_id or "").strip()
        if not sid:
            return False
        host = str(host or (rec or {}).get("host") or "").strip().lower()
        remote_id = str(remote_id or (rec or {}).get("remoteId") or "").strip()
        now = _now()
        with _Locked(ctx):
            data = _load(ctx)
            items = data["items"]
            existing = items.get(sid)
            if isinstance(existing, dict) and existing.get("status") in (
                "queued",
                "running",
                "done",
            ):
                return False
            items[sid] = {
                "sceneId": sid,
                "status": "queued",
                "shots": {"done": 0, "total": 0},
                "cover": "",
                "gallery": "",
                "group": "",
                "error": "",
                "options": opts,
                "host": host,
                "remoteId": remote_id,
                "attempts": 0,
                "nextAt": now,
                "createdAt": now,
                "updatedAt": now,
                "startedAt": 0,
                "finishedAt": 0,
            }
            _prune(items)
            _save(ctx, data)
        _write_marker(ctx, sid)
        _ensure_worker(ctx, st)
        return True
    except Exception as exc:  # noqa: BLE001 - 钩子不能把关联本身弄失败
        engine.log_warn("link_media on_linked failed: %s" % exc)
        return False


def _write_marker(ctx, scene_id):
    mutation = (
        "mutation($id: ID!, $v: CustomFieldsInput) "
        "{ sceneUpdate(input: {id: $id, custom_fields: $v}) { id } }"
    )
    try:
        ctx.gql(mutation, {"id": str(scene_id), "v": {"partial": {LINK_MEDIA_FLAG: "1"}}})
    except Exception as exc:  # noqa: BLE001
        engine.log_warn("link_media marker write failed (%s): %s" % (scene_id, exc))


def _ensure_worker(ctx, st):
    try:
        status = engine.daemon_status(st, ctx)
        if status.get("alive"):
            return
        engine.start_worker(ctx, st, want=False)
    except Exception as exc:  # noqa: BLE001
        engine.log_warn("link_media worker start failed: %s" % exc)


def _claim_next(ctx):
    """认领一条可跑的任务；认领即把 status 置 running、attempts+1。"""
    now = _now()
    with _Locked(ctx):
        data = _load(ctx)
        items = data["items"]
        changed = False
        while True:
            due = []
            stale_key = None
            stale_at = 0
            for sid, item in items.items():
                status = item.get("status")
                if status == "queued":
                    if int(item.get("nextAt") or 0) <= now:
                        due.append((int(item.get("createdAt") or 0), sid))
                elif status == "running":
                    started = int(item.get("startedAt") or 0)
                    if now - started > STALE_RUNNING_S:
                        if int(item.get("attempts") or 0) >= MAX_ATTEMPTS:
                            item["status"] = "failed"
                            item["error"] = item.get("error") or "interrupted"
                            item["updatedAt"] = now
                            item["finishedAt"] = now
                            item["nextAt"] = 0
                            changed = True
                        else:
                            created = int(item.get("createdAt") or 0)
                            if stale_key is None or created < stale_at:
                                stale_key, stale_at = sid, created
            pick = None
            if due:
                due.sort()
                pick = due[0][1]
            elif stale_key is not None:
                pick = stale_key
            if pick is None:
                if changed:
                    _save(ctx, data)
                return None
            item = items[pick]
            item["status"] = "running"
            item["startedAt"] = now
            item["updatedAt"] = now
            item["attempts"] = int(item.get("attempts") or 0) + 1
            item["nextAt"] = 0
            _save(ctx, data)
            return dict(item)


def _finish(ctx, scene_id, item, outcome):
    now = _now()
    status = str(outcome.get("status") or "failed")
    attempts = int(item.get("attempts") or 0)
    with _Locked(ctx):
        data = _load(ctx)
        cur = data["items"].get(scene_id)
        if not isinstance(cur, dict):
            cur = {"sceneId": scene_id}
            data["items"][scene_id] = cur
        cur.update(
            {
                "sceneId": scene_id,
                "shots": outcome.get("shots") or cur.get("shots") or {"done": 0, "total": 0},
                "cover": str(outcome.get("cover") or ""),
                "gallery": str(outcome.get("gallery") or ""),
                "group": str(outcome.get("group") or ""),
                "error": str(outcome.get("error") or ""),
                "mediaSource": str(outcome.get("source") or ""),
                "attempts": attempts,
                "updatedAt": now,
            }
        )
        raw_opts = outcome.get("options")
        if not isinstance(raw_opts, dict):
            raw_opts = cur.get("options")
        if isinstance(raw_opts, dict):
            cur["options"] = _normalize_options(raw_opts)
        if status == "failed" and attempts < MAX_ATTEMPTS:
            cur["status"] = "queued"
            delay = RETRY_DELAYS[min(max(attempts - 1, 0), len(RETRY_DELAYS) - 1)]
            cur["nextAt"] = now + delay
            cur["finishedAt"] = 0
        else:
            cur["status"] = status
            cur["nextAt"] = 0
            cur["finishedAt"] = now
        _save(ctx, data)


def run_jobs(ctx, st=None, left=None, max_jobs=1):
    """tick 里消费队列：最多跑 max_jobs 条，返回处理条数。"""
    done = 0
    while done < max_jobs:
        if left is not None:
            try:
                if float(left()) <= 2.0:
                    break
            except Exception:  # noqa: BLE001
                pass
        try:
            item = _claim_next(ctx)
        except Exception as exc:  # noqa: BLE001
            engine.log_warn("link_media claim failed: %s" % exc)
            break
        if item is None:
            break
        sid = str(item.get("sceneId") or "")
        deadline = None
        if left is not None:
            try:
                deadline = time.time() + max(0.0, float(left()))
            except Exception:  # noqa: BLE001
                deadline = None
        try:
            outcome = _process(ctx, item, deadline=deadline)
        except Exception as exc:  # noqa: BLE001
            outcome = _outcome("failed", error="%s: %s" % (type(exc).__name__, exc))
        try:
            _finish(ctx, sid, item, outcome)
        except Exception as exc:  # noqa: BLE001
            engine.log_warn("link_media finish failed (%s): %s" % (sid, exc))
            break
        done += 1
    return done


# ─── 取数 ────────────────────────────────────────────────────────────────


def _empty_assets():
    return {"shots": [], "cover": {"portrait": [], "landscape": [], "candidates": []}, "series": {}, "source": "", "matchedRule": "", "errors": []}


def _strip_multipart(base):
    value = str(base or "").strip()
    while True:
        new = MULTIPART_RE.sub("", value)
        if new == value or not new:
            return value
        value = new


def _strip_title_suffix(title):
    t = str(title or "").strip()
    if not t:
        return ""
    while True:
        prev = t
        for pat in TITLE_SUFFIX_PATTERNS:
            t = re.sub(r"\s+" + pat + r"$", "", t, flags=re.IGNORECASE).strip()
        if t == prev:
            break
    return t


def _gallery_titles(scene, base):
    titles = []

    def add(value):
        text = str(value or "").strip()
        if text and text not in titles:
            titles.append(text)

    add(_strip_title_suffix(scene.get("title")))
    add(base)
    if CODE_RE.match(base or ""):
        add(str(base).split(" ")[0])
    add(_strip_multipart(base))
    return titles


def _host_of(endpoint):
    text = str(endpoint or "").strip()
    if not text:
        return ""
    if "://" not in text:
        text = "http://" + text
    try:
        parsed = urllib.parse.urlsplit(text)
    except ValueError:
        return ""
    host = (parsed.hostname or "").lower()
    if host.startswith("www."):
        host = host[4:]
    return host


def _source_for(scene, item):
    for sid in scene.get("stash_ids") or []:
        if not isinstance(sid, dict):
            continue
        host = _host_of(sid.get("endpoint"))
        remote = str(sid.get("stash_id") or "").strip()
        if host and remote:
            return host, remote
    host = str((item or {}).get("host") or "").strip().lower()
    if host.startswith("www."):
        host = host[4:]
    remote = str((item or {}).get("remoteId") or "").strip()
    if host and remote:
        return host, remote
    return "", ""


def _media_data_dir(ctx):
    """媒体缓存根目录（<plugin-data>/stashDiscover）。"""
    return os.path.dirname(engine.data_dir(ctx))


def _cache_lookup(ctx, source, scene_id):
    if not source or not scene_id:
        return None
    try:
        state = media_store.load_state(_media_data_dir(ctx))
    except Exception:  # noqa: BLE001
        return None
    entry = (state.get("entries") or {}).get("%s|%s" % (source.lower(), scene_id))
    if not isinstance(entry, dict):
        return None
    checked_at = int(entry.get("checkedAt") or 0)
    now_ms = media_store.now_ms()
    if not checked_at or now_ms - checked_at > media_store.PROBE_TTL_MS:
        return None
    if entry.get("shotsStatus") != "ok":
        return None
    shots = [str(u or "").strip() for u in entry.get("shots") or [] if str(u or "").strip()]
    if not shots:
        return None
    return {
        "shots": shots,
        "shotsLocal": entry.get("shotsLocal") or {},
        "state": state,
    }


def _cached_shot_bytes(ctx, cache, url):
    if not cache:
        return None
    rel = str((cache.get("shotsLocal") or {}).get(url) or "")
    if not rel:
        return None
    try:
        state = cache.get("state") or {}
        record = (state.get("files") or {}).get(media_store.file_id("shot", url))
        if not isinstance(record, dict) or record.get("status") != "ok":
            return None
        if media_store.effective_expiry_ms(state, record) <= media_store.now_ms():
            return None
        path = media_store.asset_path(_media_data_dir(ctx), rel)
        if not os.path.isfile(path):
            return None
        with open(path, "rb") as handle:
            data = handle.read(MAX_SHOT_BYTES + 1)
        if len(data) > MAX_SHOT_BYTES:
            return None
        return data
    except Exception:  # noqa: BLE001
        return None


def _content_id(scene, urls, base):
    code = str(scene.get("code") or "").strip()
    if CODE_RE.match(code):
        return media_rules._pad_id(code, 5)
    for url in urls:
        match = R18_ID_RE.search(str(url or ""))
        if match:
            raw = match.group(1).strip("-")
            m2 = CODE_RE.match(raw)
            return media_rules._pad_id(m2.group(0), 5) if m2 else raw.lower().replace("-", "")
    stripped = _strip_multipart(base)
    for value in (base, stripped):
        if value and CODE_RE.match(value):
            return media_rules._pad_id(value, 5)
    return ""


def _cover_filled(cover):
    if not isinstance(cover, dict):
        return False
    return bool(cover.get("portrait") or cover.get("landscape") or cover.get("candidates"))


def _resolve_assets(scene, base, urls, cache, item, options=None):
    """按已开启的保存项多源优先 → 缓存 → r18 兜底补齐；返回 (assets, source, cache, errors)。"""
    opts = _normalize_options(options) if options is not None else _normalize_options(None, legacy=True)
    need_shots = bool(opts["shots"])
    need_cover = bool(opts["cover"] or opts["group"])
    need_series = bool(opts["group"])
    shots = list((cache or {}).get("shots") or []) if need_shots else []
    source = "cache" if shots else ""
    errors = []

    discovered = _empty_assets()
    if urls and (need_shots or need_cover or need_series):
        try:
            discovered = media_rules.discover(urls) or _empty_assets()
        except Exception as exc:  # noqa: BLE001
            errors.append("rules: %s" % exc)
            discovered = _empty_assets()
    if need_shots and discovered.get("shots") and not shots:
        shots = list(discovered.get("shots") or [])
        source = str(discovered.get("source") or discovered.get("matchedRule") or "")

    r18_cache = {"value": discovered if discovered.get("matchedRule") == "r18" else None}
    cid_holder = {"cid": None}

    def r18_assets():
        if r18_cache["value"] is not None:
            return r18_cache["value"]
        if cid_holder["cid"] is None:
            try:
                cid_holder["cid"] = _content_id(scene, urls, base)
            except Exception:  # noqa: BLE001
                cid_holder["cid"] = ""
        cid = cid_holder["cid"]
        if not cid:
            r18_cache["value"] = _empty_assets()
            return r18_cache["value"]
        try:
            r18_cache["value"] = media_rules.discover([R18_JSON_URL % cid]) or _empty_assets()
        except Exception as exc:  # noqa: BLE001
            errors.append("r18: %s" % exc)
            r18_cache["value"] = _empty_assets()
        return r18_cache["value"]

    if need_shots and not shots:
        r18 = r18_assets()
        if r18.get("shots"):
            shots = list(r18.get("shots") or [])
            source = str(r18.get("source") or "r18")

    cover = {}
    if need_cover:
        cover = discovered.get("cover") if isinstance(discovered.get("cover"), dict) else {}
        if not _cover_filled(cover):
            r18 = r18_assets()
            if isinstance(r18.get("cover"), dict) and _cover_filled(r18.get("cover")):
                cover = r18["cover"]
    series = {}
    if need_series:
        series = discovered.get("series") if isinstance(discovered.get("series"), dict) else {}
        if not (str(series.get("id") or "").strip() or str(series.get("name") or "").strip()):
            r18 = r18_assets()
            if isinstance(r18.get("series"), dict) and (
                str(r18["series"].get("id") or "").strip()
                or str(r18["series"].get("name") or "").strip()
            ):
                series = r18["series"]

    normalized_cover = {
        "portrait": [str(u) for u in (cover.get("portrait") or []) if str(u or "").strip()],
        "landscape": [str(u) for u in (cover.get("landscape") or []) if str(u or "").strip()],
        "candidates": [str(u) for u in (cover.get("candidates") or []) if str(u or "").strip()],
    }
    normalized_series = {
        "id": str((series or {}).get("id") or "").strip(),
        "name": str((series or {}).get("name") or "").strip(),
    }
    assets = {
        "shots": shots[: opts["shotLimit"]] if need_shots else [],
        "cover": normalized_cover,
        "series": normalized_series,
    }
    return assets, source, cache, errors


# ─── 图片工具 ────────────────────────────────────────────────────────────


def _image_dimensions(data):
    """返回 (w, h)；认不出来的格式返回 None（按体积判定）。"""
    try:
        if not data:
            return None
        if data[:8] == b"\x89PNG\r\n\x1a\n" and len(data) >= 24:
            w = int.from_bytes(data[16:20], "big")
            h = int.from_bytes(data[20:24], "big")
            return (w, h) if w and h else None
        if data[:2] == b"\xff\xd8":
            i = 2
            n = len(data)
            while i + 9 < n:
                if data[i] != 0xFF:
                    i += 1
                    continue
                marker = data[i + 1]
                while marker == 0xFF and i + 2 < n:
                    i += 1
                    marker = data[i + 1]
                if marker in (0xD8, 0x01) or 0xD0 <= marker <= 0xD7:
                    i += 2
                    continue
                seg_len = int.from_bytes(data[i + 2:i + 4], "big")
                if seg_len < 2:
                    return None
                if marker in (0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF):
                    h = int.from_bytes(data[i + 5:i + 7], "big")
                    w = int.from_bytes(data[i + 7:i + 9], "big")
                    return (w, h) if w and h else None
                if marker == 0xDA:
                    break
                i += 2 + seg_len
            return None
        if data[:4] == b"RIFF" and data[8:12] == b"WEBP" and len(data) >= 30:
            chunk = data[12:16]
            if chunk == b"VP8X":
                w = 1 + int.from_bytes(data[24:27], "little")
                h = 1 + int.from_bytes(data[27:30], "little")
                return (w, h)
            if chunk == b"VP8 " and len(data) >= 30:
                w = int.from_bytes(data[26:28], "little") & 0x3FFF
                h = int.from_bytes(data[28:30], "little") & 0x3FFF
                return (w, h) if w and h else None
            if chunk == b"VP8L" and len(data) >= 25:
                b = int.from_bytes(data[21:25], "little")
                w = (b & 0x3FFF) + 1
                h = ((b >> 14) & 0x3FFF) + 1
                return (w, h)
        return None
    except Exception:  # noqa: BLE001
        return None


def _ext_of(data, url=""):
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    if data[:3] == b"GIF":
        return ".gif"
    if data[:2] == b"\xff\xd8":
        return ".jpg"
    lower = str(url or "").lower().split("?")[0]
    for ext in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
        if lower.endswith(ext):
            return ".jpg" if ext == ".jpeg" else ext
    return ".jpg"


def _valid_shot(data):
    if not data or len(data) < MIN_SHOT_BYTES or len(data) > MAX_SHOT_BYTES:
        return False
    dims = _image_dimensions(data)
    if dims:
        w, h = dims
        if w < MIN_SHOT_W or h < MIN_SHOT_H:
            return False
    return True


def _looks_like_pl(url):
    return bool(PL_RE.search(str(url or "")))


def _fetch_image(url):
    try:
        headers = (media_rules.shots_policy(url) or {}).get("headers") or None
        data, _ctype = media_ops._download_image(url, headers)
        return data
    except Exception:  # noqa: BLE001
        return None


def _write_atomic(path, data):
    tmp = path + ".part-%d" % os.getpid()
    with open(tmp, "wb") as handle:
        handle.write(data)
    os.replace(tmp, path)


def _list_shot_files(extra_dir):
    out = []
    try:
        names = sorted(os.listdir(extra_dir))
    except OSError:
        return out
    for name in names:
        if not name.lower().endswith((".jpg", ".jpeg", ".png", ".webp")):
            continue
        path = os.path.join(extra_dir, name)
        try:
            if os.path.isfile(path) and os.path.getsize(path) >= MIN_SHOT_BYTES:
                out.append(path)
        except OSError:
            continue
    return out


def _save_shots(ctx, cache, extra_dir, stem, urls, errors):
    existing = _list_shot_files(extra_dir)
    if existing:
        return existing, True
    total = len(urls)
    if not total:
        return [], True
    try:
        os.makedirs(extra_dir, exist_ok=True)
    except OSError as exc:
        errors.append("shots dir: %s" % exc)
        return [], False
    width = max(2, len(str(total)))
    saved = []
    for idx, url in enumerate(urls, start=1):
        data = _cached_shot_bytes(ctx, cache, url)
        if data is None or not _valid_shot(data):
            fresh = _fetch_image(url)
            data = fresh if _valid_shot(fresh) else None
        if data is None:
            errors.append("shot %d: invalid or unavailable" % idx)
            continue
        target = os.path.join(extra_dir, "%s-%0*d%s" % (stem, width, idx, _ext_of(data, url)))
        try:
            _write_atomic(target, data)
            saved.append(target)
        except OSError as exc:
            errors.append("shot %d: %s" % (idx, exc))
    if not saved:
        errors.append("shots: none saved")
        return [], False
    return saved, True


def _existing_cover_ok(path, min_width):
    try:
        if not os.path.isfile(path) or os.path.getsize(path) < MIN_POSTER_BYTES:
            return False
        with open(path, "rb") as handle:
            data = handle.read(MAX_SHOT_BYTES + 1)
        dims = _image_dimensions(data)
        if not dims:
            return False
        return dims[0] >= min_width
    except OSError:
        return False


def _ffmpeg_path(ctx):
    try:
        data = ctx.gql("query{configuration{general{ffmpegPath}}}")
        path = str(((data.get("configuration") or {}).get("general") or {}).get("ffmpegPath") or "").strip()
        return path or "ffmpeg"
    except Exception:  # noqa: BLE001
        return "ffmpeg"


def _crop_right(data, ffmpeg):
    """横版双封面从右边缘裁出竖版正封；本身竖版直接返回；其余返回 None。"""
    dims = _image_dimensions(data)
    if not dims:
        return None
    w, h = dims
    if h >= w:
        return data
    if w / float(h) <= POSTER_LANDSCAPE_RATIO:
        return None
    cw = int(round(h * PORTRAIT_RATIO_W / float(PORTRAIT_RATIO_H)))
    if cw <= 0 or cw >= w or not ffmpeg:
        return None
    tmpdir = tempfile.mkdtemp(prefix="ssd_link_media_")
    try:
        src = os.path.join(tmpdir, "src.img")
        dst = os.path.join(tmpdir, "dst.jpg")
        with open(src, "wb") as handle:
            handle.write(data)
        cmd = [
            ffmpeg,
            "-y",
            "-loglevel",
            "error",
            "-i",
            src,
            "-vf",
            "crop=%d:%d:%d:0" % (cw, h, w - cw),
            "-frames:v",
            "1",
            "-q:v",
            "2",
            dst,
        ]
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.run(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=30,
            creationflags=creationflags,
        )
        if proc.returncode != 0 or not os.path.isfile(dst):
            return None
        with open(dst, "rb") as handle:
            return handle.read()
    except Exception:  # noqa: BLE001
        return None
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)


def _poster_ok_bytes(data):
    if not data or len(data) < MIN_POSTER_BYTES or len(data) > MAX_SHOT_BYTES:
        return False
    dims = _image_dimensions(data)
    if not dims:
        return False
    w, h = dims
    return w >= MIN_POSTER_W and h >= w


def _fanart_ok_bytes(data):
    if not data or len(data) < MIN_POSTER_BYTES or len(data) > MAX_SHOT_BYTES:
        return False
    dims = _image_dimensions(data)
    if not dims:
        return False
    w, h = dims
    return w >= MIN_POSTER_W and w > h


def _ensure_covers(ctx, scene_dir, base, cover, ffmpeg, errors):
    poster_path = os.path.join(scene_dir, base + POSTER_NAME_SUFFIX)
    fanart_path = os.path.join(scene_dir, base + FANART_NAME_SUFFIX)
    poster_any = _existing_cover_ok(poster_path, MIN_POSTER_W)
    fanart_any = _existing_cover_ok(fanart_path, MIN_POSTER_W)
    poster_ok = _existing_cover_ok(poster_path, BIG_POSTER_W)
    fanart_ok = _existing_cover_ok(fanart_path, BIG_FANART_W)
    if poster_ok and fanart_ok:
        return "ok", poster_path, fanart_path

    portrait_urls = list(cover.get("portrait") or [])
    landscape_urls = list(cover.get("landscape") or [])
    candidates = list(cover.get("candidates") or [])
    poster_targets = [(u, True) for u in portrait_urls] + [
        (u, _looks_like_pl(u)) for u in candidates
    ]
    fanart_targets = [(u, True) for u in landscape_urls] + [
        (u, False) for u in candidates
    ]

    fetched = {}

    def fetch(url):
        if url not in fetched:
            fetched[url] = _fetch_image(url)
        return fetched[url]

    if not poster_ok:
        big = None
        ordinary = None
        ordinary_w = 0
        for url, allow_crop in poster_targets:
            raw = fetch(url)
            if not raw or len(raw) < MIN_POSTER_BYTES or len(raw) > MAX_SHOT_BYTES:
                continue
            dims = _image_dimensions(raw)
            if dims and dims[1] > dims[0]:
                if dims[0] >= MIN_POSTER_W:
                    if dims[0] >= BIG_POSTER_W and _poster_ok_bytes(raw):
                        big = raw
                        break
                    if _poster_ok_bytes(raw) and dims[0] > ordinary_w:
                        ordinary, ordinary_w = raw, dims[0]
                continue
            if not allow_crop:
                continue
            cropped = _crop_right(raw, ffmpeg)
            if cropped and _poster_ok_bytes(cropped):
                cdims = _image_dimensions(cropped) or (0, 0)
                if cdims[0] >= BIG_POSTER_W:
                    big = cropped
                    break
                if cdims[0] >= MIN_POSTER_W and cdims[0] > ordinary_w:
                    ordinary, ordinary_w = cropped, cdims[0]
        chosen = big or ordinary
        if chosen:
            try:
                _write_atomic(poster_path, chosen)
                poster_ok = True
            except OSError as exc:
                errors.append("poster: %s" % exc)
                return "failed", "", fanart_path if (fanart_ok or fanart_any) else ""

    if not fanart_ok:
        big_f = None
        ordinary_f = None
        ordinary_fw = 0
        for url, _allow in fanart_targets:
            raw = fetch(url)
            if not raw or len(raw) < MIN_POSTER_BYTES or len(raw) > MAX_SHOT_BYTES:
                continue
            dims = _image_dimensions(raw)
            if dims and dims[1] >= dims[0]:
                continue
            if not _fanart_ok_bytes(raw):
                continue
            w = dims[0] if dims else 0
            if w >= BIG_FANART_W:
                big_f = raw
                break
            if w > ordinary_fw:
                ordinary_f, ordinary_fw = raw, w
        chosen_f = big_f or ordinary_f
        if chosen_f:
            try:
                _write_atomic(fanart_path, chosen_f)
                fanart_ok = True
            except OSError as exc:
                errors.append("fanart: %s" % exc)
                return "failed", poster_path if (poster_ok or poster_any) else "", ""

    targets_any = bool(poster_targets or fanart_targets)
    final_poster = poster_path if (poster_ok or poster_any) else ""
    final_fanart = fanart_path if (fanart_ok or fanart_any) else ""
    if poster_ok or fanart_ok:
        return "ok", final_poster, final_fanart
    if not targets_any:
        return "none", final_poster, final_fanart
    errors.append("cover: unavailable")
    return "failed", final_poster, final_fanart


# ─── 扫描 / 图库 / 合集 ──────────────────────────────────────────────────


def _norm_path(path):
    return os.path.normpath(str(path or "")).replace("\\", "/").lower()


def _index_images(ctx, scene_dir, wanted):
    data = ctx.gql(
        """
query($f: ImageFilterType) {
  findImages(image_filter: $f, filter: {per_page: -1}) {
    images {
      id
      visual_files {
        ... on ImageFile { path }
        ... on VideoFile { path }
      }
    }
  }
}
""",
        {"f": {"path": {"value": scene_dir, "modifier": "INCLUDES"}}},
    )
    wanted_norm = {_norm_path(p) for p in wanted}
    found = {}
    for image in ((data.get("findImages") or {}).get("images") or []):
        iid = str(image.get("id") or "")
        if not iid:
            continue
        for vf in image.get("visual_files") or []:
            norm = _norm_path((vf or {}).get("path"))
            if norm in wanted_norm and norm not in found:
                found[norm] = iid
    return found


def _scan_and_wait(ctx, scene_dir, deadline):
    scan = ctx.gql(
        """
mutation($p: [String!], $t: Boolean) {
  metadataScan(input: {paths: $p, scanGenerateCovers: false, scanGeneratePreviews: false, scanGenerateSprites: false, scanGeneratePhashes: false, scanGenerateThumbnails: $t, scanGenerateImagePreviews: false, scanGenerateClipPreviews: false})
}
""",
        {"p": [scene_dir], "t": True},
    )
    job_id = scan.get("metadataScan")
    if job_id is None or str(job_id) == "":
        raise RuntimeError("metadataScan returned no job id")
    timeout = SCAN_TIMEOUT_S
    if deadline is not None:
        remaining = deadline - time.time()
        timeout = max(8.0, min(SCAN_TIMEOUT_S, remaining if remaining > 0 else 8.0))
    end = time.time() + timeout
    while time.time() < end:
        jobs = (ctx.gql("{jobQueue{id status}}") or {}).get("jobQueue") or []
        status = ""
        for job in jobs:
            if str((job or {}).get("id")) == str(job_id):
                status = str(job.get("status") or "")
                break
        if not status:
            return
        if status.lower() in ("failed", "cancelled", "aborted"):
            raise RuntimeError("metadata scan %s" % status)
        time.sleep(1.5)
    raise RuntimeError("metadata scan timeout")


def _find_gallery_by_title(ctx, title):
    data = ctx.gql(
        """
query($f: GalleryFilterType) {
  findGalleries(gallery_filter: $f, filter: {per_page: -1}) {
    galleries { id title cover { id } scenes { id } }
  }
}
""",
        {"f": {"title": {"value": title, "modifier": "EQUALS"}}},
    )
    rows = (data.get("findGalleries") or {}).get("galleries") or []
    return rows[0] if rows else None


def _find_gallery_by_code(ctx, code):
    if not code:
        return None
    data = ctx.gql(
        """
query($f: GalleryFilterType) {
  findGalleries(gallery_filter: $f, filter: {per_page: -1}) {
    galleries { id title cover { id } scenes { id } }
  }
}
""",
        {"f": {"code": {"value": code, "modifier": "EQUALS"}}},
    )
    rows = (data.get("findGalleries") or {}).get("galleries") or []
    return rows[0] if rows else None


def _ensure_gallery(ctx, scene, base, image_ids, poster_id):
    sid = str(scene.get("id") or "")
    candidates = _gallery_titles(scene, base)
    existing = None
    for title in candidates:
        found = _find_gallery_by_title(ctx, title)
        if found:
            existing = found
            break
    if not existing:
        existing = _find_gallery_by_code(ctx, str(scene.get("code") or "").strip())
    if existing:
        gid = str(existing.get("id") or "")
        if not gid:
            return "failed", "gallery: no id"
        remote = ctx.gql("query($id: ID!){findGallery(id: $id){id scenes{id} cover{id}}}", {"id": gid}) or {}
        gallery = remote.get("findGallery") or existing
        linked = [str(s.get("id")) for s in (gallery.get("scenes") or []) if (s or {}).get("id")]
        ctx.gql(
            "mutation($i: GalleryAddInput!){addGalleryImages(input:$i)}",
            {"i": {"gallery_id": gid, "image_ids": image_ids}},
        )
        if sid and sid not in linked:
            ctx.gql(
                "mutation($i: GalleryUpdateInput!){galleryUpdate(input:$i){id}}",
                {"i": {"id": gid, "scene_ids": linked + [sid]}},
            )
        if poster_id:
            current = str(((gallery.get("cover") or {}).get("id")) or "")
            if current != str(poster_id):
                ctx.gql(
                    "mutation($i: GallerySetCoverInput!){setGalleryCover(input:$i)}",
                    {"i": {"gallery_id": gid, "cover_image_id": poster_id}},
                )
        return "ok", ""

    title = candidates[0] if candidates else base
    create = {
        "title": title,
        "code": str(scene.get("code") or ""),
        "details": str(scene.get("details") or ""),
        "date": str(scene.get("date") or ""),
        "rating100": int(scene.get("rating100") or 0),
        "urls": [str(u) for u in (scene.get("urls") or []) if str(u or "").strip()],
        "scene_ids": [sid],
        "performer_ids": [str(p.get("id")) for p in (scene.get("performers") or []) if (p or {}).get("id")],
        "tag_ids": [str(t.get("id")) for t in (scene.get("tags") or []) if (t or {}).get("id")],
    }
    studio = scene.get("studio") or {}
    if studio.get("id"):
        create["studio_id"] = str(studio["id"])
    created = ctx.gql(
        "mutation($i: GalleryCreateInput!){galleryCreate(input:$i){id}}", {"i": create}
    )
    gid = str(((created.get("galleryCreate") or {}).get("id")) or "")
    if not gid:
        return "failed", "gallery: create failed"
    ctx.gql(
        "mutation($i: GalleryAddInput!){addGalleryImages(input:$i)}",
        {"i": {"gallery_id": gid, "image_ids": image_ids}},
    )
    if poster_id:
        ctx.gql(
            "mutation($i: GallerySetCoverInput!){setGalleryCover(input:$i)}",
            {"i": {"gallery_id": gid, "cover_image_id": poster_id}},
        )
    return "ok", ""


def _data_url(path):
    try:
        if not path or not os.path.isfile(path) or os.path.getsize(path) > 8 * 1024 * 1024:
            return ""
        with open(path, "rb") as handle:
            data = handle.read()
        mime = "image/png" if data[:8] == b"\x89PNG\r\n\x1a\n" else "image/jpeg"
        return "data:%s;base64,%s" % (mime, base64.b64encode(data).decode("ascii"))
    except OSError:
        return ""


def _ensure_group(ctx, scene, series, poster_path, fanart_path, cover):
    if scene.get("groups"):
        return "skipped", ""
    series_id = str((series or {}).get("id") or "").strip()
    name = str((series or {}).get("name") or "").strip()
    if not name:
        return "none", ""
    gid = ""
    try:
        data = ctx.gql(
            """
query($f: GroupFilterType) {
  findGroups(group_filter: $f, filter: {per_page: -1}) {
    groups { id name custom_fields }
  }
}
""",
            {"f": {"name": {"value": name, "modifier": "EQUALS"}}},
        )
        for group in ((data.get("findGroups") or {}).get("groups") or []):
            cf = (group or {}).get("custom_fields") or {}
            if not isinstance(cf, dict):
                cf = {}
            current = cf.get("ssd_series_id") or cf.get("r18_series_id")
            if not series_id or current in ("", None) or str(current) == series_id:
                gid = str(group.get("id") or "")
                if gid:
                    break
    except Exception as exc:  # noqa: BLE001
        return "failed", "group: %s" % exc

    if not gid:
        front = _data_url(poster_path)
        back = _data_url(fanart_path)
        if not front and cover.get("portrait"):
            front = str(cover["portrait"][0])
        if not front and cover.get("candidates"):
            front = str(cover["candidates"][0])
        if not back and cover.get("landscape"):
            back = str(cover["landscape"][0])
        if not back and cover.get("candidates"):
            back = str(cover["candidates"][0])
        base_payload = {"name": name}
        if series_id:
            base_payload["custom_fields"] = {"ssd_series_id": series_id}
        payload = dict(base_payload)
        if front:
            payload["front_image"] = front
        if back:
            payload["back_image"] = back
        try:
            created = ctx.gql("mutation($i: GroupCreateInput!){groupCreate(input:$i){id}}", {"i": payload})
            gid = str(((created.get("groupCreate") or {}).get("id")) or "")
        except Exception:
            gid = ""
            # data URL 被拒时退回只用 URL 重试
            fallback = dict(base_payload)
            url_front = str((cover.get("portrait") or [""])[0] or "")
            url_back = str((cover.get("landscape") or [""])[0] or "")
            if url_front:
                fallback["front_image"] = url_front
            if url_back:
                fallback["back_image"] = url_back
            if fallback != payload:
                try:
                    created = ctx.gql(
                        "mutation($i: GroupCreateInput!){groupCreate(input:$i){id}}", {"i": fallback}
                    )
                    gid = str(((created.get("groupCreate") or {}).get("id")) or "")
                except Exception as exc:  # noqa: BLE001
                    return "failed", "group: %s" % exc
        if not gid:
            return "failed", "group: create failed"
    sid = str(scene.get("id") or "")
    try:
        ctx.gql(
            "mutation($i: SceneUpdateInput!){sceneUpdate(input:$i){id}}",
            {"i": {"id": sid, "groups": [{"group_id": gid}]}},
        )
    except Exception as exc:  # noqa: BLE001
        return "failed", "group link: %s" % exc
    return "ok", ""


def _image_meta_sync_enabled(ctx):
    try:
        data = ctx.gql("{plugins{id enabled}}")
        for plugin in data.get("plugins") or []:
            if str((plugin or {}).get("id") or "") == "ImageMetaSync":
                return bool(plugin.get("enabled"))
    except Exception:  # noqa: BLE001
        return False
    return False


# ─── 单条任务 ────────────────────────────────────────────────────────────


def _outcome(status, **kw):
    out = {
        "status": status,
        "shots": {"done": 0, "total": 0},
        "cover": "",
        "gallery": "",
        "group": "",
        "error": "",
        "source": "",
    }
    out.update(kw)
    return out


def _process(ctx, item, deadline=None):
    sid = str((item or {}).get("sceneId") or "")
    if not sid:
        return _outcome("skipped", error="no sceneId")
    opts = _item_options(item)
    if not _options_enabled(opts):
        return _outcome("skipped", error="no media option", options=opts)
    data = ctx.gql(SCENE_QUERY, {"id": sid})
    scene = data.get("findScene")
    if not scene:
        return _outcome("skipped", error="scene not found", options=opts)
    files = [f for f in (scene.get("files") or []) if str((f or {}).get("path") or "").strip()]
    if not files:
        return _outcome("skipped", error="no file", options=opts)

    path = str(files[0].get("path") or "")
    scene_dir = os.path.dirname(path)
    base = os.path.splitext(os.path.basename(path))[0]
    if not scene_dir or not base or not os.path.isdir(scene_dir):
        return _outcome("skipped", error="scene dir not found", options=opts)
    stem = _strip_multipart(base) or base

    urls = [str(u).strip() for u in (scene.get("urls") or []) if str(u or "").strip()]
    host, remote_id = _source_for(scene, item)
    cache = _cache_lookup(ctx, host, remote_id) if opts["shots"] else None
    assets, source, cache, errors = _resolve_assets(scene, base, urls, cache, item, opts)
    shot_urls = assets["shots"] if opts["shots"] else []

    errors = list(errors)
    shots_result = {"done": 0, "total": 0}
    cover_status = ""
    gallery_status = ""
    group_status = ""
    shot_paths = []
    poster_path = ""
    fanart_path = ""
    shots_hard_fail = False
    skip_reasons = []

    # 1) 剧照 → <场景目录>/<剧照文件夹>/<stem>-<NN>.<ext>
    extra_dir = os.path.join(scene_dir, opts["shotDir"])
    if opts["shots"]:
        existing_shots = _list_shot_files(extra_dir)
        if existing_shots:
            # 目录已有合格剧照：整目录复用，不按上限补齐。
            shot_paths = existing_shots
            shots_result = {"done": len(existing_shots), "total": len(existing_shots)}
        else:
            shot_paths, ok_shots = _save_shots(ctx, cache, extra_dir, stem, shot_urls, errors)
            shots_result = {"done": len(shot_paths), "total": len(shot_urls)}
            shots_hard_fail = bool(shot_urls) and not ok_shots
            if not shot_urls:
                skip_reasons.append("no shot source")

    # 2) 海报 → <场景目录>/<base>-poster.jpg / -fanart.jpg
    poster_file = os.path.join(scene_dir, base + POSTER_NAME_SUFFIX)
    fanart_file = os.path.join(scene_dir, base + FANART_NAME_SUFFIX)
    if opts["cover"]:
        ffmpeg = _ffmpeg_path(ctx)
        cover_status, poster_path, fanart_path = _ensure_covers(
            ctx, scene_dir, base, assets["cover"], ffmpeg, errors
        )
        if cover_status == "none":
            skip_reasons.append("no cover source")
    else:
        # 海报关闭时不写封面，但图库/合集仍可复用目录里已有的合格封面文件。
        poster_path = poster_file if _existing_cover_ok(poster_file, MIN_POSTER_W) else ""
        fanart_path = fanart_file if _existing_cover_ok(fanart_file, MIN_POSTER_W) else ""

    # 3) 图库（独立扫描本次落盘与目录里已有的合格图片）
    if opts["gallery"]:
        if scene.get("galleries"):
            gallery_status = "skipped"
            skip_reasons.append("has gallery")
        else:
            gallery_shot_paths = list(shot_paths) if opts["shots"] else _list_shot_files(extra_dir)
            gallery_wanted = list(gallery_shot_paths)
            for extra in (poster_path, fanart_path):
                if extra and os.path.isfile(extra):
                    gallery_wanted.append(extra)
            gallery_wanted = list(dict.fromkeys(gallery_wanted))
            if not gallery_wanted:
                gallery_status = "skipped"
                skip_reasons.append("no gallery media")
            else:
                indexed = {}
                try:
                    indexed = _index_images(ctx, scene_dir, gallery_wanted)
                except Exception as exc:  # noqa: BLE001
                    errors.append("index: %s" % exc)
                    indexed = {}
                if any(_norm_path(p) not in indexed for p in gallery_wanted):
                    try:
                        _scan_and_wait(ctx, scene_dir, deadline)
                    except Exception as exc:  # noqa: BLE001
                        errors.append("scan: %s" % exc)
                    try:
                        indexed = _index_images(ctx, scene_dir, gallery_wanted)
                    except Exception as exc:  # noqa: BLE001
                        errors.append("index: %s" % exc)
                image_ids = []
                ordered_gallery_shots = sorted(
                    gallery_shot_paths, key=lambda p: os.path.basename(p).lower()
                )
                for p in ordered_gallery_shots:
                    iid = indexed.get(_norm_path(p))
                    if iid and iid not in image_ids:
                        image_ids.append(iid)
                for p in (poster_path, fanart_path):
                    iid = indexed.get(_norm_path(p)) if p else ""
                    if iid and iid not in image_ids:
                        image_ids.append(iid)
                poster_id = indexed.get(_norm_path(poster_path), "") if poster_path else ""
                # 封面未落成主海报（或索引没拿到）时，用剧照第一张兜底 gallery 封面
                if not poster_id:
                    for p in ordered_gallery_shots:
                        iid = indexed.get(_norm_path(p))
                        if iid:
                            poster_id = iid
                            break
                if not image_ids:
                    gallery_status = "failed"
                    errors.append("gallery: images not indexed")
                elif not (scene.get("performers") or []) and _image_meta_sync_enabled(ctx):
                    # 与 JavShotsAuto 一致：ImageMetaSync 开启且场景无演员时延后（不重试）
                    gallery_status = "skipped"
                    skip_reasons.append("gallery: no performer")
                else:
                    try:
                        gallery_status, err = _ensure_gallery(ctx, scene, base, image_ids, poster_id)
                        if err:
                            errors.append(err)
                    except Exception as exc:  # noqa: BLE001
                        gallery_status = "failed"
                        errors.append("gallery: %s" % exc)

    # 4) 合集（series → Stash Group）
    if opts["group"]:
        try:
            group_status, err = _ensure_group(
                ctx, scene, assets["series"], poster_path, fanart_path, assets["cover"]
            )
            if err:
                errors.append(err)
            if group_status == "skipped":
                skip_reasons.append("has group")
            elif group_status == "none":
                skip_reasons.append("no series")
        except Exception as exc:  # noqa: BLE001
            group_status = "failed"
            errors.append("group: %s" % exc)

    hard_fail = bool(
        shots_hard_fail
        or cover_status == "failed"
        or gallery_status == "failed"
        or group_status == "failed"
    )
    error_text = "; ".join([str(e) for e in errors if str(e or "").strip()])[:300]
    produced = bool(
        (shot_paths if opts["shots"] else [])
        or ((poster_path or fanart_path) if opts["cover"] else "")
        or gallery_status == "ok"
        or group_status == "ok"
    )

    if hard_fail:
        status = "failed"
    elif not produced:
        status = "skipped"
        if not error_text:
            error_text = "; ".join(dict.fromkeys(skip_reasons))[:300] or "no media source"
    else:
        status = "done"

    return _outcome(
        status,
        shots=shots_result,
        cover=cover_status,
        gallery=gallery_status,
        group=group_status,
        error=error_text,
        source=source,
        options=opts,
    )
