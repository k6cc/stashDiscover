# -*- coding: utf-8 -*-
"""stashDiscover 后端入口。

后端取数与浏览器出口统一走查询网关：真实 UA、按源跨进程限流（StashDB 60/分、
TPDB 1.1 秒一条、其他源读 Stash 偏好并保留 300ms 地板）、429 与 5xx/网络重试，
并对纯读查询做跨进程单飞与短 TTL 复用。
仍是单文件：dist 只拷这一个 py，不做构建期拼接。
"""
import base64
import contextvars
import datetime
import functools
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

# 构建时由 build.mjs 用 src/plugin/stashDiscover.yml 的 version 替换
PLUGIN_VERSION = "__PLUGIN_VERSION__"

PLUGIN_ID = "stashDiscover"

# Stash 用 UTF-8 把 fragment 写进 stdin；Windows 下 sys.stdin 默认按本地代码页
# （中文系统 cp936）解码，日文/中文标题会变成乱码或直接 UnicodeDecodeError。
# stdout 同理：结果里有中文，必须显式 UTF-8，否则 json.dumps 输出会被替换成 '?'。
for _stream in (sys.stdin, sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        try:
            _stream.reconfigure(encoding="utf-8", errors="replace")
        except (OSError, ValueError):
            pass


def read_version():
    """当前构建的插件版本。"""
    return PLUGIN_VERSION


# 分发器在文件末尾（依赖镜像/取数各节），这里只留版本入口。


class SourceError(Exception):
    """带分类的取数错误。kind 取值与前端 AppError 一致。"""

    def __init__(self, kind, message, status=None, retry_after_ms=None, body=None):
        super().__init__(message)
        self.kind = kind
        self.status = status
        self.retry_after_ms = retry_after_ms
        self.body = body


def parse_retry_after(value, now_ms=None):
    """`Retry-After` 支持秒数与 HTTP-date；解析不出返回 None。"""
    if not value:
        return None
    text = str(value).strip()
    if text.isdigit():
        return int(text) * 1000
    try:
        parsed = time.mktime(time.strptime(text, "%a, %d %b %Y %H:%M:%S GMT")) * 1000
    except ValueError:
        return None
    now = int(time.time() * 1000) if now_ms is None else now_ms
    return max(0, int(parsed) - now)


# ─── HTTP ────────────────────────────────────────────────────────────────────
def _http_json(url, method, headers, body, timeout_ms):
    """一次 HTTP JSON 请求；错误统一抛 SourceError。测试里替换本函数即可。"""
    data = body.encode("utf-8") if body is not None else None
    request = urllib.request.Request(url, data=data, method=method)
    for key, value in (headers or {}).items():
        request.add_header(key, value)
    try:
        with urllib.request.urlopen(request, timeout=max(1, timeout_ms) / 1000.0) as response:
            raw = response.read().decode("utf-8", "replace")
            if not raw.strip():
                return None
            try:
                return json.loads(raw)
            except ValueError as error:
                raise SourceError("parse", "non-JSON response") from error
    except urllib.error.HTTPError as error:
        detail = ""
        try:
            detail = error.read().decode("utf-8", "replace")[:400]
        except Exception:  # noqa: BLE001 - 读正文失败不该盖掉真正的状态码
            detail = ""
        retry_after = parse_retry_after(error.headers.get("Retry-After") if error.headers else None)
        if error.code == 429:
            raise SourceError("rate-limit", "HTTP 429", status=429,
                              retry_after_ms=retry_after) from error
        if error.code in (401, 403):
            kind = "auth"
        elif 400 <= error.code < 500:
            kind = "blocked"
        else:
            kind = "source"
        raise SourceError(kind, "HTTP %d" % error.code, status=error.code,
                          body=detail or None) from error
    except urllib.error.URLError as error:
        raise SourceError("unreachable", str(error.reason)) from error
    except ValueError as error:
        raise SourceError("unreachable", "invalid request URL") from error


# ─── stash-box GraphQL ──────────────────────────────────────────────────────
BOX_SCENE_FIELDS = (
    "id title code details release_date production_date duration director "
    "urls { url site { name } } "
    "studio { id name } "
    "performers { as performer { id name gender } } "
    "tags { id name } "
    "images { url }"
)


def _unwrap(body):
    """剥掉 GraphQL 的两层包装：`errors` 抛 `source`，`data` 为空也抛。"""
    if isinstance(body, dict) and body.get("errors"):
        message = "; ".join(str(e.get("message", "unknown")) for e in body["errors"])
        raise SourceError("source", "graphql: " + message)
    data = (body or {}).get("data") if isinstance(body, dict) else None
    if data is None:
        raise SourceError("source", "graphql: empty data")
    return data


# ─── 运行环境：插件目录 / 数据中心 / 今天 ────────────────────────────────────
_PLUGIN_DIR = os.path.dirname(os.path.abspath(globals().get("__file__") or "."))
_DATA_ROOT = None
_TODAY_OVERRIDE = None


def set_data_root(path):
    """数据中心根目录：运行期由 server_connection.Dir 传进来，测试里指临时目录。"""
    global _DATA_ROOT
    _DATA_ROOT = path


def set_today(iso_date):
    """测试用：固定"今天"，块键与窗口裁剪才有确定结果。"""
    global _TODAY_OVERRIDE
    _TODAY_OVERRIDE = iso_date


def today():
    if _TODAY_OVERRIDE:
        return datetime.date.fromisoformat(_TODAY_OVERRIDE)
    return datetime.date.today()


def config_dir():
    """Stash 配置目录：往上找到带 config.yml 的那层。"""
    p = _PLUGIN_DIR
    for _ in range(6):
        p = os.path.dirname(p)
        if os.path.isfile(os.path.join(p, "config.yml")):
            return p
    return None


def plugin_data_dir(root=None):
    if root:
        return os.path.join(str(root), "plugin-data", PLUGIN_ID)
    if _DATA_ROOT:
        return os.path.join(str(_DATA_ROOT), "plugin-data", PLUGIN_ID)
    base = config_dir() or os.path.dirname(_PLUGIN_DIR)
    return os.path.join(base, "plugin-data", PLUGIN_ID)


# ─── 镜像：目录、块键、指纹、落盘（与旧实现逐字一致）─────────────────────────
# 落盘结构：plugin-data/stashDiscover/sync/<host>/chunk-<ISO周>.json + catalog.json
# 分块键 = 绝对边界（ISO 周），未来日期单独一块 —— 相对桶/自然月会让老块每周变形。
SYNC_SUBDIR = "sync"
SYNC_FMT = 1
SYNC_SPILL_DAYS = 7
SYNC_WINDOW_DEFAULT = 30
SYNC_PREVIEW_KEY = "preview"
SYNC_IMAGES_PER_SCENE = 3
SYNC_CHUNK_MAX_BYTES = 2 * 1024 * 1024
SYNC_SPLIT_BUCKETS = 4
SYNC_SCOPES = ("perf", "studios")
# 截断判定：本轮条数掉到上一轮的一半以下（且上一轮本来就有 20 条以上）时，
# full 模式不再把「没出现的块」当「源站已删」。
SYNC_TRUNC_RATIO = 0.5
SYNC_TRUNC_MIN_ROWS = 20
SYNC_RECONCILE_SEC = 7 * 24 * 3600


# 同一份文件的读改写要串行：meta_put / meta_patch / meta_merge 都是
# 「读 rev → 校验 → 写」，两个请求同时通过校验会互相覆盖；ingest 的 catalog
# 更新同理。线程锁管进程内并发，文件锁管跨进程（Stash 每个操作都可能起一个新
# 进程，进程内锁跨不过去）。
_META_LOCK = threading.RLock()
_SYNC_LOCK = threading.RLock()

LOCK_TIMEOUT_S = 10.0
LOCK_POLL_S = 0.05


try:  # POSIX
    import fcntl
except ImportError:  # pragma: no cover - 平台分支
    fcntl = None
try:  # Windows
    import msvcrt
except ImportError:  # pragma: no cover - 平台分支
    msvcrt = None


class _CrossProcessLock:
    """跨进程互斥：锁文件上开一个字节的排他锁（POSIX flock / Windows locking）。

    拿不到锁就轮询，超过 LOCK_TIMEOUT_S 抛 ValueError（调用方按普通错误回报）。
    两个平台模块都没有时退化成空上下文：宁可少一层保护，也不能挡住写盘。
    """

    def __init__(self, path, timeout=None):
        self.path = path
        self.timeout = LOCK_TIMEOUT_S if timeout is None else timeout
        self.fh = None

    def __enter__(self):
        if fcntl is None and msvcrt is None:  # pragma: no cover - 平台分支
            return self
        fh = open(self.path, "a+b")
        try:
            if os.fstat(fh.fileno()).st_size == 0:
                fh.write(b"\0")
                fh.flush()
            deadline = time.time() + self.timeout
            while True:
                fh.seek(0)
                try:
                    if msvcrt is not None:
                        msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                    else:
                        fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                    self.fh = fh
                    return self
                except OSError as exc:
                    if time.time() >= deadline:
                        raise ValueError(
                            "另一个插件进程正在写这份数据，请稍后重试") from exc
                    time.sleep(LOCK_POLL_S)
        except BaseException:
            if self.fh is None:
                fh.close()
            raise

    def __exit__(self, *_exc):
        fh = self.fh
        self.fh = None
        if fh is None:  # pragma: no cover - 平台分支
            return False
        try:
            fh.seek(0)
            if msvcrt is not None:
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
        except OSError:
            pass
        finally:
            fh.close()
        return False


def _cross_lock(name, root=None, timeout=None):
    """锁文件统一放在 plugin-data 根下；取不到目录时也不阻断（内存锁仍在）。"""
    try:
        d = plugin_data_dir(root)
        os.makedirs(d, exist_ok=True)
        path = os.path.join(d, ".%s.lock" % name)
    except OSError:  # pragma: no cover - 目录不可写
        return _CrossProcessLock(os.devnull, timeout)
    return _CrossProcessLock(path, timeout)


def _serialized(lock, cross=""):
    def wrap(fn):
        @functools.wraps(fn)
        def inner(*args, **kwargs):
            root = kwargs.get("root")
            if root is None and len(args) > 1 and isinstance(args[1], (str, bytes)):
                root = args[1]
            with lock:
                if not cross:
                    return fn(*args, **kwargs)
                with _cross_lock(cross, root):
                    return fn(*args, **kwargs)

        return inner

    return wrap


def _safe_host(host):
    return re.sub(r"[^a-z0-9.\-]", "_", str(host or "unknown").lower()) or "unknown"


def sync_dir(host, root=None):
    d = os.path.join(plugin_data_dir(root), SYNC_SUBDIR, _safe_host(host))
    os.makedirs(d, exist_ok=True)
    return d


def _scope_dir(host, scope="perf", root=None):
    d = sync_dir(host, root)
    if scope == "studios":
        d = os.path.join(d, "studios")
        os.makedirs(d, exist_ok=True)
    return d


def _fnv32(text):
    """FNV-1a 32 位：前端用同一算法算收藏指纹，短到能塞进 catalog。"""
    h = 2166136261
    for ch in str(text or ""):
        h = (h ^ ord(ch)) & 0xFFFFFFFF
        h = (h * 16777619) & 0xFFFFFFFF
    return "%08x" % h


def _fav_sig(ids):
    return _fnv32("|".join(sorted(str(i).strip().lower() for i in ids if str(i or "").strip())))


def _write_atomic(path, text):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8", newline="\n") as f:
        f.write(text)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def _iso_week_key(date_str):
    try:
        d = datetime.date.fromisoformat(str(date_str)[:10])
    except (TypeError, ValueError):
        return None
    y, w, _ = d.isocalendar()
    return "%04d-W%02d" % (y, w)


def _chunk_key(date_str):
    day = str(date_str or "")[:10]
    if day and day > today().isoformat():
        return SYNC_PREVIEW_KEY
    return _iso_week_key(day) or "0000-W00"


def _slim_scene(sc, perf_index, tag_dict, tag_idx):
    """瘦身场景：演员存 id + 索引、标签存下标，块之间靠拼装重映射。"""
    perf = []
    for p in sc.get("performers") or []:
        pf = (p or {}).get("performer") or {}
        pid = str(pf.get("id") or "")
        if not pid:
            continue
        if pid not in perf_index:
            rec = {"n": pf.get("name") or ""}
            if pf.get("gender"):
                rec["g"] = pf["gender"]
            perf_index[pid] = rec
        perf.append(pid)
    tags = []
    for t in sc.get("tags") or []:
        nm = (t or {}).get("name")
        if not nm:
            continue
        idx = tag_idx.get(nm)
        if idx is None:
            idx = len(tag_dict)
            tag_dict.append(nm)
            tag_idx[nm] = idx
        tags.append(idx)
    imgs = [{"url": im.get("url")}
            for im in (sc.get("images") or [])[:SYNC_IMAGES_PER_SCENE] if (im or {}).get("url")]
    urls = []
    for u in sc.get("urls") or []:
        item = {"url": (u or {}).get("url")}
        site = ((u or {}).get("site") or {}).get("name")
        if site:
            item["sn"] = site
        urls.append(item)
    studio = sc.get("studio")
    if isinstance(studio, dict):
        studio = {"id": studio.get("id"), "name": studio.get("name")}
    return {
        "id": sc.get("id"),
        "title": sc.get("title"),
        "code": sc.get("code"),
        "release_date": sc.get("release_date"),
        "production_date": sc.get("production_date"),
        "duration": sc.get("duration"),
        "director": sc.get("director"),
        "details": sc.get("details"),
        "studio": studio,
        "performers": perf,
        "tags": tags,
        "images": imgs,
        "urls": urls,
    }


def _canonical(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _chunk_hash(scenes, perf_index, tag_dict):
    body = {"scenes": scenes, "perfIndex": perf_index, "tagDict": tag_dict}
    return hashlib.sha256(_canonical(body).encode("utf-8")).hexdigest()[:16]


def _sort_scenes(scenes):
    # 只按发布日期倒序；同日期保留源站原始顺序（原版不按 id 重排）
    return sorted(scenes, key=lambda s: str(s.get("release_date") or ""), reverse=True)


def _build_chunk(key, raw_scenes):
    perf_index, tag_dict, tag_idx = {}, [], {}
    slim = [_slim_scene(sc, perf_index, tag_dict, tag_idx) for sc in raw_scenes]
    slim = _sort_scenes(slim)
    dates = [s["release_date"] for s in slim if s.get("release_date")]
    payload = {
        "key": key,
        "fm": SYNC_FMT,
        "rows": len(slim),
        "hash": _chunk_hash(slim, perf_index, tag_dict),
        "minDate": min(dates) if dates else "",
        "maxDate": max(dates) if dates else "",
        "perfIndex": perf_index,
        "tagDict": tag_dict,
        "scenes": slim,
    }
    return payload, _canonical(payload)


def _chunk_meta(payload, text):
    return {
        "key": payload["key"],
        "hash": payload["hash"],
        "rows": payload["rows"],
        "bytes": len(text.encode("utf-8")),
        "minDate": payload["minDate"],
        "maxDate": payload["maxDate"],
    }


def _chunk_path(d, key):
    return os.path.join(d, "chunk-%s.json" % key)


def _catalog_path(d):
    return os.path.join(d, "catalog.json")


def _load_catalog(d):
    try:
        with open(_catalog_path(d), "r", encoding="utf-8") as f:
            cat = json.load(f)
        if isinstance(cat, dict) and cat.get("fm") == SYNC_FMT:
            return cat
    except (OSError, ValueError):
        pass
    return {"fm": SYNC_FMT, "rev": 0, "chunks": []}


def _read_chunk(d, key):
    try:
        with open(_chunk_path(d, key), "r", encoding="utf-8") as f:
            ch = json.load(f)
        return ch if isinstance(ch, dict) else None
    except (OSError, ValueError):
        return None


def _base_of(key):
    k = str(key or "")
    i = k.find("#")
    return k[:i] if i >= 0 else k


def _bucket_of(sid):
    h = hashlib.sha1(str(sid or "").encode("utf-8")).hexdigest()
    return int(h[:2], 16) % SYNC_SPLIT_BUCKETS


def _day_key(base, day):
    d = str(day or "")[:10]
    mmdd = (d[5:7] + d[8:10]) if len(d) == 10 else "0000"
    return "%s#%s" % (base, mmdd)


def _expand_slim(chunk, sc):
    """把已落盘的瘦场景还原成 _build_chunk 吃得下的形状。"""
    perf_index = chunk.get("perfIndex") or {}
    tag_dict = chunk.get("tagDict") or []
    perf = []
    for pid in sc.get("performers") or []:
        rec = perf_index.get(str(pid)) or {}
        perf.append({"performer": {"id": pid, "name": rec.get("n") or "", "gender": rec.get("g")}})
    tags = []
    for idx in sc.get("tags") or []:
        if isinstance(idx, int) and 0 <= idx < len(tag_dict):
            tags.append({"name": tag_dict[idx]})
    urls = []
    for u in sc.get("urls") or []:
        item = {"url": (u or {}).get("url")}
        if (u or {}).get("sn"):
            item["site"] = {"name": u["sn"]}
        urls.append(item)
    out = dict(sc)
    out["performers"] = perf
    out["tags"] = tags
    out["images"] = [{"url": (im or {}).get("url")} for im in sc.get("images") or []]
    out["urls"] = urls
    return out


def _parts_for(base, raw_scenes):
    """按 2MB 上限把一组场景切成 1..N 个块；键只由日期与 id 决定，重跑结果一致。"""
    whole, text = _build_chunk(base, raw_scenes)
    if len(text.encode("utf-8")) <= SYNC_CHUNK_MAX_BYTES:
        return [whole]
    by_day = {}
    for sc in raw_scenes:
        by_day.setdefault(str((sc or {}).get("release_date") or "")[:10], []).append(sc)
    parts = []
    for day in sorted(by_day):
        group = by_day[day]
        dkey = _day_key(base, day)
        dwhole, dtext = _build_chunk(dkey, group)
        if len(dtext.encode("utf-8")) <= SYNC_CHUNK_MAX_BYTES:
            parts.append(dwhole)
            continue
        buckets = {}
        for sc in group:
            buckets.setdefault(_bucket_of((sc or {}).get("id")), []).append(sc)
        for b in sorted(buckets):
            parts.append(_build_chunk("%s-%d" % (dkey, b), buckets[b])[0])
    return parts


@_serialized(_SYNC_LOCK, "sync")
def ingest(host, scenes, mode="full", window=None, spill=None, sweep=False,
           scope="perf", extra=None, root=None, partial=False):
    """把一批原始场景写进某个源（某个口径）的块目录。sync_put 与 sync_fetch 共用。"""
    spill = SYNC_SPILL_DAYS if spill is None else max(0, min(int(spill), 365))

    d = _scope_dir(host, scope, root)
    cat = _load_catalog(d)
    now = int(time.time())
    if partial:
        # 关注轮询这类「只查部分演员」的回填：沿用现有窗口，不裁剪、不删块、不改完整刷新时间
        window = max(1, min(int(cat.get("windowDays") or SYNC_WINDOW_DEFAULT), 3650))
        if cat.get("spillDays") is not None:
            spill = max(0, min(int(cat.get("spillDays")), 365))
    else:
        window = max(1, min(int(window or SYNC_WINDOW_DEFAULT), 3650))
        # 窗口标记只跟着「这轮真的覆盖了整个窗口」的轮次走
        if mode != "full" and int(cat.get("windowDays") or 0):
            window = min(int(cat["windowDays"]), window)
    old_meta = {m.get("key"): m for m in (cat.get("chunks") or []) if m.get("key")}

    # 源站可能把一批查询结果截断（TPDB 深度翻页上限、反代 body 上限）：条数突然
    # 掉到上一轮的一半以下时，不敢再把「没出现的块」当成「源站已删」。
    prev_rows = sum(int(m.get("rows") or 0) for m in old_meta.values())
    rows_now = len(scenes)
    truncated = (
        not partial
        and mode != "incr"
        and prev_rows >= SYNC_TRUNC_MIN_ROWS
        and rows_now < prev_rows * SYNC_TRUNC_RATIO
    )

    groups = {}
    for sc in scenes:
        groups.setdefault(_chunk_key((sc or {}).get("release_date")), []).append(sc)

    written, new_meta, skipped, oversized = [], {}, [], []
    dropped = []
    kept_stale = []
    family_old = {}
    for k, m in old_meta.items():
        family_old.setdefault(_base_of(k), {})[k] = m

    for base, group in groups.items():
        fam = family_old.get(base) or {}
        # 预告整块重取：未来日期会被改期/删条目，合并会留下幽灵
        rebuild = bool(fam) and (mode == "incr" or partial) \
            and not (sweep and base == SYNC_PREVIEW_KEY)
        raw = list(group)
        if rebuild:
            by_id = {}
            for k in sorted(fam):
                ch = _read_chunk(d, k) or {}
                for sc in ch.get("scenes") or []:
                    by_id[str(sc.get("id"))] = _expand_slim(ch, sc)
            for sc in raw:
                by_id[str(sc.get("id"))] = sc
            raw = list(by_id.values())

        keep_keys = set()
        for payload in _parts_for(base, raw):
            key = payload["key"]
            keep_keys.add(key)
            text = _canonical(payload)
            prev = fam.get(key)
            old_hash = ""
            if prev and os.path.isfile(_chunk_path(d, key)):
                old_hash = prev.get("hash") or ""
            if payload["hash"] == old_hash:
                skipped.append(key)
                new_meta[key] = prev
                continue
            if len(text.encode("utf-8")) > SYNC_CHUNK_MAX_BYTES:
                oversized.append(key)
            _write_atomic(_chunk_path(d, key), text)
            written.append(key)
            new_meta[key] = _chunk_meta(payload, text)

        # 这一族里没再出现的分片整块下线（截断时同样先留着）
        for k in sorted(fam):
            if k in keep_keys or k in dropped:
                continue
            if truncated:
                kept_stale.append(k)
                continue
            dropped.append(k)
            try:
                os.remove(_chunk_path(d, k))
            except OSError:
                pass

    # full 的语义是「这一次就是该窗口的全貌」：没出现的块属于源站已删。
    # 例外：本轮像是被截断时，保留旧块（宁可多留一轮，也不误删整片镜像）。
    kept_stale = []
    if not partial and mode != "incr":
        for key in list(old_meta):
            if _base_of(key) in groups or key in dropped:
                continue
            if truncated:
                kept_stale.append(key)
                continue
            dropped.append(key)
            try:
                os.remove(_chunk_path(d, key))
            except OSError:
                pass
    elif not partial and sweep and SYNC_PREVIEW_KEY not in groups:
        for k in [x for x in old_meta if _base_of(x) == SYNC_PREVIEW_KEY and x not in dropped]:
            dropped.append(k)
            try:
                os.remove(_chunk_path(d, k))
            except OSError:
                pass

    # 窗口外（窗口 + 余量）的块整块丢掉，文件一起删；局部回填不裁剪共享镜像
    cutoff = (today() - datetime.timedelta(days=window + spill)).isoformat()
    metas = dict(old_meta)
    metas.update(new_meta)
    kept, pruned = [], []
    for key, m in metas.items():
        if key in dropped:
            continue
        if not partial and key != SYNC_PREVIEW_KEY \
                and (m.get("maxDate") or "") and m["maxDate"] < cutoff:
            pruned.append(key)
            try:
                os.remove(_chunk_path(d, key))
            except OSError:
                pass
            continue
        kept.append(m)
    kept.sort(key=lambda m: (m.get("key") == SYNC_PREVIEW_KEY, str(m.get("key") or "")))

    full_at = int(cat.get("fullAt") or 0)
    if not partial and mode == "full":
        full_at = now
    gen_at = int(cat.get("generatedAt") or 0) if partial else now
    preserved = {
        k: v
        for k, v in cat.items()
        if k not in ("fm", "host", "scope", "windowDays", "spillDays", "generatedAt", "rev",
                     "chunks", "fullAt", "partialAt", "truncated")
    }
    cat = {
        "fm": SYNC_FMT,
        "host": host,
        "scope": scope,
        "windowDays": window,
        "spillDays": spill,
        "generatedAt": gen_at,
        "rev": int(cat.get("rev") or 0) + 1,
        "chunks": kept,
    }
    cat.update(preserved)
    if full_at > 0:
        cat["fullAt"] = full_at
    if partial:
        cat["partialAt"] = now
    if truncated:
        cat["truncated"] = True
    for k, v in (extra or {}).items():
        cat[k] = v
    _write_atomic(_catalog_path(d), _canonical(cat))
    return {
        "host": host,
        "scope": scope,
        "syncMode": mode,
        "partial": bool(partial),
        "rev": cat["rev"],
        "windowDays": window,
        "spillDays": spill,
        "fullAt": int(cat.get("fullAt") or 0),
        "written": written,
        "skipped": skipped,
        "dropped": dropped,
        "pruned": pruned,
        "oversized": oversized,
        "truncationSuspected": truncated,
        "keptStale": kept_stale,
        "chunks": kept,
    }


def _scene_performer_ids(slim):
    out = set()
    for entry in slim.get("performers") or []:
        if isinstance(entry, dict):
            pid = (entry.get("performer") or {}).get("id") or entry.get("id")
        else:
            pid = entry
        pid = str(pid or "").strip().lower()
        if pid:
            out.add(pid)
    return out


def _scene_studio_id(slim):
    studio = slim.get("studio")
    sid = studio.get("id") if isinstance(studio, dict) else studio
    return str(sid or "").strip().lower()


@_serialized(_SYNC_LOCK, "sync")
def _drop_removed_actor_scenes(host, removed_ids, keep_ids, scope="perf", root=None):
    """Remove scenes supported only by removed performers/studios, rebuilding
    only the weekly chunk families whose contents actually changed."""
    removed = {str(x).strip().lower() for x in (removed_ids or []) if str(x).strip()}
    keep = {str(x).strip().lower() for x in (keep_ids or []) if str(x).strip()}
    if not removed:
        return {"removed": 0, "bases": [], "rev": 0}
    d = _scope_dir(host, scope, root)
    cat = _load_catalog(d)
    old_meta = {m.get("key"): m for m in (cat.get("chunks") or []) if m.get("key")}
    if not old_meta:
        return {"removed": 0, "bases": [], "rev": int(cat.get("rev") or 0)}
    families = {}
    family_old = {}
    for key, meta in old_meta.items():
        if key == SYNC_PREVIEW_KEY:
            continue
        base = _base_of(key)
        family_old.setdefault(base, {})[key] = meta
        ch = _read_chunk(d, key) or {}
        bucket = families.setdefault(base, {})
        for sc in ch.get("scenes") or []:
            sid = str((sc or {}).get("id") or "").strip()
            if sid:
                bucket[sid] = _expand_slim(ch, sc)
    affected = {}
    removed_count = 0
    for base, by_id in families.items():
        kept = {}
        changed = False
        for sid, sc in by_id.items():
            if scope == "studios":
                studio_id = _scene_studio_id(sc)
                drop = bool(studio_id) and studio_id in removed and studio_id not in keep
            else:
                perfs = _scene_performer_ids(sc)
                drop = bool(perfs & removed and not (perfs & keep))
            if drop:
                removed_count += 1
                changed = True
                continue
            kept[sid] = sc
        if changed:
            affected[base] = list(kept.values())
    if removed_count == 0:
        return {"removed": 0, "bases": [], "rev": int(cat.get("rev") or 0)}
    metas = dict(old_meta)
    written, skipped = [], []
    for base, raw in affected.items():
        fam = family_old.get(base) or {}
        keep_keys = set()
        if raw:
            for payload in _parts_for(base, raw):
                key = payload["key"]
                keep_keys.add(key)
                text = _canonical(payload)
                prev = fam.get(key)
                old_hash = ""
                if prev and os.path.isfile(_chunk_path(d, key)):
                    old_hash = prev.get("hash") or ""
                if payload["hash"] == old_hash:
                    skipped.append(key)
                    metas[key] = prev
                    continue
                _write_atomic(_chunk_path(d, key), text)
                written.append(key)
                metas[key] = _chunk_meta(payload, text)
        for key in fam:
            if key not in keep_keys:
                metas.pop(key, None)
                try:
                    os.remove(_chunk_path(d, key))
                except OSError:
                    pass
    chunks = sorted(
        metas.values(),
        key=lambda m: (m.get("key") == SYNC_PREVIEW_KEY, str(m.get("key") or "")),
    )
    cat["chunks"] = chunks
    cat["rev"] = int(cat.get("rev") or 0) + 1
    cat["generatedAt"] = int(time.time())
    _write_atomic(_catalog_path(d), _canonical(cat))
    return {
        "removed": removed_count,
        "bases": sorted(affected),
        "rev": cat["rev"],
        "written": written,
        "skipped": skipped,
    }


def _watermark(d):
    """各块 maxDate 的最大值（预告块不参与，否则水位会被未来日期顶到明天）。"""
    cat = _load_catalog(d)
    days = [m.get("maxDate") for m in (cat.get("chunks") or [])
            if m.get("key") != SYNC_PREVIEW_KEY and m.get("maxDate")]
    return max(days) if days else ""


def _known_scene_ids(d):
    """共享镜像里已经存在的场景 id 集合，供增量翻页命中已知页时早停。"""
    cat = _load_catalog(d)
    known = set()
    for meta in cat.get("chunks") or []:
        key = (meta or {}).get("key")
        if not key:
            continue
        ch = _read_chunk(d, key) or {}
        for sc in ch.get("scenes") or []:
            sid = str((sc or {}).get("id") or "").strip()
            if sid:
                known.add(sid)
    return known


def _reconcile_due(d, now_sec=None):
    """共享镜像满 7 天（或首次升级后还没有 fullAt）时，下一轮增量升级为全窗口对账。"""
    cat = _load_catalog(d)
    if not (cat.get("chunks") or []):
        return False
    full_at = int(cat.get("fullAt") or 0)
    if full_at <= 0:
        return True
    now = int(time.time()) if now_sec is None else int(now_sec)
    return now - full_at >= SYNC_RECONCILE_SEC


# ─── 共享 meta（关注 / 忽略 / 性别偏好 / 已读 / 页面偏好）────────────────────
META_NAMES = ("follow", "ignore", "gender", "read", "prefs")
META_MAX_BYTES = 8 * 1024 * 1024


def meta_path(name, root=None):
    d = plugin_data_dir(root)
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, "meta-%s.json" % name)


def meta_empty():
    return {"rev": 0, "updatedAt": 0, "data": None}


# meta_save 固定按 rev / updatedAt / data 顺序写，rev 永远是文件第一个键。
# 只问「现在是第几版」时读前 96 字节即可：满额忽略表整份 json.load 很慢，读文件头不到 1ms。
_REV_HEAD = re.compile(r'\s*\{\s*"rev"\s*:\s*(\d+)')


def meta_peek_rev(name, root=None):
    """只读文件头取 rev，并确认文件尾是 `}`；取不到返回 None 由调用方回退 meta_load。

    尾部校验防「头部 rev 完整、后面被截断」的坏文件：那种情况必须走 meta_load
    才能照旧留 .bad 现场并从空重建，不能拿可疑 rev 继续用。
    """
    p = meta_path(name, root)
    try:
        size = os.path.getsize(p)
        with open(p, "rb") as f:
            head = f.read(96)
            if size > 96:
                f.seek(size - 64)
                tail = f.read()
            else:
                tail = head
    except OSError:
        return None
    m = _REV_HEAD.match(head.decode("utf-8", "ignore"))
    if not m or not tail.decode("utf-8", "ignore").rstrip().endswith("}"):
        return None
    return int(m.group(1))


def meta_load(name, root=None):
    p = meta_path(name, root)
    try:
        with open(p, "r", encoding="utf-8") as f:
            doc = json.load(f)
    except FileNotFoundError:
        return meta_empty()
    except (OSError, ValueError):
        # 坏文件不静默覆盖：留一份 .bad 现场，再当空文件处理
        try:
            os.replace(p, p + ".bad-" + str(int(time.time())))
        except OSError:
            pass
        return meta_empty()
    if not isinstance(doc, dict) or not isinstance(doc.get("rev"), int):
        return meta_empty()
    doc.setdefault("updatedAt", 0)
    doc.setdefault("data", None)
    return doc


def meta_save(name, rev, data, root=None):
    doc = {"rev": rev, "updatedAt": int(time.time() * 1000), "data": data}
    _write_atomic(meta_path(name, root), json.dumps(doc, ensure_ascii=False, separators=(",", ":")))
    return doc


def _meta_ids(data):
    if isinstance(data, dict):
        return len(data)
    if isinstance(data, list):
        return len(data)
    return 0


def _mark_stamp(value):
    if isinstance(value, bool):
        return 0
    try:
        stamp = int(value)
    except (TypeError, ValueError):
        return 0
    return stamp if stamp > 0 else 0


def _split_read_data(data):
    """已读 meta 的规范形状是 data={"marks":{key: ts}}。

    兼容旧数据形状：扁平 key 可能落在 data 顶层。这里把顶层
    带冒号的数值键也收进 marks（非数值键当杂项保留），旧数据不丢。
    """
    marks, extras = {}, {}
    if not isinstance(data, dict):
        return marks, extras
    wrapped = data.get("marks")
    if isinstance(wrapped, dict):
        for key, value in wrapped.items():
            stamp = _mark_stamp(value)
            if str(key) != "" and stamp > 0:
                marks[str(key)] = stamp
        for key, value in data.items():
            if key == "marks":
                continue
            stamp = _mark_stamp(value)
            if stamp > 0 and ":" in str(key):
                marks[str(key)] = max(marks.get(str(key), 0), stamp)
            else:
                extras[str(key)] = value
    else:
        for key, value in data.items():
            stamp = _mark_stamp(value)
            if stamp > 0:
                marks[str(key)] = stamp
            else:
                extras[str(key)] = value
    return marks, extras


def _read_payload(marks, extras=None):
    out = dict(extras or {})
    out["marks"] = marks
    return out


def _read_data_view(data):
    if not isinstance(data, dict):
        return data
    if "marks" not in data and not data:
        return data
    marks, extras = _split_read_data(data)
    return _read_payload(marks, extras)


# ─── 忽略名单：增量合并 + 分块查询（与前端 store/ignore.ts 同口径）──────────
# 忽略记录按 `endpoint:id` 存在 meta-ignore.json 的 scenes / performers 两张表里。
# 满额 1 万 + 1 万约 4.7MB：每次点忽略都整包上传会撞反代 1MB body 上限，所以写走
# 增量合并（meta_merge），管理页按块读（meta_query，一屏 96 行）。
IGNORE_MAX_PER_KIND = 10000
IGNORE_MERGE_MAX = 5000
META_QUERY_MAX = 200

_IGN_SKIP = re.compile(r"[\s\u00b7\u3001\uff0c,\u3002/\-\u2014_\u30fb]+")


def ign_norm(value):
    """搜索归一化：NFKC + 小写 + 去掉分隔符（与前端 ignNorm 逐字一致）。"""
    if not value:
        return ""
    return _IGN_SKIP.sub("", unicodedata.normalize("NFKC", str(value)).lower())


def ign_hay(kind, rec):
    """搜索用的一整串：场景 = 标题+番号+工作室+演员名，演员 = 名字+别名。"""
    if kind == "performers":
        parts = [rec.get("name")] + list(rec.get("alias_list") or [])
    else:
        parts = [rec.get("title"), rec.get("code"), rec.get("studio")] + list(rec.get("p") or [])
    return ign_norm(" ".join(str(x) for x in parts if x))


def _ignore_ids(data):
    """记录表 → 按源分组的 id 集：{scenes:{ep:[sid]}, performers:{ep:[sid]}}。"""
    out = {"scenes": {}, "performers": {}}
    for kind in ("scenes", "performers"):
        bag = (data or {}).get(kind) if isinstance((data or {}).get(kind), dict) else {}
        for key in bag.keys():
            ep, _, sid = str(key).rpartition(":")
            out[kind].setdefault(ep, []).append(sid)
    return out


@_serialized(_META_LOCK, "meta")
def do_meta_merge(args, root=None):
    """增量合并忽略名单：只收这批新增 / 删除，服务端读旧文件合并后写回。

    stale 时把服务器那份 id 集带回去，前端 adopt 后重放本批（这次操作不丢）。
    条数上限由服务端裁决（前端只有 id 集，没有 at 排不出新旧），被淘汰的键
    放在 droppedKeys 里回传，前端照着从本地 id 集删掉。
    """
    name = _norm_meta(_arg(args, "name", ""))
    if name != "ignore":
        raise ValueError("meta_merge only supports ignore")
    rev = int(_arg(args, "rev", 0) or 0)
    add = _arg(args, "add", None)
    if add is None:
        add = {}
    if not isinstance(add, dict):
        raise ValueError("meta_merge add must be an object")
    dels = _arg(args, "del", None)
    if dels is None:
        dels = []
    if not isinstance(dels, list):
        raise ValueError("meta_merge del must be a list")
    add_scenes = add.get("scenes") if isinstance(add.get("scenes"), dict) else {}
    add_perfs = add.get("performers") if isinstance(add.get("performers"), dict) else {}
    if len(add_scenes) + len(add_perfs) > IGNORE_MERGE_MAX:
        raise ValueError("meta_merge batch exceeds %d records" % IGNORE_MERGE_MAX)

    current = meta_load(name, root)
    current_rev = int(current.get("rev") or 0)
    if rev != current_rev:
        return {"name": name, "ok": False, "stale": True, "rev": current_rev,
                "updatedAt": int(current.get("updatedAt") or 0),
                "ids": _ignore_ids(current.get("data"))}

    cur_data = current.get("data")
    if not isinstance(cur_data, dict):
        cur_data = {}
    scenes = dict(cur_data.get("scenes")) if isinstance(cur_data.get("scenes"), dict) else {}
    perfs = dict(cur_data.get("performers")) if isinstance(cur_data.get("performers"), dict) else {}
    trimmed = int(cur_data.get("trimmed") or 0)

    added = 0
    for key, rec in add_scenes.items():
        if isinstance(rec, dict):
            scenes[str(key)] = rec
            added += 1
    for key, rec in add_perfs.items():
        if isinstance(rec, dict):
            perfs[str(key)] = rec
            added += 1

    deleted = 0
    for item in dels:
        head, _, key = str(item).partition(":")
        target = scenes if head == "scenes" else perfs if head == "performers" else None
        if target is not None and key in target:
            del target[key]
            deleted += 1

    dropped = 0
    dropped_keys = []
    for kind, bag in (("scenes", scenes), ("performers", perfs)):
        over = len(bag) - IGNORE_MAX_PER_KIND
        if over <= 0:
            continue
        order = sorted(bag.keys(), key=lambda kk: int((bag.get(kk) or {}).get("at") or 0))
        for key in order[:over]:
            del bag[key]
            dropped += 1
            dropped_keys.append(kind + ":" + key)
    if dropped:
        trimmed += dropped

    if not added and not deleted and not dropped:
        return {"name": name, "ok": True, "rev": current_rev, "added": 0, "deleted": 0,
                "dropped": 0, "droppedKeys": [], "trimmed": trimmed}

    payload = {"scenes": scenes, "performers": perfs, "trimmed": trimmed}
    blob = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    if len(blob.encode("utf-8")) > META_MAX_BYTES:
        raise ValueError("ignore list exceeds %d MB" % (META_MAX_BYTES // 1048576))
    doc = meta_save(name, current_rev + 1, payload, root)
    return {"name": name, "ok": True, "rev": doc["rev"], "added": added,
            "deleted": deleted, "dropped": dropped, "droppedKeys": dropped_keys,
            "trimmed": trimmed}


def do_meta_query(args, root=None):
    """分块读忽略名单：offset / limit 切片 + 服务端搜索，只回这一块。

    三种用法：
      · 常规：kind + offset + limit(<= 200) -> {rows, total, rev, trimmed}
      · limit=0：只回 {rev, trimmed, total}（开页 rev 校验用）
      · idsOnly：只回按源分组的 id 集（本地重建用）
    """
    name = _norm_meta(_arg(args, "name", ""))
    if name != "ignore":
        raise ValueError("meta_query only supports ignore")
    kind = str(_arg(args, "kind", "scenes") or "scenes").strip().lower()
    if kind not in ("scenes", "performers"):
        raise ValueError("meta_query kind must be scenes or performers")
    offset = max(0, int(_arg(args, "offset", 0) or 0))
    limit = max(0, min(int(_arg(args, "limit", 96) or 0), META_QUERY_MAX))
    ids_only = bool(_arg(args, "idsOnly", False))
    qq = ign_norm(_arg(args, "q", "") or "")

    # 只问 rev：读文件头即可，不解析整份；trimmed/total 在这里不保证真值（与 V2 同口径）
    if limit == 0 and not qq and not ids_only:
        peek = meta_peek_rev(name, root)
        if peek is not None:
            return {"name": name, "ok": True, "rev": peek, "trimmed": 0,
                    "kind": kind, "total": 0, "peek": True}

    doc = meta_load(name, root)
    data = doc.get("data") if isinstance(doc.get("data"), dict) else {}
    rev = int(doc.get("rev") or 0)
    trimmed = int(data.get("trimmed") or 0)

    if ids_only:
        return {"name": name, "ok": True, "rev": rev, "trimmed": trimmed,
                "idsOnly": True, "ids": _ignore_ids(data)}

    bag = data.get(kind) if isinstance(data.get(kind), dict) else {}
    hits = []
    for key, rec in bag.items():
        if not isinstance(rec, dict):
            continue
        if qq and qq not in ign_hay(kind, rec):
            continue
        hits.append((int(rec.get("at") or 0), str(key), rec))
    hits.sort(key=lambda row: (-row[0], row[1]))
    total = len(hits)
    if limit == 0:
        return {"name": name, "ok": True, "rev": rev, "trimmed": trimmed,
                "kind": kind, "total": total}

    rows = []
    for _at, key, rec in hits[offset:offset + limit]:
        row = {"key": key}
        row.update(rec)
        rows.append(row)
    return {"name": name, "ok": True, "rev": rev, "trimmed": trimmed, "kind": kind,
            "total": total, "offset": offset, "limit": limit, "rows": rows}


# ─── ops ────────────────────────────────────────────────────────────────────
def _arg(args, key, default=None):
    value = (args or {}).get(key, default)
    if isinstance(value, dict) and "str" in value:
        return value["str"]
    return value


def _arg_int(args, key, default, lo, hi):
    raw = _arg(args, key, None)
    if raw is None or raw == "":
        value = default
    else:
        try:
            value = int(raw)
        except (TypeError, ValueError):
            value = default
    return max(lo, min(value, hi))


def do_sync_put(args, root=None):
    host = str(_arg(args, "host", "") or "").strip()
    if not host:
        raise ValueError("missing host")
    scenes = _arg(args, "scenes", []) or []
    if not isinstance(scenes, list):
        raise ValueError("scenes must be a list")
    mode = str(_arg(args, "syncMode", "full") or "full").strip().lower()
    return ingest(
        host,
        scenes,
        mode=mode,
        window=_arg_int(args, "windowDays", SYNC_WINDOW_DEFAULT, 1, 3650),
        spill=_arg_int(args, "spillDays", SYNC_SPILL_DAYS, 0, 365),
        scope=_norm_scope(_arg(args, "scope", "perf")),
        root=root,
    )


def do_chunk_get(args, root=None):
    host = str(_arg(args, "host", "") or "").strip()
    if not host:
        raise ValueError("missing host")
    scope = _norm_scope(_arg(args, "scope", "perf"))
    d = _scope_dir(host, scope, root)
    cat = _load_catalog(d)
    keys = _arg(args, "keys", None)
    if not keys:
        return {"host": host, "scope": scope, "catalog": cat}
    if isinstance(keys, str):
        keys = [keys]
    chunks, missing = {}, []
    for k in keys:
        ch = _read_chunk(d, str(k))
        if ch:
            chunks[str(k)] = ch
        else:
            missing.append(str(k))
    return {"host": host, "scope": scope, "rev": cat.get("rev"), "chunks": chunks,
            "missing": missing}


def do_mirror_get(args, root=None):
    """一次返回多个口径的 catalog + 与本端哈希不同的块（只启动一次 Python）。

    args.scopes: {"perf": {key: hash}, "studios": {...}}；某 scope 传 {} 表示
    本端没有该口径镜像，需要全量块。
    args.maxChunkBytes > 0 时，本次响应里各口径的变化块合计不超过该预算
    （至少放行第一块，避免大块卡死）；没放下的块标记 scope.more=true，
    由前端按 4MB 分批用 chunk_get 补齐。
    """
    host = str(_arg(args, "host", "") or "").strip()
    if not host:
        raise ValueError("missing host")
    scopes = _arg(args, "scopes", None)
    if not isinstance(scopes, dict) or not scopes:
        raise ValueError("scopes must be an object")
    try:
        max_bytes = max(0, int(_arg(args, "maxChunkBytes", 0) or 0))
    except (TypeError, ValueError):
        max_bytes = 0
    used_bytes = 0
    out = {}
    for raw_scope, have in scopes.items():
        scope = _norm_scope(raw_scope)
        d = _scope_dir(host, scope, root)
        if not os.path.isfile(os.path.join(d, "catalog.json")):
            out[scope] = {"catalog": None, "chunks": {}, "missing": [], "more": False}
            continue
        cat = _load_catalog(d)
        if not cat:
            out[scope] = {"catalog": None, "chunks": {}, "missing": [], "more": False}
            continue
        have_map = have if isinstance(have, dict) else {}
        chunks, missing = {}, []
        more = False
        for item in cat.get("chunks") or []:
            key = str(item.get("key") or "")
            if not key:
                continue
            # 同哈希块复用本端缓存，不再回传
            if str(have_map.get(key) or "") == str(item.get("hash") or ""):
                continue
            try:
                size = max(0, int(item.get("bytes") or 0))
            except (TypeError, ValueError):
                size = 0
            if max_bytes > 0 and used_bytes > 0 and used_bytes + size > max_bytes:
                more = True
                break
            chunk = _read_chunk(d, key)
            if chunk:
                chunks[key] = chunk
                used_bytes += size or len(_canonical(chunk).encode("utf-8"))
            else:
                missing.append(key)
        out[scope] = {"catalog": cat, "chunks": chunks, "missing": missing, "more": more}
    return {"host": host, "scopes": out}


def do_meta_get(args, root=None):
    name = _norm_meta(_arg(args, "name", ""))
    doc = meta_load(name, root)
    data = _read_data_view(doc["data"]) if name == "read" else doc["data"]
    return {"name": name, "rev": doc["rev"], "updatedAt": doc["updatedAt"],
            "data": data, "ids": _meta_ids(data)}


def _same_meta_rev(name, revs, root=None):
    """客户端带了本机 rev 且与服务端文件头一致时返回该 rev，否则 None。

    命中时调用方可跳过 meta_load：既不解析大 JSON，也不把 data / ignore ids 回传。
    """
    raw = revs.get(name) if isinstance(revs, dict) else None
    if raw is None or isinstance(raw, bool):
        return None
    try:
        want = int(raw)
    except (TypeError, ValueError):
        return None
    if want < 0:
        return None
    peek = meta_peek_rev(name, root)
    return peek if peek is not None and peek == want else None


def do_bootstrap_get(args, root=None):
    """一次读完首屏需要的持久化状态，省掉 5 次独立 Python 启动。

    prefs / gender / follow / read 返回完整 meta 记录；ignore 只回 id 集与
    rev/trimmed（完整的 1 万条记录可能 4.7MB，管理页仍按 meta_query 分块读）。
    可选 `revs`（本机已知版本表）与 `skip`（本轮不需要的名字）：rev 命中只回
    `{rev, unchanged: true}`，跳过整份读取与回传。
    """
    out = {}
    revs = _arg(args, "revs", None)
    raw_skip = _arg(args, "skip", None)
    skipped = set()
    if isinstance(raw_skip, list):
        skipped = {str(item).strip().lower() for item in raw_skip if str(item).strip()}
    elif isinstance(raw_skip, str) and raw_skip.strip():
        skipped = {raw_skip.strip().lower()}

    for name in ("prefs", "gender", "follow", "read"):
        if name in skipped:
            continue
        same = _same_meta_rev(name, revs, root)
        if same is not None:
            out[name] = {"rev": same, "updatedAt": 0, "unchanged": True}
            continue
        doc = meta_load(name, root)
        data = _read_data_view(doc.get("data")) if name == "read" else doc.get("data")
        out[name] = {
            "rev": int(doc.get("rev") or 0),
            "updatedAt": int(doc.get("updatedAt") or 0),
            "data": data,
        }
    if "ignore" not in skipped:
        same = _same_meta_rev("ignore", revs, root)
        if same is not None:
            out["ignore"] = {"rev": same, "updatedAt": 0, "unchanged": True}
        else:
            ign = meta_load("ignore", root)
            idata = ign.get("data") if isinstance(ign.get("data"), dict) else {}
            out["ignore"] = {
                "rev": int(ign.get("rev") or 0),
                "updatedAt": int(ign.get("updatedAt") or 0),
                "trimmed": int(idata.get("trimmed") or 0),
                "ids": _ignore_ids(idata),
            }
    return {"meta": out}


@_serialized(_META_LOCK, "meta")
def do_meta_put(args, root=None):
    name = _norm_meta(_arg(args, "name", ""))
    rev = int(_arg(args, "rev", 0) or 0)
    data = _arg(args, "data", None)
    if not isinstance(data, dict):
        raise ValueError("meta_put data must be an object")
    blob = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    if len(blob.encode("utf-8")) > META_MAX_BYTES:
        raise ValueError("shared metadata exceeds %d MB" % (META_MAX_BYTES // 1048576))
    current = meta_load(name, root)
    current_rev = int(current.get("rev") or 0)
    if rev != current_rev:
        return {"name": name, "ok": False, "stale": True, "rev": current_rev,
                "updatedAt": int(current.get("updatedAt") or 0),
                "ids": _meta_ids(current.get("data"))}
    doc = meta_save(name, current_rev + 1, data, root)
    return {"name": name, "ok": True, "rev": doc["rev"], "updatedAt": doc["updatedAt"],
            "ids": _meta_ids(data)}


@_serialized(_META_LOCK, "meta")
def do_meta_patch(args, root=None):
    """只给 read 用：浏览器只传本批新增，服务端读旧文件按最大时间戳合并。

    `cut`（毫秒截止）非 0 时顺手裁掉更早的已读记录 —— 与本地 `readTtlMs()` 同口径。
    没有这一步，已读文件会只增不减，且本地裁剪会被服务端整份接管覆盖回去。
    """
    name = _norm_meta(_arg(args, "name", ""))
    if name != "read":
        raise ValueError("meta_patch only supports read")
    rev = int(_arg(args, "rev", 0) or 0)
    patch = _arg(args, "data", None)
    if not isinstance(patch, dict):
        raise ValueError("meta_patch data must be an object")
    if len(patch) > 5000:
        raise ValueError("meta_patch batch exceeds 5000 marks")
    try:
        cut = int(_arg(args, "cut", 0) or 0)
    except (TypeError, ValueError):
        cut = 0
    current = meta_load(name, root)
    current_rev = int(current.get("rev") or 0)
    if rev != current_rev:
        return {"name": name, "ok": False, "stale": True, "rev": current_rev,
                "updatedAt": int(current.get("updatedAt") or 0),
                "ids": _meta_ids(current.get("data"))}
    merged, extras = _split_read_data(current.get("data"))
    added = 0
    for key, at in patch.items():
        stamp = _mark_stamp(at)
        if stamp <= 0:
            continue
        if stamp > int(merged.get(str(key)) or 0):
            merged[str(key)] = stamp
            added += 1
    pruned = 0
    if cut > 0:
        for key in list(merged.keys()):
            if int(merged.get(key) or 0) < cut:
                del merged[key]
                pruned += 1
    payload = _read_payload(merged, extras)
    repaired = current.get("data") != payload
    if not added and not pruned and not repaired:
        # 整批都是已知标记、也没有过期项：不写盘（重复 flush 很常见）
        return {"name": name, "ok": True, "rev": current_rev, "updatedAt":
                int(current.get("updatedAt") or 0), "ids": len(merged),
                "added": 0, "pruned": 0}
    blob = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    if len(blob.encode("utf-8")) > META_MAX_BYTES:
        raise ValueError("read marks exceed %d MB" % (META_MAX_BYTES // 1048576))
    doc = meta_save(name, current_rev + 1, payload, root)
    return {"name": name, "ok": True, "rev": doc["rev"], "updatedAt": doc["updatedAt"],
            "ids": len(merged), "added": added, "pruned": pruned}


@_serialized(_META_LOCK, "meta")
def do_meta_reset(args, root=None):
    name = _norm_meta(_arg(args, "name", ""))
    current = meta_load(name, root)
    doc = meta_save(name, int(current.get("rev") or 0) + 1, {} if name != "read" else {}, root)
    return {"name": name, "ok": True, "rev": doc["rev"], "updatedAt": doc["updatedAt"], "ids": 0}


def do_maintenance_reset(args, root=None):
    """清整棵 sync/（"初始化插件" / "重建本源镜像"用）。"""
    host = str(_arg(args, "host", "") or "").strip()
    target = sync_dir(host, root) if host else os.path.join(plugin_data_dir(root), SYNC_SUBDIR)
    removed = 0
    if os.path.isdir(target):
        for _base, _dirs, files in os.walk(target):
            removed += len(files)
        if host:
            for name in os.listdir(target):
                p = os.path.join(target, name)
                if os.path.isdir(p):
                    shutil.rmtree(p, ignore_errors=True)
                else:
                    try:
                        os.remove(p)
                    except OSError:
                        pass
        else:
            shutil.rmtree(target, ignore_errors=True)
    module_root = os.path.join(plugin_data_dir(root), MODULE_SUBDIR)
    module_target = (os.path.join(module_root, _safe_host(host))
                     if host else module_root)
    if os.path.isdir(module_target):
        for _base, _dirs, files in os.walk(module_target):
            removed += len(files)
        shutil.rmtree(module_target, ignore_errors=True)
    # 对应源的演员资料缓存一起清掉；全局清理由 maintenance_init 处理
    cache = _actor_cache_path(host) if host else ""
    if cache and os.path.isfile(cache):
        try:
            os.remove(cache)
            removed += 1
        except OSError:
            pass
    return {"host": host, "removedFiles": removed}


def do_maintenance_init(args, root=None):
    """初始化插件：删五份共享 meta + 整棵 sync/（本机清理在调用方）。"""
    removed_meta = 0
    meta_names = []
    for name in META_NAMES:
        path = meta_path(name, root)
        if os.path.isfile(path):
            try:
                os.remove(path)
                removed_meta += 1
                meta_names.append(name)
            except OSError:
                pass
    removed_sync = do_maintenance_reset({}, root).get("removedFiles", 0)
    removed_actor = 0
    try:
        d = plugin_data_dir(root)
        for name in os.listdir(d):
            if name.startswith("actor-cache-") and name.endswith(".json"):
                try:
                    os.remove(os.path.join(d, name))
                    removed_actor += 1
                except OSError:
                    pass
    except OSError:
        pass
    return {"ok": True, "metas": removed_meta, "metaNames": meta_names,
            "syncFiles": removed_sync, "actorCacheFiles": removed_actor}


def _norm_scope(value):
    v = str(value or "perf").strip().lower()
    return v if v in SYNC_SCOPES else "perf"


def _norm_meta(value):
    v = str(value or "").strip().lower()
    if v not in META_NAMES:
        raise ValueError("unknown shared-data name: %s" % (v or "(empty)"))
    return v


# ─── 取数（服务端直连源站）──────────────────────────────────────────────────
SYNC_BOX_PAGE_SIZE = 500
SYNC_BOX_MAX_PAGES = 20
SYNC_PERF_BATCH = 200
SYNC_BOX_TIMEOUT_HEAVY = 35
SYNC_BOX_OVERLAP_DAYS = 1
BOX_REQUEST_GAP_MS = 300
DEFAULT_SOURCE_RPM = 240
STASHDB_HARD_CAP_RPM = 60
TPDB_REST_BASE = "https://api.theporndb.net"
TPDB_SOURCE_ENDPOINT = "https://theporndb.net/graphql"
TPDB_PER_PAGE = 25
TPDB_MAX_PAGES = 80
TPDB_MAX_ROWS = 400
TPDB_REST_TIMEOUT = 25
TPDB_REST_GAP = 1.1          # 实测桶约 10 条 / 10 秒；留余量按 1.1 秒一条
TPDB_REST_BATCH = 20
TPDB_RPM_CAP = int(60.0 / TPDB_REST_GAP)
SYNC_BOX_UA = "stashDiscover/" + read_version()

SYNC_BOX_QUERY = ("query($input:SceneQueryInput!){queryScenes(input:$input){count scenes{%s}}}"
                  % BOX_SCENE_FIELDS)

_BOXES_QUERY = ("query{configuration{general{stashBoxes{name endpoint api_key "
                "max_requests_per_minute}}}}")
_BOXES_QUERY_LEGACY = "query{configuration{general{stashBoxes{name endpoint api_key}}}}"


def host_of_endpoint(endpoint):
    ep = str(endpoint or "").strip().rstrip("/").lower()
    ep = ep.split("://", 1)[-1]
    if ep.endswith("/graphql"):
        ep = ep[: -len("/graphql")]
    return ep


def _endpoint_key(endpoint):
    """端点比对裸键：小写、去协议/路径/末尾 www（`javstash` ↔ `javastash.org`）。"""
    raw = str(endpoint or "").strip().lower()
    if not raw:
        return ""
    rest = re.sub(r"^[a-z][a-z0-9+.-]*://", "", raw)
    host = rest.split("/", 1)[0]
    if host.startswith("www."):
        host = host[4:]
    return host


def _same_box_endpoint(a, b):
    """同一个源：裸键相等，或一方是另一方的域名前缀。"""
    left = _endpoint_key(a)
    right = _endpoint_key(b)
    if not left or not right:
        return left == right
    if left == right:
        return True
    return left.startswith(right + ".") or right.startswith(left + ".")


def _source_key_index(keys):
    """`endpoint:id` 键集 → id（小写）→ 出现过的端点集合，用于别名等价匹配。"""
    index = {}
    for key in keys or []:
        raw = str(key or "").strip().lower()
        cut = raw.rfind(":")
        if cut <= 0 or cut >= len(raw) - 1:
            continue
        ep = raw[:cut]
        sid = raw[cut + 1:]
        bucket = index.setdefault(sid, set())
        bucket.add(ep)
    return index


def _source_key_matches(index, endpoint, sid):
    endpoints = index.get(str(sid or "").strip().lower())
    if not endpoints:
        return False
    return any(_same_box_endpoint(ep, endpoint) for ep in endpoints)


def _positive_int(value, default=0):
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return default
    return parsed if parsed > 0 else default


def _source_key_of(endpoint):
    """限速/统计共用键：端点主机名，去掉前导 www，小写。"""
    key = host_of_endpoint(endpoint)
    if key.startswith("www."):
        key = key[4:]
    return key


def _is_stashdb_host(host):
    host = str(host or "").strip().lower()
    return host == "stashdb.org" or host.endswith(".stashdb.org")


def _source_limits(endpoint, stash_rpm=None, kind="box"):
    """按 Stash 源偏好 + 源站硬上限计算有效频率与请求间隔。

    - 其他源：Stash `max_requests_per_minute`（0/缺失按 240），保留 300ms 保守地板；
    - 官方 StashDB：硬上限 60 次/分钟，不受 Stash 默认 240 影响；
    - TPDB：固定 1.1 秒一条（约 54 次/分钟），用户设得更低则按更低值。
    """
    host = _source_key_of(endpoint)
    stash_limit = _positive_int(stash_rpm, 0) or DEFAULT_SOURCE_RPM
    if kind == "tpdb":
        cap = TPDB_RPM_CAP
        gap_floor = TPDB_REST_GAP
        rpm = min(stash_limit, cap)
    else:
        cap = STASHDB_HARD_CAP_RPM if _is_stashdb_host(host) else None
        gap_floor = max(0, int(BOX_REQUEST_GAP_MS)) / 1000.0
        rpm = min(stash_limit, cap) if cap else stash_limit
        # 300ms 地板实际约 200 次/分钟，不因为 Stash 默认 240 而提速
        if gap_floor > 0:
            rpm = min(rpm, int(round(60.0 / gap_floor)))
    rpm = max(1, int(rpm))
    gap = max(gap_floor, 60.0 / rpm)
    return {"host": host, "rpm": rpm, "stashRpm": stash_limit,
            "capRpm": cap, "gap": gap, "kind": kind}


def _stash_boxes(gql):
    """读 Stash 源配置（带 max_requests_per_minute）；旧版 Stash 缺字段时退回旧查询。"""
    if gql is None:
        return []
    try:
        data = gql(_BOXES_QUERY)
    except Exception as error:  # noqa: BLE001 - 老版本没这个字段时退回旧查询
        text = str(error)
        if "max_requests_per_minute" not in text:
            raise
        if "Cannot query field" not in text:
            raise
        data = gql(_BOXES_QUERY_LEGACY)
    return ((data or {}).get("configuration") or {}).get("general", {}).get("stashBoxes") or []


def _find_source_box(boxes, endpoint):
    if not endpoint:
        return None
    for row in boxes or []:
        if not isinstance(row, dict):
            continue
        ep = str(row.get("endpoint") or "").strip()
        if ep and (_same_box_endpoint(ep, endpoint) or
                   _same_box_endpoint(ep, host_of_endpoint(endpoint))):
            return row
    return None


# 跨进程请求节流与统计：Stash 每次 runPluginOperation 都可能起一个新进程，
# 所以状态放在 plugin-data 的 JSON 里，用现成的文件锁串行读写。
_PACER_LOCK_TIMEOUT_S = 5.0
_BOX_PACE_LOCK = threading.Lock()
_BOX_LAST_DISPATCH = {}
# 当前插件操作所属的刷新轮次 id：由前端主刷新/自动更新轮次透传，只用于轮次请求统计
_QUERY_ROUND = contextvars.ContextVar("stash_discover_query_round", default="")


def _stats_round_of(args):
    return str((args or {}).get("statsRound") or "").strip()[:80]


def _pacer_file(root=None):
    return os.path.join(plugin_data_dir(root), "request-pacer.json")


def _pacer_empty():
    return {"version": 1, "sources": {}}


def _pacer_load(root=None):
    path = _pacer_file(root)
    try:
        with open(path, "r", encoding="utf-8") as f:
            doc = json.load(f)
        if isinstance(doc, dict) and isinstance(doc.get("sources"), dict):
            return doc
    except (OSError, ValueError):
        pass
    return _pacer_empty()


def _pacer_save(doc, root=None):
    path = _pacer_file(root)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    _write_atomic(path, json.dumps(doc, ensure_ascii=False, separators=(",", ":")))


def _pacer_lock(root=None):
    path = _pacer_file(root)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    return _CrossProcessLock(path + ".lock", timeout=_PACER_LOCK_TIMEOUT_S)


def _pacer_source(doc, key):
    sources = doc.setdefault("sources", {})
    src = sources.get(key)
    if not isinstance(src, dict):
        src = {}
        sources[key] = src
    src.setdefault("nextAt", 0)
    src.setdefault("penaltyUntil", 0)
    src.setdefault("penaltyGap", 0)
    src.setdefault("last429At", 0)
    src.setdefault("rateLimited", 0)
    return src


def _pacer_record_round_event(src, round_id, slot_ms, now_ms):
    if not round_id:
        return
    rounds = src.get("rounds")
    if not isinstance(rounds, dict):
        rounds = {}
        src["rounds"] = rounds
    rec = rounds.get(round_id)
    if not isinstance(rec, dict):
        rec = {"at": now_ms, "events": []}
    events = rec.get("events")
    if not isinstance(events, list):
        events = []
    events.append(int(slot_ms))
    rec["events"] = events[-1000:]
    rec["at"] = now_ms
    rounds[round_id] = rec
    if len(rounds) > 12:
        ordered = sorted(
            rounds.items(),
            key=lambda item: int(item[1].get("at") or 0) if isinstance(item[1], dict) else 0,
            reverse=True,
        )[:12]
        src["rounds"] = dict(ordered)


def _apply_source_meta(src, meta):
    if not isinstance(meta, dict):
        return
    for key in ("endpoint", "kind", "rpm", "stashRpm", "capRpm"):
        if key in meta and meta[key] is not None:
            src[key] = meta[key]


def _reserve_source_slot(key, gap_s, meta=None, root=None):
    """跨进程预约下一个派发槽位；返回需要等待的秒数（不在这里 sleep）。"""
    if not key or gap_s <= 0:
        return 0.0
    now_ms = int(time.time() * 1000)
    try:
        with _pacer_lock(root):
            doc = _pacer_load(root)
            src = _pacer_source(doc, key)
            penalty_until = int(src.get("penaltyUntil") or 0)
            effective_gap = gap_s
            if penalty_until > now_ms:
                effective_gap = max(effective_gap, float(src.get("penaltyGap") or 0))
            slot = max(now_ms, int(src.get("nextAt") or 0))
            src["nextAt"] = slot + int(round(effective_gap * 1000))
            _pacer_record_round_event(src, _QUERY_ROUND.get(), slot, now_ms)
            _apply_source_meta(src, meta)
            _pacer_save(doc, root)
        return max(0.0, (slot - now_ms) / 1000.0)
    except Exception as error:  # noqa: BLE001 - 状态文件异常时退化为进程内节流
        _log("warn", "请求限速状态读写失败，退回进程内节流: %s" % error)
        with _BOX_PACE_LOCK:
            now = time.monotonic()
            last = _BOX_LAST_DISPATCH.get(key)
            slot = now if last is None else max(now, last + gap_s)
            _BOX_LAST_DISPATCH[key] = slot
        return max(0.0, slot - now)


def _penalize_source(key, gap_s, ttl_s, root=None):
    if not key:
        return
    now_ms = int(time.time() * 1000)
    try:
        with _pacer_lock(root):
            doc = _pacer_load(root)
            src = _pacer_source(doc, key)
            src["penaltyUntil"] = max(int(src.get("penaltyUntil") or 0),
                                      now_ms + int(ttl_s * 1000))
            src["penaltyGap"] = max(float(src.get("penaltyGap") or 0), gap_s)
            src["last429At"] = now_ms
            src["rateLimited"] = int(src.get("rateLimited") or 0) + 1
            _pacer_save(doc, root)
    except Exception as error:  # noqa: BLE001 - 惩罚写失败不阻断当前请求
        _log("warn", "记录限流惩罚失败: %s" % error)


def _reset_source_stats(root=None, key=None):
    want = str(key or "").strip().lower()
    try:
        with _pacer_lock(root):
            doc = _pacer_load(root)
            for src_key, src in (doc.get("sources") or {}).items():
                if not isinstance(src, dict):
                    continue
                if want and str(src_key or "").strip().lower() != want:
                    continue
                src["rounds"] = {}
                src.pop("events", None)
                src["last429At"] = 0
                src["rateLimited"] = 0
            _pacer_save(doc, root)
    except Exception as error:  # noqa: BLE001
        _log("warn", "清空查询频率记录失败: %s" % error)


def _source_stats_snapshot(root=None, key=None):
    doc = _pacer_load(root)
    now_ms = int(time.time() * 1000)
    out = {}
    want = str(key or "").strip().lower()
    for key, src in (doc.get("sources") or {}).items():
        if not isinstance(src, dict):
            continue
        if want and str(key or "").strip().lower() != want:
            continue
        out[key] = {
            "waitMs": max(0, int(src.get("nextAt") or 0) - now_ms),
            "penaltyUntil": int(src.get("penaltyUntil") or 0),
            "last429At": int(src.get("last429At") or 0),
            "rateLimited": int(src.get("rateLimited") or 0),
            "endpoint": str(src.get("endpoint") or ""),
            "kind": str(src.get("kind") or "box"),
            "rpm": int(src.get("rpm") or 0),
            "stashRpm": int(src.get("stashRpm") or 0),
            "capRpm": src.get("capRpm"),
        }
    return out


def _source_round_stats(root, key, round_id):
    """取某个源某一轮刷新实际发出的请求数，以及轮内任意 60 秒窗口的峰值。"""
    if not key or not round_id:
        return {"tracked": False, "requests": 0, "peakRpm": 0}
    doc = _pacer_load(root)
    src = (doc.get("sources") or {}).get(key)
    rec = None
    if isinstance(src, dict):
        rounds = src.get("rounds")
        if isinstance(rounds, dict):
            rec = rounds.get(round_id)
    if not isinstance(rec, dict):
        return {"tracked": False, "requests": 0, "peakRpm": 0}
    events = sorted(int(t) for t in (rec.get("events") or [])
                    if isinstance(t, (int, float)))
    left = 0
    peak = 0
    for right, stamp in enumerate(events):
        while stamp - events[left] > 60000:
            left += 1
        peak = max(peak, right - left + 1)
    return {"tracked": True, "requests": len(events), "peakRpm": peak}


def _now_monotonic():
    fn = getattr(time, "monotonic", None)
    if fn is not None:
        return fn()
    wall = getattr(time, "time", None)
    return wall() if wall is not None else 0.0


_SOURCE_TIMING = threading.local()


def _source_timing_push():
    stack = getattr(_SOURCE_TIMING, "stack", None)
    if stack is None:
        stack = []
        _SOURCE_TIMING.stack = stack
    frame = {"fetch": 0.0, "wait": 0.0, "requests": 0}
    stack.append(frame)
    return frame


def _source_timing_pop():
    stack = getattr(_SOURCE_TIMING, "stack", None)
    if stack:
        stack.pop()


def _source_timing_record(fetch_s=0.0, wait_s=0.0, attempts=0):
    stack = getattr(_SOURCE_TIMING, "stack", None)
    if not stack:
        return
    frame = stack[-1]
    frame["fetch"] += max(0.0, fetch_s)
    frame["wait"] += max(0.0, wait_s)
    frame["requests"] += int(attempts)


def _execute_source_request(url, method, headers, body, timeout_ms, limit, *,
                            http=None, tries=3, budget_s=None, soft_wait_s=0.0,
                            retry_429_wait_s=5.0, retry_429_cap_s=30.0,
                            penalty_gap_s=None, penalty_ttl_s=300.0,
                            return_404_none=False, validator=None):
    """统一的后端源站请求：跨进程限流、429 退避重试、5xx/网络重试。

    返回 `(result, fetch_seconds, attempts, wait_seconds)`；失败抛带
    `fetch_ms` / `requests` / `wait_ms` 的 SourceError。`fetch_seconds` 只含
    实际 HTTP 调用，`wait_seconds` 是排队与重试退避等待。
    """
    injected = http is not None
    http = http or _http_json
    key = limit["host"]
    meta = {"endpoint": url, "kind": limit.get("kind"), "rpm": limit["rpm"],
            "stashRpm": limit["stashRpm"], "capRpm": limit["capRpm"]}
    started = _now_monotonic() if budget_s is not None else 0.0
    deadline = started + budget_s if budget_s is not None else None
    fetch_seconds = 0.0
    wait_seconds = 0.0
    attempts = 0
    last = None
    max_tries = max(1, int(tries))

    for attempt in range(max_tries):
        attempts += 1
        if not injected:
            wait = _reserve_source_slot(key, limit["gap"], meta)
            if wait > 0:
                if deadline is not None and _now_monotonic() + wait > deadline:
                    last = SourceError("timeout", "request budget exhausted")
                    break
                wait_seconds += wait
                _source_timing_record(0.0, wait, 0)
                time.sleep(wait)
        t0 = _now_monotonic()
        try:
            raw = http(url, method, headers, body, int(timeout_ms))
        except SourceError as error:
            elapsed = max(0.0, _now_monotonic() - t0)
            fetch_seconds += elapsed
            _source_timing_record(elapsed, 0.0, 1)
            last = error
        except Exception as error:  # noqa: BLE001 - 网络/超时统一归 unreachable
            elapsed = max(0.0, _now_monotonic() - t0)
            fetch_seconds += elapsed
            _source_timing_record(elapsed, 0.0, 1)
            last = SourceError("unreachable", str(error))
        else:
            elapsed = max(0.0, _now_monotonic() - t0)
            fetch_seconds += elapsed
            _source_timing_record(elapsed, 0.0, 1)
            try:
                if validator is not None:
                    return validator(raw), fetch_seconds, attempts, wait_seconds
                return raw, fetch_seconds, attempts, wait_seconds
            except SourceError as error:
                last = error
            except Exception as error:  # noqa: BLE001
                last = SourceError("unreachable", str(error))

        if return_404_none and last.status == 404:
            return None, fetch_seconds, attempts, wait_seconds
        if last.kind == "rate-limit" or last.status == 429:
            if not injected:
                _penalize_source(key, penalty_gap_s or limit["gap"], penalty_ttl_s)
            if attempt + 1 >= max_tries:
                break
            wait_s = (last.retry_after_ms / 1000.0
                      if last.retry_after_ms is not None else retry_429_wait_s)
            wait_s = min(max(wait_s, 1.0), retry_429_cap_s)
        elif last.status and last.status < 500:
            break
        elif last.kind == "parse":
            break
        else:
            if attempt + 1 >= max_tries:
                break
            wait_s = soft_wait_s if (last.kind in ("unreachable", "timeout") and soft_wait_s) \
                else 1.5 * (attempt + 1)
        if deadline is not None and _now_monotonic() + wait_s > deadline:
            break
        wait_seconds += wait_s
        _source_timing_record(0.0, wait_s, 0)
        time.sleep(wait_s)

    if last is None:
        last = SourceError("source", "source request failed")
    last.fetch_ms = int(round(fetch_seconds * 1000))
    last.wait_ms = int(round(wait_seconds * 1000))
    last.requests = attempts
    last.attempts = attempts
    last.source_key = key
    raise last


def _box_request_raw(endpoint, api_key, query, variables, timeout_s, *,
                     source_endpoint=None, rpm=None, tries=3, http=None,
                     budget_s=None, validator=None):
    url = str(endpoint or "").strip().rstrip("/")
    if not url.endswith("/graphql"):
        url += "/graphql"
    headers = {"Content-Type": "application/json", "Accept": "application/json",
               "ApiKey": api_key or "", "User-Agent": SYNC_BOX_UA,
               "Api-User-Agent": SYNC_BOX_UA}
    payload = json.dumps({"query": query, "variables": variables or {}})
    limit = _source_limits(source_endpoint or url, rpm, kind="box")
    return _execute_source_request(
        url, "POST", headers, payload, int(float(timeout_s) * 1000), limit,
        http=http, tries=tries, budget_s=budget_s,
        retry_429_wait_s=5.0, retry_429_cap_s=30.0,
        penalty_gap_s=max(1.0, limit["gap"] * 2),
        penalty_ttl_s=300.0, validator=validator,
    )


def _box_api(endpoint, api_key, variables, timeout, tries=3, http=None, rpm=None):
    """直连 stash-box 场景查询。纯读，重试安全。"""
    def scenes_data(body):
        if isinstance(body, dict) and body.get("errors"):
            raise SourceError("source", "stash-box error: %s" % (body["errors"],))
        return ((body or {}).get("data") or {}).get("queryScenes") or {}

    data, _, _, _ = _box_request_raw(
        endpoint, api_key, SYNC_BOX_QUERY, variables, timeout, rpm=rpm,
        tries=tries, http=http, validator=scenes_data,
    )
    return data


def _source_failure(error, fetch_seconds=0.0, attempts=0, wait_seconds=0.0, default_kind="source"):
    tries = int(getattr(error, "requests", attempts) or 0)
    return {
        "ok": False,
        "failure": {
            "kind": str(getattr(error, "kind", default_kind) or default_kind),
            "message": str(error),
            "status": getattr(error, "status", None),
            "retryAfterMs": getattr(error, "retry_after_ms", None),
            "body": getattr(error, "body", None),
        },
        "fetchMs": int(getattr(error, "fetch_ms", round(fetch_seconds * 1000)) or 0),
        "waitMs": int(getattr(error, "wait_ms", round(wait_seconds * 1000)) or 0),
        "requests": tries,
        "attempts": tries,
        "sourceKey": str(getattr(error, "source_key", "") or ""),
    }


def _source_success(body, fetch_seconds, attempts, wait_seconds=0.0, source_key="", cached=False):
    out = {
        "ok": True,
        "body": body,
        "fetchMs": int(round(fetch_seconds * 1000)),
        "waitMs": int(round(wait_seconds * 1000)),
        "requests": int(attempts),
        "attempts": int(attempts),
        "sourceKey": str(source_key or ""),
    }
    if cached:
        out["cached"] = True
    return out


# 同一查询跨进程单飞 + 短 TTL 复用：重复刷新 / 多标签页 / 组件并发只打一次源站。
# 只缓存成功响应，不缓存失败；缓存键包含 API Key 的哈希，密钥与响应分文件存放。
QUERY_CACHE_SUBDIR = "query-cache"
QUERY_CACHE_TTL_BOX_MS = 45_000
QUERY_CACHE_TTL_TPDB_MS = 60_000
QUERY_CACHE_MAX_BYTES = 4 * 1024 * 1024
_QUERY_MUTATION_RE = re.compile(
    r"^\s*(?:#[^\n]*\n\s*)*(mutation|subscription)\b", re.IGNORECASE
)


def _query_cache_dir(root=None):
    return os.path.join(plugin_data_dir(root), QUERY_CACHE_SUBDIR)


def _query_cache_hash(payload):
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _query_cache_ttl_ms(args, default_ms):
    if _arg(args, "bypassCache", False) is True:
        return 0
    raw = _arg(args, "cacheTtlMs", None)
    if raw is None or raw == "":
        return default_ms
    try:
        return max(0, min(300_000, int(float(raw))))
    except (TypeError, ValueError):
        return default_ms


def _query_cache_read(path, ttl_ms):
    try:
        with open(path, "r", encoding="utf-8") as f:
            doc = json.load(f)
        if not isinstance(doc, dict) or "body" not in doc:
            return False, None
        age = int(time.time() * 1000) - int(doc.get("at") or 0)
        if 0 <= age <= ttl_ms:
            return True, doc.get("body")
    except (OSError, ValueError, TypeError):
        pass
    return False, None


def _query_cache_prune(directory, now_ms):
    try:
        names = os.listdir(directory)
    except OSError:
        return
    if len(names) <= 80:
        return
    for name in names:
        if not name.endswith(".json"):
            continue
        path = os.path.join(directory, name)
        try:
            if now_ms - int(os.path.getmtime(path) * 1000) > 10 * 60 * 1000:
                os.remove(path)
        except OSError:
            continue


def _query_cache_write(path, body):
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        now_ms = int(time.time() * 1000)
        text = json.dumps({"at": now_ms, "body": body}, ensure_ascii=False,
                          separators=(",", ":"))
        if len(text.encode("utf-8")) > QUERY_CACHE_MAX_BYTES:
            return
        _write_atomic(path, text)
        _query_cache_prune(os.path.dirname(path), now_ms)
    except (OSError, TypeError, ValueError) as error:  # noqa: BLE001 - 缓存失败不阻断取数
        _log("warn", "查询缓存写入失败: %s" % error)


def _query_cache_run(args, payload, default_ttl_ms, source_key, root, budget_s, fetch):
    ttl_ms = _query_cache_ttl_ms(args, default_ttl_ms)
    if ttl_ms <= 0:
        return fetch()
    key = _query_cache_hash(payload)
    path = os.path.join(_query_cache_dir(root), key + ".json")
    lock = None
    try:
        lock = _cross_lock("qcache-" + key[:20], root, timeout=max(15.0, float(budget_s) + 5.0))
        lock.__enter__()
    except Exception as error:  # noqa: BLE001 - 抢不到单飞锁就直连，不堵死查询
        _log("warn", "查询单飞锁获取失败，直接查询: %s" % error)
        lock = None
    try:
        hit, body = _query_cache_read(path, ttl_ms)
        if hit:
            return _source_success(body, 0.0, 0, 0.0, source_key=source_key, cached=True)
        result = fetch()
        if isinstance(result, dict) and result.get("ok") is True:
            _query_cache_write(path, result.get("body"))
        return result
    finally:
        if lock is not None:
            try:
                lock.__exit__(None, None, None)
            except OSError:
                pass


def _config_boxes_quiet(gql):
    try:
        return _stash_boxes(gql)
    except Exception:  # noqa: BLE001 - 配置读取失败时退回默认限额，不挡住取数
        return []


def do_box_gql(args, gql=None, http=None, root=None):
    token = _QUERY_ROUND.set(_stats_round_of(args))
    try:
        return _do_box_gql(args, gql=gql, http=http, root=root)
    finally:
        _QUERY_ROUND.reset(token)


def _do_box_gql(args, gql=None, http=None, root=None):
    """浏览器 stash-box GraphQL 查询的后端出口：统一限流、重试与真实 UA。"""
    endpoint = str(_arg(args, "endpoint", "") or "").strip()
    source_endpoint = str(_arg(args, "sourceEndpoint", "") or endpoint).strip()
    api_key = str(_arg(args, "apiKey", "") or "").strip()
    query = str(_arg(args, "query", "") or "")
    variables = _arg(args, "variables", {}) or {}
    if not endpoint or not query:
        return _source_failure(SourceError("blocked", "endpoint/query required"))
    timeout_ms = _int_arg(args, "timeoutMs", 20000, 500, 120000)
    budget_ms = _int_arg(args, "budgetMs", 45000, 1000, 180000)
    boxes = _config_boxes_quiet(gql)
    box = _find_source_box(boxes, source_endpoint)
    stash_rpm = box.get("max_requests_per_minute") if box else None
    source_key = _source_limits(source_endpoint or endpoint, stash_rpm, kind="box")["host"]

    def fetch():
        try:
            body, fetch_seconds, attempts, wait_seconds = _box_request_raw(
                endpoint, api_key, query, variables, timeout_ms / 1000.0,
                source_endpoint=source_endpoint, rpm=stash_rpm, tries=3,
                http=http, budget_s=budget_ms / 1000.0,
            )
            return _source_success(body, fetch_seconds, attempts, wait_seconds,
                                   source_key=source_key)
        except SourceError as error:
            return _source_failure(error)

    ttl = 0 if _QUERY_MUTATION_RE.match(query) else QUERY_CACHE_TTL_BOX_MS
    return _query_cache_run(
        args,
        {"mode": "box_gql", "endpoint": endpoint, "sourceEndpoint": source_endpoint,
         "apiKey": api_key, "query": query, "variables": variables},
        ttl, source_key, root, budget_ms / 1000.0, fetch,
    )


def do_tpdb_get(args, gql=None, http=None, root=None):
    token = _QUERY_ROUND.set(_stats_round_of(args))
    try:
        return _do_tpdb_get(args, gql=gql, http=http, root=root)
    finally:
        _QUERY_ROUND.reset(token)


def _do_tpdb_get(args, gql=None, http=None, root=None):
    """浏览器 TPDB REST 查询的后端出口：与同步共用同一条严格限速队列。"""
    endpoint = str(_arg(args, "endpoint", "") or TPDB_SOURCE_ENDPOINT).strip()
    api_key = str(_arg(args, "apiKey", "") or "").strip()
    path = str(_arg(args, "path", "") or "").strip()
    if not path.startswith("/"):
        return _source_failure(SourceError("blocked", "path required"))
    timeout_ms = _int_arg(args, "timeoutMs", 20000, 500, 120000)
    budget_ms = _int_arg(args, "budgetMs", 45000, 1000, 180000)
    boxes = _config_boxes_quiet(gql)
    box = _find_source_box(boxes, TPDB_SOURCE_ENDPOINT) or _find_source_box(boxes, endpoint)
    stash_rpm = box.get("max_requests_per_minute") if box else None
    limit = _source_limits(TPDB_SOURCE_ENDPOINT, stash_rpm, kind="tpdb")
    source_key = limit["host"]

    def fetch():
        headers = {"Accept": "application/json",
                   "Authorization": "Bearer %s" % api_key,
                   "User-Agent": SYNC_BOX_UA}
        try:
            body, fetch_seconds, attempts, wait_seconds = _execute_source_request(
                TPDB_REST_BASE + path, "GET", headers, None, timeout_ms, limit,
                http=http, tries=3, budget_s=budget_ms / 1000.0,
                soft_wait_s=10.0, retry_429_wait_s=10.0, retry_429_cap_s=30.0,
                penalty_gap_s=2.0, penalty_ttl_s=600.0,
            )
            return _source_success(body, fetch_seconds, attempts, wait_seconds,
                                   source_key=source_key)
        except SourceError as error:
            return _source_failure(error)

    return _query_cache_run(
        args,
        {"mode": "tpdb_get", "endpoint": endpoint, "apiKey": api_key, "path": path},
        QUERY_CACHE_TTL_TPDB_MS, source_key, root, budget_ms / 1000.0, fetch,
    )


def do_box_stats(args, gql=None, root=None):
    """设置页「最近一轮刷新」：返回当前源最近指定轮次的请求次数与每分钟峰值。"""
    target_endpoint = str(_arg(args, "endpoint", "") or "").strip()
    target_key = _source_key_of(target_endpoint) if target_endpoint else ""
    round_id = str(_arg(args, "roundId", "") or "").strip()[:80]
    if _arg(args, "reset", False) is True:
        _reset_source_stats(root, target_key or None)
    if not target_endpoint:
        return {"ok": True, "sources": []}
    snapshot = _source_stats_snapshot(root, target_key or None)
    boxes = _config_boxes_quiet(gql)
    rows = []
    seen = set()
    for box in boxes:
        if not isinstance(box, dict):
            continue
        endpoint = str(box.get("endpoint") or "").strip()
        if not endpoint:
            continue
        host = _source_key_of(endpoint)
        if host != target_key and not _same_box_endpoint(endpoint, target_endpoint):
            continue
        kind = "tpdb" if "theporndb" in host else "box"
        info = _source_limits(endpoint, box.get("max_requests_per_minute"), kind=kind)
        key = info["host"]
        seen.add(key)
        stat = snapshot.get(key) or {}
        round_stat = _source_round_stats(root, key, round_id)
        rows.append({
            "key": key,
            "name": str(box.get("name") or key),
            "endpoint": endpoint,
            "host": key,
            "kind": kind,
            "rpm": info["rpm"],
            "stashRpm": info["stashRpm"],
            "capRpm": info["capRpm"],
            "roundTracked": round_stat["tracked"],
            "roundRequests": round_stat["requests"],
            "roundPeakRpm": round_stat["peakRpm"],
            "waitMs": int(stat.get("waitMs") or 0),
            "penaltyUntil": int(stat.get("penaltyUntil") or 0),
            "last429At": int(stat.get("last429At") or 0),
            "rateLimited": int(stat.get("rateLimited") or 0),
        })
    for key, stat in snapshot.items():
        if key in seen or (target_key and key != target_key):
            continue
        round_stat = _source_round_stats(root, key, round_id)
        rows.append({
            "key": key,
            "name": key,
            "endpoint": stat.get("endpoint") or target_endpoint,
            "host": key,
            "kind": stat.get("kind") or "box",
            "rpm": int(stat.get("rpm") or 0),
            "stashRpm": int(stat.get("stashRpm") or 0),
            "capRpm": stat.get("capRpm"),
            "roundTracked": round_stat["tracked"],
            "roundRequests": round_stat["requests"],
            "roundPeakRpm": round_stat["peakRpm"],
            "waitMs": int(stat.get("waitMs") or 0),
            "penaltyUntil": int(stat.get("penaltyUntil") or 0),
            "last429At": int(stat.get("last429At") or 0),
            "rateLimited": int(stat.get("rateLimited") or 0),
        })
    return {"ok": True, "sources": rows}


# ─── 发现页模块元数据快照（近期热门 / 累计热度 / 热门演员榜）──────────────────
MODULE_SUBDIR = "modules"
MODULE_FMT = 1
MODULE_KINDS = ("trending", "popular", "performers")
MODULE_TTL_MS = {
    "trending": 6 * 3600 * 1000,
    "performers": 6 * 3600 * 1000,
}
MODULE_SCENE_CHUNK_ROWS = 25
MODULE_PERF_TOP = 100
MODULE_PERF_PAGE_SIZE = 100
MODULE_PERF_MAX_PAGES = 10


def _module_dim_token(dim):
    raw = str(dim or "base").lower()
    safe = re.sub(r"[^a-z0-9_-]", "_", raw)[:48] or "base"
    return "%s-%s" % (safe, hashlib.sha1(raw.encode("utf-8")).hexdigest()[:8])


def _module_dir(host, module, dim, root=None):
    return os.path.join(
        plugin_data_dir(root), MODULE_SUBDIR, _safe_host(host), module,
        _module_dim_token(dim),
    )


def _module_chunk_path(d, key, hash_):
    return os.path.join(d, "chunk-%s-%s.json" % (key, hash_))


def _module_catalog_read(d):
    try:
        with open(_catalog_path(d), "r", encoding="utf-8") as f:
            cat = json.load(f)
        if (isinstance(cat, dict) and cat.get("fm") == MODULE_FMT
                and isinstance(cat.get("chunks"), list)
                and int(cat.get("generatedAt") or 0) > 0):
            return cat
    except (OSError, ValueError, TypeError):
        pass
    return None


def _module_chunk_read(d, key, hash_):
    try:
        with open(_module_chunk_path(d, key, hash_), "r", encoding="utf-8") as f:
            row = json.load(f)
        return row if isinstance(row, dict) else None
    except (OSError, ValueError):
        return None


def _module_payload_hash(body):
    return hashlib.sha256(_canonical(body).encode("utf-8")).hexdigest()[:16]


def _module_stale(module, cat, now_ms=None):
    if not isinstance(cat, dict) or cat.get("fm") != MODULE_FMT:
        return True
    gen = int(cat.get("generatedAt") or 0)
    if gen <= 0:
        return True
    if module == "popular":
        day = datetime.date.fromtimestamp(gen / 1000.0).isoformat()
        return day != today().isoformat()
    ttl = int(cat.get("ttlMs") or MODULE_TTL_MS.get(module, 0) or 0)
    now = int(time.time() * 1000) if now_ms is None else int(now_ms)
    return ttl > 0 and now - gen > ttl


def _module_text(value):
    if isinstance(value, str):
        return value
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return str(value)
    return ""


def _module_scene(raw):
    row = raw if isinstance(raw, dict) else {}
    studio = row.get("studio") if isinstance(row.get("studio"), dict) else None
    urls = []
    for entry in row.get("urls") or []:
        if not isinstance(entry, dict):
            continue
        url = _module_text(entry.get("url"))
        if not url:
            continue
        site = entry.get("site") if isinstance(entry.get("site"), dict) else {}
        urls.append({"url": url, "site": {"name": _module_text(site.get("name"))}})
    performers = []
    for entry in row.get("performers") or []:
        if not isinstance(entry, dict):
            continue
        pf = entry.get("performer") if isinstance(entry.get("performer"), dict) else {}
        pid = _module_text(pf.get("id"))
        if not pid:
            continue
        gender = pf.get("gender") if isinstance(pf.get("gender"), str) else None
        performers.append({
            "as": _module_text(entry.get("as")),
            "performer": {"id": pid, "name": _module_text(pf.get("name")),
                          "gender": gender},
        })
    tags = []
    for tag in row.get("tags") or []:
        if isinstance(tag, dict) and _module_text(tag.get("name")):
            tags.append({"id": _module_text(tag.get("id")),
                         "name": _module_text(tag.get("name"))})
    images = []
    for image in row.get("images") or []:
        if isinstance(image, dict) and _module_text(image.get("url")):
            images.append({"url": _module_text(image.get("url"))})
    duration = row.get("duration")
    if not isinstance(duration, (int, float)) or isinstance(duration, bool):
        duration = 0
    return {
        "id": _module_text(row.get("id")),
        "title": _module_text(row.get("title")),
        "code": _module_text(row.get("code")),
        "details": _module_text(row.get("details")),
        "release_date": _module_text(row.get("release_date"))[:10],
        "production_date": _module_text(row.get("production_date"))[:10],
        "duration": max(0, int(round(duration))),
        "director": _module_text(row.get("director")),
        "urls": urls,
        "studio": ({"id": _module_text(studio.get("id")),
                    "name": _module_text(studio.get("name"))} if studio else None),
        "performers": performers,
        "tags": tags,
        "images": images,
    }


def _module_scene_chunks(module, scenes):
    chunks = []
    for start in range(0, len(scenes), MODULE_SCENE_CHUNK_ROWS):
        part = scenes[start:start + MODULE_SCENE_CHUNK_ROWS]
        key = "s-%03d" % (start // MODULE_SCENE_CHUNK_ROWS)
        body = {"key": key, "fm": MODULE_FMT, "module": module,
                "rows": len(part), "scenes": part}
        digest = _module_payload_hash(body)
        payload = dict(body)
        payload["hash"] = digest
        chunks.append((
            {"key": key, "hash": digest, "rows": len(part),
             "bytes": len(_canonical(payload).encode("utf-8"))},
            payload,
        ))
    return chunks


def _module_performer_entry(raw):
    if not isinstance(raw, dict):
        return None
    pid = str(raw.get("id") or "").strip()
    if not pid:
        return None
    gender = raw.get("gender") if isinstance(raw.get("gender"), str) else None
    count = raw.get("scene_count")
    if not isinstance(count, (int, float)) or isinstance(count, bool):
        count = 0
    aliases = []
    raw_aliases = raw.get("aliases")
    for alias in raw_aliases if isinstance(raw_aliases, list) else []:
        text = str(alias or "").strip()
        if text and text not in aliases:
            aliases.append(text)
    images = []
    raw_images = raw.get("images")
    for image in raw_images if isinstance(raw_images, list) else []:
        if not isinstance(image, dict):
            continue
        url = str(image.get("url") or "").strip()
        if url and url not in images:
            images.append({"url": url})
    return {
        "id": pid,
        "name": str(raw.get("name") or ""),
        "aliases": aliases,
        "gender": gender,
        "birth_date": str(raw.get("birth_date") or "").strip() or None,
        "country": str(raw.get("country") or "").strip() or None,
        "images": images,
        "scene_count": max(0, int(count)),
    }


def _module_performer_chunks(entries):
    chunks = []
    for entry in entries:
        pid = str(entry.get("id") or "")
        key = "p-" + hashlib.sha1(pid.encode("utf-8")).hexdigest()[:16]
        body = {"key": key, "fm": MODULE_FMT, "module": "performers",
                "rows": 1, "entry": entry}
        digest = _module_payload_hash(body)
        payload = dict(body)
        payload["hash"] = digest
        chunks.append((
            {"key": key, "hash": digest, "rows": 1,
             "bytes": len(_canonical(payload).encode("utf-8"))},
            payload,
        ))
    return chunks


def _module_write_snapshot(host, module, dim, chunks, extra, degraded, root=None):
    d = _module_dir(host, module, dim, root)
    os.makedirs(d, exist_ok=True)
    prev = _module_catalog_read(d)
    revoked = int(prev.get("rev") or 0) if prev else 0
    descs = []
    keep = set()
    for desc, payload in chunks:
        path = _module_chunk_path(d, desc["key"], desc["hash"])
        keep.add(os.path.basename(path))
        if not os.path.isfile(path):
            _write_atomic(path, _canonical(payload))
        descs.append(desc)
    catalog = {
        "fm": MODULE_FMT,
        "host": host,
        "module": module,
        "dim": dim,
        "rev": revoked + 1,
        "generatedAt": int(time.time() * 1000),
        "ttlMs": int(MODULE_TTL_MS.get(module, 0)),
        "degraded": bool(degraded),
        "chunks": descs,
    }
    catalog.update(extra or {})
    _write_atomic(_catalog_path(d), _canonical(catalog))
    for name in os.listdir(d):
        if name.startswith("chunk-") and name.endswith(".json") and name not in keep:
            try:
                os.remove(os.path.join(d, name))
            except OSError:
                pass
    if module == "popular":
        _module_prune_popular(host, dim, root)
    return catalog


def _module_prune_popular(host, keep_dim, root=None):
    parent = os.path.join(plugin_data_dir(root), MODULE_SUBDIR, _safe_host(host), "popular")
    keep = _module_dim_token(keep_dim)
    today_iso = today().isoformat()
    try:
        names = os.listdir(parent)
    except OSError:
        return
    for name in names:
        if name == keep:
            continue
        path = os.path.join(parent, name)
        if not os.path.isdir(path):
            continue
        cat = _module_catalog_read(path)
        gen = int((cat or {}).get("generatedAt") or 0)
        day = datetime.date.fromtimestamp(gen / 1000.0).isoformat() if gen > 0 else ""
        if day != today_iso:
            shutil.rmtree(path, ignore_errors=True)


def _module_box_query(acc, endpoint, api_key, query, variables, timeout_s, rpm, http,
                      validator):
    body, fetch_s, attempts, wait_s = _box_request_raw(
        endpoint, api_key, query, variables, timeout_s, source_endpoint=endpoint,
        rpm=rpm, tries=3, http=http, budget_s=timeout_s, validator=validator,
    )
    acc["fetchMs"] += int(round(fetch_s * 1000))
    acc["waitMs"] += int(round(wait_s * 1000))
    acc["requests"] += int(attempts)
    return body


def _module_unwrap_query_scenes(body):
    if isinstance(body, dict) and body.get("errors"):
        raise SourceError("source", "stash-box error: %s" % (body["errors"],))
    data = (body or {}).get("data") if isinstance(body, dict) else None
    if data is None:
        raise SourceError("source", "stash-box error: empty data")
    return (data or {}).get("queryScenes") or {}


def _module_unwrap_performers(body):
    if isinstance(body, dict) and body.get("errors"):
        raise SourceError("source", "stash-box error: %s" % (body["errors"],))
    data = (body or {}).get("data") if isinstance(body, dict) else None
    if data is None:
        raise SourceError("source", "stash-box error: empty data")
    return (data or {}).get("queryPerformers") or {}


def _module_tpdb_get(acc, api_key, path, http, rpm):
    limit = _source_limits(TPDB_SOURCE_ENDPOINT, rpm, kind="tpdb")
    headers = {"Accept": "application/json",
               "Authorization": "Bearer %s" % (api_key or ""),
               "User-Agent": SYNC_BOX_UA}
    body, fetch_s, attempts, wait_s = _execute_source_request(
        TPDB_REST_BASE + path, "GET", headers, None, TPDB_REST_TIMEOUT * 1000,
        limit, http=http, tries=3, soft_wait_s=10.0, retry_429_wait_s=10.0,
        retry_429_cap_s=30.0, penalty_gap_s=2.0, penalty_ttl_s=600.0,
        return_404_none=True,
    )
    acc["fetchMs"] += int(round(fetch_s * 1000))
    acc["waitMs"] += int(round(wait_s * 1000))
    acc["requests"] += int(attempts)
    return body


def _module_fetch_trending(host, endpoint, api_key, date_after, timeout_s, rpm, http,
                           acc):
    if "theporndb" in host or "theporndb" in endpoint:
        body = _module_tpdb_get(acc, api_key,
                                "/scenes?per_page=%d&page=1&orderBy=recently_created"
                                % TPDB_PER_PAGE, http, rpm)
        rows = ((body or {}).get("data") or []) if isinstance(body, dict) else []
        scenes, seen = [], set()
        for raw in rows:
            scene = _module_scene(_tpdb_scene(raw))
            if not scene["id"] or scene["id"] in seen:
                continue
            seen.add(scene["id"])
            scenes.append(scene)
        return scenes, True
    inp = {"per_page": 100, "page": 1, "sort": "TRENDING", "direction": "DESC"}
    data = _module_box_query(
        acc, endpoint, api_key, SYNC_BOX_QUERY, {"input": inp}, timeout_s, rpm, http,
        _module_unwrap_query_scenes,
    )
    scenes, seen = [], set()
    for raw in (data or {}).get("scenes") or []:
        scene = _module_scene(raw)
        if not scene["id"] or scene["id"] in seen:
            continue
        seen.add(scene["id"])
        scenes.append(scene)
    return scenes, False


def _module_fetch_popular(host, endpoint, api_key, date_after, timeout_s, rpm, http,
                          acc):
    if "theporndb" in host or "theporndb" in endpoint:
        return [], True
    inp = {"per_page": 100, "page": 1, "sort": "POPULARITY", "direction": "DESC"}
    if date_after:
        inp["date"] = {"value": date_after, "modifier": "GREATER_THAN"}
    data = _module_box_query(
        acc, endpoint, api_key, SYNC_BOX_QUERY, {"input": inp}, timeout_s, rpm, http,
        _module_unwrap_query_scenes,
    )
    scenes, seen = [], set()
    for raw in (data or {}).get("scenes") or []:
        scene = _module_scene(raw)
        if not scene["id"] or scene["id"] in seen:
            continue
        seen.add(scene["id"])
        scenes.append(scene)
    return scenes, False


def _module_fetch_performer_list(endpoint, api_key, timeout_s, rpm, http, acc):
    query = ("query($input:PerformerQueryInput!){queryPerformers(input:$input){"
             "count performers{id name gender scene_count aliases birth_date country "
             "images{url}}}}")
    out, seen = [], set()
    for page in range(1, MODULE_PERF_MAX_PAGES + 1):
        inp = {"sort": "LAST_SCENE", "direction": "DESC", "page": page,
               "per_page": MODULE_PERF_PAGE_SIZE}
        data = _module_box_query(
            acc, endpoint, api_key, query, {"input": inp}, timeout_s, rpm, http,
            _module_unwrap_performers,
        )
        rows = (data or {}).get("performers") or []
        if not rows:
            break
        fresh = 0
        for raw in rows:
            entry = _module_performer_entry(raw)
            if entry is None or entry["id"] in seen:
                continue
            seen.add(entry["id"])
            out.append(entry)
            fresh += 1
            if len(out) >= MODULE_PERF_TOP:
                break
        count = int((data or {}).get("count") or 0)
        if len(out) >= MODULE_PERF_TOP or fresh == 0:
            break
        if count > 0 and len(seen) >= min(count, MODULE_PERF_TOP):
            break
    return out


def _module_fetch_performers(host, endpoint, api_key, timeout_s, rpm, http, acc):
    if "theporndb" in host or "theporndb" in endpoint:
        return [], {"ranks": []}, [], True
    entries = _module_fetch_performer_list(endpoint, api_key, timeout_s, rpm, http, acc)
    chunks = _module_performer_chunks(entries)
    ranks = [str(entry.get("id")) for entry in entries]
    return chunks, {"ranks": ranks}, [], False


def _module_build(host, endpoint, api_key, module, date_after, timeout_s, rpm,
                  http, acc):
    if module in ("trending", "popular"):
        if module == "trending":
            scenes, degraded = _module_fetch_trending(
                host, endpoint, api_key, date_after, timeout_s, rpm, http, acc)
        else:
            scenes, degraded = _module_fetch_popular(
                host, endpoint, api_key, date_after, timeout_s, rpm, http, acc)
        return _module_scene_chunks(module, scenes), {
            "itemCount": len(scenes),
            "degraded": bool(degraded),
        }, bool(degraded)
    chunks, extra, _, degraded = _module_fetch_performers(
        host, endpoint, api_key, timeout_s, rpm, http, acc)
    extra["itemCount"] = len(extra.get("ranks") or [])
    return chunks, extra, bool(degraded)


def do_module_sync(args, gql=None, http=None, root=None):
    token = _QUERY_ROUND.set(_stats_round_of(args))
    try:
        return _do_module_sync(args, gql=gql, http=http, root=root)
    finally:
        _QUERY_ROUND.reset(token)


def _do_module_sync(args, gql=None, http=None, root=None):
    host = str(_arg(args, "host", "") or "").strip().lower()
    endpoint = str(_arg(args, "endpoint", "") or "").strip()
    api_key = str(_arg(args, "apiKey", "") or "").strip()
    module = str(_arg(args, "module", "") or "").strip().lower()
    dim = str(_arg(args, "dim", "") or "base").strip() or "base"
    date_after = str(_arg(args, "dateAfter", "") or "").strip()
    force = _arg(args, "force", False) is True
    if not host or module not in MODULE_KINDS or not endpoint or not api_key:
        return {"ok": False, "failure": {"kind": "blocked",
                                         "message": "host/module/endpoint/apiKey required"}}
    is_tpdb = "theporndb" in host or "theporndb" in endpoint
    boxes = _config_boxes_quiet(gql)
    box = _find_source_box(boxes, endpoint)
    stash_rpm = box.get("max_requests_per_minute") if box else None
    limit = _source_limits(endpoint, stash_rpm, kind="tpdb" if is_tpdb else "box")
    source_key = limit["host"]
    timeout_s = _arg_int(args, "timeoutSec", 25, 5, 120)
    d = _module_dir(host, module, dim, root)
    now_ms = int(time.time() * 1000)
    acc = {"fetchMs": 0, "waitMs": 0, "requests": 0}
    refreshed = False
    cat = _module_catalog_read(d)
    need_refresh = force or _module_stale(module, cat, now_ms)
    if need_refresh:
        lock = None
        try:
            lock_name = "mod-" + hashlib.sha1(
                ("%s|%s|%s" % (_safe_host(host), module, _module_dim_token(dim)))
                .encode("utf-8")).hexdigest()[:16]
            lock = _cross_lock(lock_name, root, timeout=90.0)
            lock.__enter__()
        except Exception as error:  # noqa: BLE001
            lock = None
            if cat is None:
                return {"ok": False, "failure": {"kind": "blocked",
                                                 "message": str(error)}}
        try:
            if lock is not None:
                cat = _module_catalog_read(d)
                if force or _module_stale(module, cat, now_ms):
                    try:
                        chunks, extra, degraded = _module_build(
                            host, endpoint, api_key, module, date_after,
                            timeout_s, stash_rpm, http, acc)
                    except SourceError as error:
                        return _source_failure(error, default_kind="source")
                    finally:
                        pass
                    cat = _module_write_snapshot(
                        host, module, dim, chunks, extra, degraded, root)
                    refreshed = True
                cat = _module_catalog_read(d) or cat
        finally:
            if lock is not None:
                try:
                    lock.__exit__(None, None, None)
                except OSError:
                    pass
    if cat is None:
        return {"ok": False, "failure": {"kind": "source",
                                         "message": "模块快照生成失败"}}
    known = _arg(args, "known", {}) if isinstance(_arg(args, "known", {}), dict) else {}
    chunks = {}
    for desc in cat.get("chunks") or []:
        if not isinstance(desc, dict):
            continue
        key = str(desc.get("key") or "")
        digest = str(desc.get("hash") or "")
        if not key or not digest:
            continue
        if str(known.get(key) or "") == digest:
            continue
        payload = _module_chunk_read(d, key, digest)
        if payload is None:
            return {"ok": False, "failure": {"kind": "source",
                                             "message": "模块快照块缺失，请重试"}}
        chunks[key] = payload
    body = {
        "catalog": cat,
        "chunks": chunks,
        "refreshed": refreshed,
        "stale": _module_stale(module, cat, now_ms) and not refreshed,
    }
    return _source_success(
        body, acc["fetchMs"] / 1000.0, acc["requests"], acc["waitMs"] / 1000.0,
        source_key=source_key, cached=not refreshed,
    )


def _box_scenes(endpoint, api_key, box_ids, since, timeout, kind="performers",
                http=None, known_ids=None, rpm=None):
    out = []
    for page in range(1, SYNC_BOX_MAX_PAGES + 1):
        inp = {"per_page": SYNC_BOX_PAGE_SIZE, "page": page, "sort": "DATE", "direction": "DESC"}
        if box_ids:
            inp[kind] = {"value": box_ids, "modifier": "INCLUDES"}
        if since:
            inp["date"] = {"value": since, "modifier": "GREATER_THAN"}
        res = _box_api(endpoint, api_key, {"input": inp}, timeout, http=http, rpm=rpm)
        rows = res.get("scenes") or []
        out.extend(rows)
        if known_ids and len(rows) >= SYNC_BOX_PAGE_SIZE:
            page_ids = [str((r or {}).get("id") or "").strip() for r in rows]
            if page_ids and all(pid and pid in known_ids for pid in page_ids):
                break
        if not rows or len(rows) < SYNC_BOX_PAGE_SIZE:
            break
        if page * SYNC_BOX_PAGE_SIZE >= int(res.get("count") or 0):
            break
    return out


def _tpdb_api(api_key, path, timeout=None, tries=3, http=None, rpm=None):
    """REST GET（Bearer 鉴权），与浏览器版共用后端跨进程限流队列（1.1 秒一条）。"""
    limit = _source_limits(TPDB_SOURCE_ENDPOINT, rpm, kind="tpdb")
    headers = {"Accept": "application/json", "Authorization": "Bearer %s" % (api_key or ""),
               "User-Agent": SYNC_BOX_UA}
    body, _, _, _ = _execute_source_request(
        TPDB_REST_BASE + path, "GET", headers, None,
        int((timeout or TPDB_REST_TIMEOUT) * 1000), limit,
        http=http, tries=tries, soft_wait_s=10.0,
        retry_429_wait_s=10.0, retry_429_cap_s=30.0,
        penalty_gap_s=2.0, penalty_ttl_s=600.0, return_404_none=True,
    )
    return body


TPDB_ID_CACHE_FILE = "tpdb-ids.json"
TPDB_ID_TTL_S = 30 * 24 * 3600
TPDB_ID_MISS_TTL_S = 6 * 3600
TPDB_ID_CACHE_MAX = 20000
TPDB_ID_TOUCH_AGE_S = 12 * 3600
_TPDB_ID_MISSING = object()


def _tpdb_id_cache_key(kind, uuid):
    return ("%s:%s" % (kind, str(uuid or "").strip().lower()))


def _tpdb_id_cache_path(root=None):
    return os.path.join(plugin_data_dir(root), TPDB_ID_CACHE_FILE)


def _tpdb_id_cache_load(root=None):
    try:
        with open(_tpdb_id_cache_path(root), "r", encoding="utf-8") as f:
            doc = json.load(f)
        entries = doc.get("entries") if isinstance(doc, dict) else None
        if isinstance(entries, dict):
            return entries
    except (OSError, ValueError, TypeError):
        pass
    return {}


def _tpdb_id_cache_get(kind, uuid, root=None):
    entry = _tpdb_id_cache_load(root).get(_tpdb_id_cache_key(kind, uuid))
    if not isinstance(entry, dict) or "id" not in entry:
        return _TPDB_ID_MISSING
    value = entry.get("id")
    ttl = TPDB_ID_TTL_S if value is not None else TPDB_ID_MISS_TTL_S
    try:
        age = int(time.time()) - int(entry.get("at") or 0)
    except (TypeError, ValueError):
        return _TPDB_ID_MISSING
    if 0 <= age <= ttl:
        return value
    return _TPDB_ID_MISSING


def _tpdb_id_cache_touch_many(items, root=None):
    """命中续期：只更新正缓存（值为 None 的负缓存不续期，到期后重查）。"""
    if not items:
        return
    try:
        with _cross_lock("tpdb-ids", root):
            entries = _tpdb_id_cache_load(root)
            now_s = int(time.time())
            changed = False
            for kind, uuid, value in items:
                if value is None:
                    continue
                key = _tpdb_id_cache_key(kind, uuid)
                entry = entries.get(key)
                if not isinstance(entry, dict) or entry.get("id") != value:
                    continue
                try:
                    age = now_s - int(entry.get("at") or 0)
                except (TypeError, ValueError):
                    continue
                if age < TPDB_ID_TOUCH_AGE_S:
                    continue
                entry["at"] = now_s
                changed = True
            if not changed:
                return
            path = _tpdb_id_cache_path(root)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            _write_atomic(path, json.dumps({"version": 1, "entries": entries},
                                           ensure_ascii=False, separators=(",", ":")))
    except Exception as error:  # noqa: BLE001 - 续期失败不阻断查询
        _log("warn", "TPDB ID 缓存续期失败: %s" % error)


def _tpdb_id_cache_put(kind, uuid, value, root=None):
    try:
        with _cross_lock("tpdb-ids", root):
            entries = _tpdb_id_cache_load(root)
            now_s = int(time.time())
            entries[_tpdb_id_cache_key(kind, uuid)] = {"id": value, "at": now_s}
            if len(entries) > TPDB_ID_CACHE_MAX:
                kept = sorted(entries.items(), key=lambda kv: int((kv[1] or {}).get("at") or 0))
                entries = dict(kept[-TPDB_ID_CACHE_MAX:])
            path = _tpdb_id_cache_path(root)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            _write_atomic(path, json.dumps({"version": 1, "entries": entries},
                                           ensure_ascii=False, separators=(",", ":")))
    except Exception as error:  # noqa: BLE001 - 缓存写失败不阻断同步
        _log("warn", "TPDB ID 缓存写入失败: %s" % error)


def _tpdb_int_id(api_key, kind, uuid, http=None, rpm=None, root=None, touch_batch=None):
    cached = _tpdb_id_cache_get(kind, uuid, root)
    if cached is not _TPDB_ID_MISSING:
        if touch_batch is not None:
            touch_batch.append((kind, uuid, cached))
        else:
            _tpdb_id_cache_touch_many([(kind, uuid, cached)], root)
        return cached
    path = ("/sites/" if kind == "studio" else "/performers/") + \
        urllib.parse.quote(str(uuid), safe="")
    data = _tpdb_api(api_key, path, http=http, rpm=rpm)
    if not isinstance(data, dict):
        iid = data if isinstance(data, int) else None
        _tpdb_id_cache_put(kind, uuid, iid, root)
        return iid
    if isinstance(data.get("data"), dict):
        data = data["data"]
    if kind == "studio":
        iid = data.get("id")
    elif data.get("is_parent") is False:
        iid = None
    else:
        iid = data.get("_id")
    _tpdb_id_cache_put(kind, uuid, iid, root)
    return iid


def _tpdb_gender(raw):
    s = str(raw or "").strip().upper()
    if not s:
        return ""
    if s in ("WEIBLICH", "FEMALE", "F", "WOMAN"):
        return "FEMALE"
    if s in ("MALE", "M", "MANN", "M\u00c4NNLICH"):
        return "MALE"
    if s in ("TRANSGENDER_FEMALE", "TRANS_FEMALE", "TRANSFEMALE"):
        return "TRANSGENDER_FEMALE"
    if s in ("TRANSGENDER_MALE", "TRANS_MALE", "TRANSMALE"):
        return "TRANSGENDER_MALE"
    if s in ("NON_BINARY", "NONBINARY", "NB"):
        return "NON_BINARY"
    return ""


def _tpdb_scene(raw):
    site = raw.get("site") or {}
    imgs = []
    for u in (raw.get("background"), raw.get("poster"), raw.get("image"),
              raw.get("background_back"), raw.get("back_image"), raw.get("poster_image")):
        if isinstance(u, dict):
            u = u.get("full") or u.get("large") or u.get("medium") or u.get("small") or ""
        if u and not any(x.get("url") == u for x in imgs):
            imgs.append({"url": u})
    urls = []
    if raw.get("url"):
        urls.append({"url": raw["url"], "site": {"name": site.get("name") or ""}})
    for link in raw.get("links") or []:
        u = link if isinstance(link, str) else ((link or {}).get("url") or "")
        if u and not any(x.get("url") == u for x in urls):
            urls.append({"url": u, "site": {"name": site.get("name") or ""}})
    perf = []
    for p in raw.get("performers") or []:
        par = p.get("parent") or {}
        pid = par.get("id") or p.get("id")
        if not pid:
            continue
        nm = p.get("name") or par.get("name") or ""
        g = (_tpdb_gender((p.get("extra") or {}).get("gender"))
             or _tpdb_gender((par.get("extras") or {}).get("gender"))
             or _tpdb_gender(par.get("gender")))
        perf.append({"as": nm, "performer": {"id": str(pid), "name": nm, "gender": g}})
    sid = site.get("uuid") or (str(site.get("id")) if site.get("id") is not None else "")
    return {
        "id": str(raw.get("id") or ""),
        "title": raw.get("title") or "",
        "code": raw.get("sku") or raw.get("external_id") or "",
        "details": raw.get("description") or "",
        "release_date": str(raw.get("date") or "")[:10],
        "duration": raw.get("duration") or 0,
        "urls": urls,
        "studio": ({"id": sid, "name": site.get("name") or ""} if site else None),
        "performers": perf,
        "tags": [{"id": (t.get("uuid") or str(t.get("id") or "")), "name": t.get("name") or ""}
                 for t in (raw.get("tags") or []) if (t or {}).get("name")],
        "images": imgs,
    }


def _tpdb_scenes(api_key, kind, uuid_ids, since, http=None, known_ids=None, rpm=None,
                 root=None):
    scenes, seen, skipped = [], set(), []
    pairs = []
    touched = []
    for uid in uuid_ids:
        iid = _tpdb_int_id(api_key, "studio" if kind == "studios" else "performer", uid,
                           http=http, rpm=rpm, root=root, touch_batch=touched)
        if iid is None:
            skipped.append(str(uid))
        else:
            pairs.append((str(uid), iid))
    _tpdb_id_cache_touch_many(touched, root)
    jobs = []
    if kind == "studios":
        for uid, iid in pairs:
            jobs.append((uid, "/scenes?site_id=%d&site_operation=Site%%2FParent" % iid))
    else:
        for i in range(0, len(pairs), TPDB_REST_BATCH):
            part = pairs[i:i + TPDB_REST_BATCH]
            jobs.append(("", "/scenes?" + "&".join("performers[%d]=x" % iid for _, iid in part)))
    truncated = False
    for owner, path in jobs:
        got, page = 0, 1
        tail = "&per_page=%d&orderBy=recently_released" % TPDB_PER_PAGE
        if since:
            tail += "&date=" + urllib.parse.quote(since, safe="") + "&date_operation=%3E"
        while page <= TPDB_MAX_PAGES and got < TPDB_MAX_ROWS:
            body = _tpdb_api(api_key, path + tail + "&page=%d" % page, http=http, rpm=rpm)
            rows = ((body or {}).get("data") or []) if isinstance(body, dict) else []
            if not rows:
                break
            page_ids = [str((raw or {}).get("id") or "").strip() for raw in rows]
            page_all_known = (
                bool(known_ids) and len(rows) >= TPDB_PER_PAGE
                and bool(page_ids) and all(rid and rid in known_ids for rid in page_ids)
            )
            for raw in rows:
                sc = _tpdb_scene(raw)
                if not sc["id"] or sc["id"] in seen:
                    continue
                if owner and sc.get("studio"):
                    sc["studio"]["id"] = owner
                seen.add(sc["id"])
                scenes.append(sc)
                got += 1
                if got >= TPDB_MAX_ROWS:
                    break
            if page_all_known:
                break
            last_page = int(((body or {}).get("meta") or {}).get("last_page") or 1)
            if page >= last_page:
                break
            page += 1
        if got >= TPDB_MAX_ROWS or page > TPDB_MAX_PAGES:
            truncated = True
    return scenes, skipped, truncated


_BOX_UUID_RE = re.compile(
    r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
    re.IGNORECASE,
)


def _linked_ids_warn(scope, skipped):
    """同一组非法关联 ID 只提示一次；跳过项变化或修复后再更新状态。"""
    current = sorted(set(skipped))
    try:
        path = os.path.join(plugin_data_dir(), "linked-warn.json")
        if not current and not os.path.isfile(path):
            return False
        raw = _follow_read_json(path)
    except OSError:
        return bool(current)
    doc = raw if isinstance(raw, dict) else {}
    prev = doc.get(scope) if isinstance(doc.get(scope), list) else []
    if current == prev:
        return bool(current)
    if current:
        doc[scope] = current
    else:
        doc.pop(scope, None)
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        _write_atomic(path, json.dumps(doc, ensure_ascii=False, separators=(",", ":")))
    except OSError:
        pass
    return bool(current)


def _linked_ids(gql, scope):
    """链接到各源的演员 / 收藏工作室的 stash-box id。"""
    if scope == "studios":
        data = gql("{findStudios(studio_filter:{favorite:true},filter:{per_page:-1})"
                   "{studios{id name stash_ids{endpoint stash_id}}}}")
        rows = ((data.get("findStudios") or {}).get("studios")) or []
    else:
        data = gql("{findPerformers(filter:{per_page:-1})"
                   "{performers{id name stash_ids{endpoint stash_id}}}}")
        rows = ((data.get("findPerformers") or {}).get("performers")) or []
    out = {}
    skipped = []
    for row in rows:
        for sid in row.get("stash_ids") or []:
            ep = (sid.get("endpoint") or "").lower()
            box_id = str(sid.get("stash_id") or "").strip()
            if ep and box_id:
                if not _BOX_UUID_RE.fullmatch(box_id):
                    skipped.append("%s@%s" % (box_id, ep))
                    continue
                bucket = out.setdefault(ep, [])
                if box_id not in bucket:
                    bucket.append(box_id)
    if _linked_ids_warn(scope, skipped):
        _log("warn", "忽略 %d 个非法 stash-box 关联 ID: %s" % (
            len(skipped), ", ".join(skipped[:5])))
    return out


def do_sync_fetch(args, gql=None, http=None, root=None):
    token = _QUERY_ROUND.set(_stats_round_of(args))
    try:
        return _do_sync_fetch(args, gql=gql, http=http, root=root)
    finally:
        _QUERY_ROUND.reset(token)


def _do_sync_fetch(args, gql=None, http=None, root=None):
    mode = str(_arg(args, "syncMode", "incr") or "incr").strip().lower()
    mode = "full" if mode == "full" else "incr"
    window = _arg_int(args, "windowDays", SYNC_WINDOW_DEFAULT, 1, 3650)
    spill = _arg_int(args, "spillDays", SYNC_SPILL_DAYS, 0, 365)
    timeout = _arg_int(args, "timeoutSec", SYNC_BOX_TIMEOUT_HEAVY, 5, 120)
    scope = _norm_scope(_arg(args, "scope", "perf"))
    only = str(_arg(args, "host", "") or "").strip().lower()
    only_ep = str(_arg(args, "endpoint", "") or "").strip().lower()
    wm_override = str(_arg(args, "watermark", "") or "").strip()
    kind = "studios" if scope == "studios" else "performers"
    raw_ids = _arg(args, "performerIds", None)
    target_ids = []
    if scope == "perf" and isinstance(raw_ids, list):
        for item in raw_ids:
            sid = str(item or "").strip()
            if sid and sid not in target_ids:
                target_ids.append(sid)
    partial = bool(target_ids)

    boxes = _stash_boxes(gql)
    linked = {} if partial else _linked_ids(gql, scope)
    floor = (today() - datetime.timedelta(days=window)).isoformat()

    results, skipped_boxes = [], []
    for box in boxes:
        ep = (box.get("endpoint") or "").lower()
        host = host_of_endpoint(ep)
        if only and host != only:
            continue
        if only_ep and not _same_box_endpoint(ep, only_ep):
            continue
        if target_ids:
            box_ids = list(target_ids)
        else:
            box_ids = []
            for linked_ep, linked_ids in linked.items():
                if not _same_box_endpoint(linked_ep, ep):
                    continue
                for linked_id in linked_ids:
                    if linked_id not in box_ids:
                        box_ids.append(linked_id)
        api_key = (box.get("api_key") or "").strip()
        is_tpdb = "theporndb" in host
        if not box_ids or not api_key:
            reason = ("no-favorite-studios" if scope == "studios" else "no-linked-performers") \
                if api_key else "no-api-key"
            skipped_boxes.append({"host": host or ep, "reason": reason})
            continue

        d = _scope_dir(host, scope, root)
        box_mode = mode
        if not partial and box_mode == "incr" and _reconcile_due(d):
            box_mode = "full"
        since = floor
        if box_mode == "incr":
            wm = wm_override if wm_override else _watermark(d)
            if wm:
                try:
                    wm_day = min(datetime.date.fromisoformat(wm[:10]), today())
                    since = max(floor, (wm_day - datetime.timedelta(days=SYNC_BOX_OVERLAP_DAYS)).isoformat())
                except ValueError:
                    since = floor
        known_ids = _known_scene_ids(d) if box_mode == "incr" else set()

        cat_before = _load_catalog(d)
        prev_raw = cat_before.get("linkedIds")
        has_prev = isinstance(prev_raw, list)
        prev_ids = [str(x) for x in prev_raw] if has_prev else []
        current_norm = {str(x).strip().lower() for x in box_ids}
        prev_norm = {x.strip().lower() for x in prev_ids}
        added_ids = [] if partial or not has_prev else [
            x for x in box_ids if str(x).strip().lower() not in prev_norm
        ]
        removed_ids = [] if partial or not has_prev else [
            x for x in prev_ids if x.strip().lower() not in current_norm
        ]

        fetch_http_seconds = 0.0
        fetch_wait_seconds = 0.0

        def fetch_rows(ids_sub, since_value, known, box_is_tpdb, box_api_key, box_ep, box_rpm=None):
            nonlocal fetch_http_seconds, fetch_wait_seconds
            got_scenes, got_seen, got_batches, got_failed = [], set(), 0, None
            got_skipped, got_truncated = [], False
            frame = _source_timing_push()
            try:
                if box_is_tpdb:
                    got_batches = 1
                    try:
                        got_scenes, got_skipped, got_truncated = _tpdb_scenes(
                            box_api_key, kind, ids_sub, since_value, http=http, known_ids=known,
                            rpm=box_rpm, root=root)
                    except Exception as error:  # noqa: BLE001 - 整轮失败要回报，不吞
                        got_failed = str(error)
                else:
                    for i in range(0, len(ids_sub), SYNC_PERF_BATCH):
                        got_batches += 1
                        try:
                            rows = _box_scenes(box_ep, box_api_key, ids_sub[i:i + SYNC_PERF_BATCH], since_value,
                                               timeout, kind=kind, http=http, known_ids=known,
                                               rpm=box_rpm)
                        except Exception as error:  # noqa: BLE001
                            got_failed = str(error)
                            break
                        for sc in rows:
                            sid = str((sc or {}).get("id") or "")
                            if sid and sid not in got_seen:
                                got_seen.add(sid)
                                got_scenes.append(sc)
            finally:
                _source_timing_pop()
                # 只计源站 HTTP 耗时与后端等待（排队/退避），不含入库与本地拼装
                fetch_http_seconds += frame["fetch"]
                fetch_wait_seconds += frame["wait"]
            return got_scenes, got_skipped, got_batches, got_truncated, got_failed

        scenes, skipped_ids, batches, truncated, failed = fetch_rows(
            box_ids, since, known_ids, is_tpdb, api_key, ep,
            box.get("max_requests_per_minute"))
        if failed:
            # 一批失败就整轮作废：宁可这一轮空转，也不写半份数据（水位不动，不会丢）
            results.append({"host": host, "scope": scope, "ok": False, "since": since,
                            "batches": batches, "rows": len(scenes), "error": failed,
                            "syncMode": box_mode,
                            "fetchMs": max(0, int(round(fetch_http_seconds * 1000))),
                            "waitMs": max(0, int(round(fetch_wait_seconds * 1000)))})
            continue

        if added_ids and box_mode == "incr":
            more, more_skipped, more_batches, more_trunc, more_failed = fetch_rows(
                added_ids, floor, None, is_tpdb, api_key, ep,
                box.get("max_requests_per_minute"))
            batches += more_batches
            skipped_ids.extend(more_skipped)
            truncated = truncated or more_trunc
            if more_failed:
                results.append({"host": host, "scope": scope, "ok": False, "since": since,
                                "batches": batches, "rows": len(scenes), "error": more_failed,
                                "syncMode": box_mode,
                                "fetchMs": max(0, int(round(fetch_http_seconds * 1000))),
                                "waitMs": max(0, int(round(fetch_wait_seconds * 1000)))})
                continue
            seen_now = {str(sc.get("id") or "") for sc in scenes}
            for sc in more:
                sid = str((sc or {}).get("id") or "")
                if sid and sid not in seen_now:
                    seen_now.add(sid)
                    scenes.append(sc)

        today_iso = today().isoformat()
        release_days = [str((sc or {}).get("release_date") or "")[:10] for sc in scenes]
        max_date = max((day for day in release_days if day and day <= today_iso), default="")
        extra = {}
        if scope == "studios":
            extra["favSig"] = _fav_sig(box_ids)
            extra["favCount"] = len(box_ids)
        if not partial:
            extra["linkedIds"] = sorted(str(x) for x in box_ids)
        if is_tpdb and truncated:
            extra["truncated"] = True
        out = ingest(host, scenes, mode=box_mode, window=window, spill=spill,
                     sweep=not partial, scope=scope, extra=extra, root=root, partial=partial)
        removed_rows = 0
        if removed_ids:
            keep_ids = set(current_norm)
            if scope == "perf":
                try:
                    keep_ids.update(
                        str(x).strip().lower()
                        for x in _follow_target_ids(_follow_docs(root), ep)
                        if str(x).strip()
                    )
                except Exception:  # noqa: BLE001 - follow meta missing: linked set is enough
                    pass
            cleaned = _drop_removed_actor_scenes(
                host, removed_ids, keep_ids, scope=scope, root=root)
            removed_rows = int(cleaned.get("removed") or 0)
        fetch_ms = max(0, int(round(fetch_http_seconds * 1000)))
        wait_ms = max(0, int(round(fetch_wait_seconds * 1000)))
        row = {"host": host, "scope": scope, "ok": True, "since": since, "batches": batches,
               "rows": len(scenes), "maxDate": max_date, "syncMode": box_mode,
               "partial": partial, "rev": out["rev"], "written": out["written"],
               "skipped": out["skipped"], "dropped": out["dropped"], "pruned": out["pruned"],
               "oversized": out["oversized"], "actorAdded": len(added_ids),
               "actorRemoved": len(removed_ids), "removedRows": removed_rows,
               "totalRows": sum(c.get("rows") or 0 for c in out["chunks"]),
               "fetchMs": fetch_ms, "waitMs": wait_ms}
        if is_tpdb:
            row["via"] = "rest"
            row["skippedIds"] = skipped_ids
            row["truncated"] = truncated
        results.append(row)

    out = {"scope": scope, "syncMode": mode, "windowDays": window, "spillDays": spill,
           "sources": results, "skipped": skipped_boxes}
    if scope == "perf":
        try:
            badge = _follow_handle_sync(
                boxes, results, gql, root, code_dedupe=_code_dedupe_enabled(gql)
            )
            if badge is not None:
                out["badge"] = badge
        except Exception as error:  # noqa: BLE001 - 角标失败不能拖垮整轮刷新
            _log("warn", "关注角标刷新失败: %s" % error)
    return out


def _merge_linked_ids(host, scope, ids, root=None):
    """成功补抓新演员后，把新演员并回 catalog 基线（不改 rev）。"""
    with _SYNC_LOCK:
        d = _scope_dir(host, scope, root)
        cat = _load_catalog(d)
        prev = cat.get("linkedIds")
        prev = [str(x).strip() for x in prev if str(x).strip()] if isinstance(prev, list) else []
        seen = {x.lower() for x in prev}
        for item in ids or []:
            text = str(item or "").strip()
            if text and text.lower() not in seen:
                prev.append(text)
                seen.add(text.lower())
        cat["linkedIds"] = prev
        _write_atomic(_catalog_path(d), _canonical(cat))
        return prev


def do_perf_fill_new(args, gql=None, http=None, root=None):
    """发现页进入时：只给当前源新增的库内演员补一次完整回看窗口旧片。"""
    host = str(args.get("host") or "").strip().lower()
    endpoint = str(args.get("endpoint") or "").strip()
    raw_ids = args.get("performerIds")
    if not host or not endpoint or not isinstance(raw_ids, list):
        return {"updated": False, "added": 0, "skipped": "invalid-args"}
    current = []
    seen = set()
    for item in raw_ids:
        sid = str(item or "").strip()
        if sid and sid.lower() not in seen:
            seen.add(sid.lower())
            current.append(sid)
    if not current:
        return {"updated": False, "added": 0, "skipped": "empty"}
    d = _scope_dir(host, "perf", root)
    cat = _load_catalog(d)
    prev = cat.get("linkedIds")
    if not cat.get("chunks"):
        return {"updated": False, "added": 0, "skipped": "no-baseline"}
    if not isinstance(prev, list):
        linked = _merge_linked_ids(host, "perf", current, root)
        return {
            "updated": False,
            "added": 0,
            "skipped": "baseline-rebuilt",
            "rev": int(cat.get("rev") or 0),
            "linkedCount": len(linked),
        }
    prev_norm = {str(x).strip().lower() for x in prev if str(x).strip()}
    diff = [sid for sid in current if sid.lower() not in prev_norm]
    if not diff:
        return {"updated": False, "added": 0, "rev": int(cat.get("rev") or 0)}
    try:
        window = max(1, min(3650, int(args.get("windowDays") or 30)))
    except (TypeError, ValueError):
        window = 30
    out = do_sync_fetch(
        {
            "syncMode": "full",
            "windowDays": window,
            "scope": "perf",
            "host": host,
            "endpoint": endpoint,
            "performerIds": diff,
        },
        gql=gql,
        http=http,
        root=root,
    )
    ok_rows = [
        row for row in (out.get("sources") or [])
        if isinstance(row, dict) and row.get("ok") and row.get("partial")
    ]
    if not ok_rows:
        return {
            "updated": False,
            "added": 0,
            "skipped": "source-failed",
            "sources": out.get("sources") or [],
            "skippedBoxes": out.get("skipped") or [],
        }
    linked = _merge_linked_ids(host, "perf", diff, root)
    return {
        "updated": True,
        "added": len(diff),
        "rev": int(ok_rows[0].get("rev") or 0),
        "linkedCount": len(linked),
        "sources": out.get("sources") or [],
    }


# ─── 共演名单与演员资料：服务端缓存最多 1024 位，浏览器只读当前 96 位 ─────────
ACTOR_CACHE_CAP = 1024
ACTOR_FRESH_MS = 12 * 3600 * 1000
COSTAR_CAP = 96
COSTAR_MAIN_MIN = 12
COSTAR_FALLBACK_MAX = 24
COSTAR_FALLBACK_PER_SOURCE = 4
COSTAR_BOX_BATCH = 96
_ACTOR_LOCK = threading.RLock()


def _actor_cache_path(host, root=None):
    d = plugin_data_dir(root)
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, "actor-cache-%s.json" % _safe_host(host))


def _actor_cache_load(host, root=None):
    p = _actor_cache_path(host, root)
    try:
        with open(p, "r", encoding="utf-8") as f:
            doc = json.load(f)
        if not isinstance(doc, dict) or not isinstance(doc.get("actors"), dict):
            return {"fm": 1, "host": host, "updatedAt": 0, "actors": {}}
        return {
            "fm": 1,
            "host": host,
            "updatedAt": int(doc.get("updatedAt") or 0),
            "actors": doc.get("actors") if isinstance(doc.get("actors"), dict) else {},
        }
    except (OSError, ValueError):
        return {"fm": 1, "host": host, "updatedAt": 0, "actors": {}}


def _actor_cache_save(host, cache, root=None):
    doc = {
        "fm": 1,
        "host": host,
        "updatedAt": int(time.time() * 1000),
        "actors": cache.get("actors") or {},
    }
    _write_atomic(_actor_cache_path(host, root), _canonical(doc))


def _valid_genders(raw):
    values = {"FEMALE", "MALE", "TRANSGENDER_FEMALE", "TRANSGENDER_MALE", "NON_BINARY"}
    out = []
    for item in raw if isinstance(raw, list) else []:
        value = str(item or "").strip().upper()
        if value in values and value not in out:
            out.append(value)
    return out or ["FEMALE", "TRANSGENDER_FEMALE"]


def _mirror_scene_items(host, root=None):
    """把镜像块还原成共演计算需要的场景（演员 id/名字/性别 + 基础字段）。"""
    d = _scope_dir(host, "perf", root)
    cat = _load_catalog(d)
    scenes = []
    seen = set()
    for meta in cat.get("chunks") or []:
        key = str((meta or {}).get("key") or "")
        if not key:
            continue
        ch = _read_chunk(d, key)
        if not isinstance(ch, dict):
            continue
        pidx = ch.get("perfIndex") or {}
        for raw in ch.get("scenes") or []:
            sid = str(raw.get("id") or "").strip()
            if not sid or sid.lower() in seen:
                continue
            seen.add(sid.lower())
            performers = []
            for pid in raw.get("performers") or []:
                key_pid = str(pid or "").strip()
                if not key_pid:
                    continue
                rec = pidx.get(key_pid) or pidx.get(key_pid.lower()) or {}
                performers.append({
                    "id": key_pid.lower(),
                    "name": str(rec.get("n") or ""),
                    "gender": str(rec.get("g") or "").upper(),
                })
            studio = raw.get("studio")
            studio_name = studio.get("name") if isinstance(studio, dict) else str(studio or "")
            scenes.append({
                "id": sid,
                "release_date": str(raw.get("release_date") or ""),
                "code": _norm_code_key(raw.get("code")),
                "studio": studio_name or "",
                "performers": performers,
            })
    return scenes, cat


def _add_days(day, delta):
    return (datetime.date.fromisoformat(day) + datetime.timedelta(days=delta)).isoformat()


def _co_star_gender_ok(gender, allowed):
    if not allowed:
        return True
    value = str(gender or "").strip().upper()
    if value == "":
        return True
    return value in allowed


def _scene_gender_ok(performers, allowed, allow_unknown):
    if not allowed:
        return True
    if not performers:
        return True
    for performer in performers:
        value = str((performer or {}).get("gender") or "").upper()
        if value == "" and allow_unknown:
            return True
        if value in allowed:
            return True
    return False


def _co_star_sort_name(value):
    return unicodedata.normalize("NFKC", str(value or "")).casefold()


def _build_co_star_rows(items, anchor_ids, followed_ids, ignored_pid, genders, preview_counted, today_iso):
    """服务端权威共演统计，返回最多 96 位（按默认排名顺序）。"""
    acc = {}
    for item in items:
        date = item.get("release_date") or ""
        if not preview_counted and date and date > today_iso:
            continue
        performers = item.get("performers") or []
        if not performers:
            continue
        anchors = [
            p for p in performers
            if p.get("id") and p["id"] in anchor_ids and not ignored_pid(p["id"])
        ]
        if not anchors:
            continue
        lib_n = len(anchors)
        followed_here = any(a["id"] in followed_ids for a in anchors)
        for performer in performers:
            pid = str(performer.get("id") or "").lower()
            if not pid or pid in anchor_ids:
                continue
            if ignored_pid(pid):
                continue
            if not _co_star_gender_ok(performer.get("gender"), genders):
                continue
            entry = acc.get(pid)
            if entry is None:
                entry = {
                    "id": pid,
                    "name": performer.get("name") or "",
                    "gender": str(performer.get("gender") or "").upper(),
                    "count": 0,
                    "newest": "",
                    "coWith": {},
                    "followScenes": 0,
                    "strongScenes": 0,
                    "weakScenes": 0,
                    "weakSmallScenes": 0,
                    "multiScenes": 0,
                    "fallback": False,
                }
                acc[pid] = entry
            entry["count"] += 1
            if date > entry["newest"]:
                entry["newest"] = date
            if lib_n >= 2:
                entry["multiScenes"] += 1
                if lib_n <= 3:
                    entry["strongScenes"] += 1
            else:
                entry["weakScenes"] += 1
                if len(performers) <= 3:
                    entry["weakSmallScenes"] += 1
            if followed_here:
                entry["followScenes"] += 1
            for anchor in anchors:
                aid = anchor["id"]
                slot = entry["coWith"].get(aid)
                if slot is None:
                    entry["coWith"][aid] = {
                        "id": aid,
                        "name": anchor.get("name") or "",
                        "count": 1,
                        "followed": aid in followed_ids,
                    }
                else:
                    slot["count"] += 1

    all_rows = list(acc.values())
    for row in all_rows:
        row["coWith"] = sorted(
            row["coWith"].values(),
            key=lambda a: (
                -int(a.get("count") or 0),
                -int(bool(a.get("followed"))),
                _co_star_sort_name(a.get("name")),
            ),
        )
        row["fallback"] = row.get("followScenes", 0) == 0 and row.get("multiScenes", 0) == 0

    def date_ord(value):
        digits = re.sub(r"\D", "", str(value or ""))
        return int(digits[:8] or 0)

    main = [r for r in all_rows if not r.get("fallback")]
    # 同分桶按 newest desc + name asc；日期降序取负的 YYYYMMDD。
    main.sort(key=lambda r: (
        -int(r.get("followScenes") or 0),
        -int(r.get("strongScenes") or 0),
        -int(r.get("count") or 0),
        -date_ord(r.get("newest")),
        _co_star_sort_name(r.get("name")),
    ))

    out = list(main)
    if len(out) < COSTAR_MAIN_MIN:
        used = {}
        fallback = [r for r in all_rows if r.get("fallback")]
        fallback.sort(key=lambda r: (
            -int(r.get("weakSmallScenes") or 0),
            -int(r.get("weakScenes") or 0),
            -int(r.get("count") or 0),
            -date_ord(r.get("newest")),
            _co_star_sort_name(r.get("name")),
        ))
        room = COSTAR_FALLBACK_MAX - len(out)
        for row in fallback:
            if room <= 0:
                break
            source = (row.get("coWith") or [{}])[0].get("id") or ""
            if source and used.get(source, 0) >= COSTAR_FALLBACK_PER_SOURCE:
                continue
            if source:
                used[source] = used.get(source, 0) + 1
            out.append(row)
            room -= 1
    return out[:COSTAR_CAP]


def _box_performer_profiles(endpoint, api_key, ids, timeout=SYNC_BOX_TIMEOUT_HEAVY, tries=3,
                            http=None, rpm=None):
    """批量查演员资料（全部头像 URL / 别名 / 生日 / 国籍）；只按 96 位一批。"""
    ids = [str(x or "").strip() for x in ids if str(x or "").strip()]
    if not ids:
        return {}
    fields = ("id name aliases gender birth_date country images{url}")
    parts = []
    for idx, pid in enumerate(ids):
        parts.append("p%d:findPerformer(id:%s){%s}" % (idx, json.dumps(pid), fields))
    query = "query{" + " ".join(parts) + "}"
    data, _, _, _ = _box_request_raw(
        endpoint, api_key, query, {}, timeout, rpm=rpm, tries=tries, http=http,
        validator=_unwrap,
    )
    out = {}
    for idx, pid in enumerate(ids):
        key = "p%d" % idx
        if key not in data:
            continue
        row = data.get(key)
        if row is None:
            out[pid.lower()] = None
            continue
        if not isinstance(row, dict):
            continue
        images = []
        for img in row.get("images") or []:
            if isinstance(img, dict) and img.get("url"):
                url = str(img["url"]).strip()
                if url and url not in images:
                    images.append(url)
        image = images[0] if images else ""
        aliases = [str(a) for a in (row.get("aliases") or []) if str(a).strip()]
        out[pid.lower()] = {
            "image": image,
            "images": images,
            "aliases": aliases,
            "birthdate": str(row.get("birth_date") or ""),
            "country": str(row.get("country") or ""),
        }
    return out


def _actor_profile_images(rec):
    """演员缓存里的头像 URL 列表（兼容只有单图 image 的旧记录）。"""
    out = []
    raw = rec.get("images") if isinstance(rec, dict) else None
    if isinstance(raw, list):
        for url in raw:
            value = str(url or "").strip()
            if value and value not in out:
                out.append(value)
    image = str(rec.get("image") or "").strip() if isinstance(rec, dict) else ""
    if image and image not in out:
        out.insert(0, image)
    return out


def _costar_entry_ver(entry):
    body = {k: entry.get(k) for k in (
        "id", "name", "gender", "count", "newest", "coWith", "followScenes",
        "strongScenes", "weakScenes", "weakSmallScenes", "multiScenes",
        "fallback", "image", "images", "aliases", "birthdate", "country",
    )}
    return hashlib.sha256(_canonical(body).encode("utf-8")).hexdigest()[:16]


def _costar_box_for_host(gql, host, endpoint):
    if gql is None:
        return None
    try:
        boxes = _stash_boxes(gql)
    except Exception:  # noqa: BLE001
        return None
    wanted = endpoint or ("https://%s/graphql" % host)
    for row in boxes:
        if not isinstance(row, dict):
            continue
        ep = str(row.get("endpoint") or "")
        if ep and (_same_box_endpoint(ep, wanted) or _same_box_endpoint(ep, host)):
            return row
    return None


@_serialized(_ACTOR_LOCK, "actors")
def do_costars_sync(args, gql=None, http=None, root=None):
    """浏览器通知核对：返回当前固定前 96 位的变化块；资料缓存最多 1024 位。"""
    host = str(args.get("host") or "").strip().lower()
    if not host:
        return {"ok": False, "error": "host required"}
    endpoint = str(args.get("endpoint") or "").strip()
    force = args.get("force") is True
    known = args.get("known") if isinstance(args.get("known"), dict) else {}
    ranks_hash = str(args.get("ranksHash") or "")
    now = int(time.time() * 1000)

    scenes, cat = _mirror_scene_items(host, root)
    if not isinstance(cat.get("chunks"), list) or not cat.get("chunks"):
        return {"ok": False, "error": "镜像尚未就绪", "retryable": True}
    degraded = []
    profile_ms = None
    profile_ok = True
    linked_raw = cat.get("linkedIds") if isinstance(cat.get("linkedIds"), list) else []
    linked_ids = {str(x).strip().lower() for x in linked_raw if str(x or "").strip()}
    if gql is not None:
        try:
            live_linked = _linked_ids(gql, "perf")
            live_ids = set()
            for ep, ids in live_linked.items():
                if ep and (_same_box_endpoint(ep, endpoint) or _same_box_endpoint(ep, host)):
                    live_ids.update(str(x).strip().lower() for x in ids if str(x or "").strip())
            linked_ids = live_ids
        except Exception:  # noqa: BLE001 - 实时读库失败时退回镜像基线
            if "linked" not in degraded:
                degraded.append("linked")
    follow_doc = meta_load("follow", root).get("data") or {}
    follow_rows = follow_doc.get("performers") if isinstance(follow_doc, dict) else {}
    followed_ids = set()
    if isinstance(follow_rows, dict):
        for rec in follow_rows.values():
            if not isinstance(rec, dict):
                continue
            ep = str(rec.get("endpoint") or "")
            sid = str(rec.get("stashId") or rec.get("stash_id") or "").strip().lower()
            if sid and ep and (_same_box_endpoint(ep, endpoint) or _same_box_endpoint(ep, host)):
                followed_ids.add(sid)
    ignore_doc = meta_load("ignore", root).get("data") or {}
    if not isinstance(ignore_doc, dict):
        ignore_doc = {}
    ignored_scene_index = _source_key_index(ignore_doc.get("scenes") or {})
    ignored_pid_index = _source_key_index(ignore_doc.get("performers") or {})

    def ignored_pid(pid):
        return _source_key_matches(ignored_pid_index, endpoint or host, pid)

    followed_ids = {pid for pid in followed_ids if not ignored_pid(pid)}
    anchor_ids = set(linked_ids) | set(followed_ids)
    # 已忽略的库内演员不能当锚点：先从锚点集合里去掉
    anchor_ids = {pid for pid in anchor_ids if not ignored_pid(pid)}

    prefs_doc = meta_load("prefs", root).get("data") or {}
    prefs = prefs_doc.get("prefs") if isinstance(prefs_doc, dict) else {}
    if not isinstance(prefs, dict):
        prefs = {}
    try:
        raw_days = prefs.get("recentDays", 30)
        if raw_days is None or raw_days == "":
            days = 30
        else:
            days = int(raw_days)
            days = 0 if days <= 0 else max(1, min(3650, days))
    except (TypeError, ValueError):
        days = 30
    preview_counted = bool(prefs.get("notifyPreviewScenes"))
    gender_doc = meta_load("gender", root).get("data") or {}
    genders = _valid_genders(gender_doc.get("filter") if isinstance(gender_doc, dict) else None)

    code_dedupe = False
    if gql is None:
        degraded.append("settings")
    else:
        try:
            cfg = gql("query{configuration{plugins}}")
            raw_cfg = (((cfg or {}).get("configuration") or {}).get("plugins") or {}).get(PLUGIN_ID) or {}
            code_dedupe = _plugin_bool(raw_cfg.get("codeDedupe"))
        except Exception:  # noqa: BLE001
            degraded.append("settings")
    owned_scan = _follow_owned_scan(gql, code_dedupe) if gql is not None else None
    if owned_scan is None:
        degraded.append("owned")
    owned_index = _source_key_index((owned_scan or {}).get("keys") or [])
    owned_codes = set((owned_scan or {}).get("codes") or []) if code_dedupe else set()

    today_iso = today().isoformat()
    since = _add_days(today_iso, -days) if days > 0 else None
    allow_unknown = "theporndb" in host
    filtered = []
    seen_codes = set()
    for item in scenes:
        date = item.get("release_date") or ""
        if since is not None and date and date < since:
            continue
        if not _scene_gender_ok(item.get("performers") or [], genders, allow_unknown):
            continue
        sid = str(item.get("id") or "")
        if _source_key_matches(owned_index, endpoint or host, sid):
            continue
        if _source_key_matches(ignored_scene_index, endpoint or host, sid):
            continue
        if code_dedupe:
            code = item.get("code") or ""
            if code:
                if code in seen_codes or code in owned_codes:
                    continue
                seen_codes.add(code)
        filtered.append(item)

    rows = _build_co_star_rows(
        filtered, anchor_ids, followed_ids, ignored_pid, genders, preview_counted, today_iso
    )

    cache = _actor_cache_load(host, root)
    actors = cache.get("actors") or {}
    ranks = [str(row.get("id") or "").lower() for row in rows]
    for pid in ranks:
        if pid in actors and isinstance(actors[pid], dict):
            actors[pid]["used"] = now

    need_fetch = []
    for pid in ranks:
        rec = actors.get(pid)
        if force or not isinstance(rec, dict) or int(rec.get("at") or 0) <= 0 \
                or now - int(rec.get("at") or 0) > ACTOR_FRESH_MS \
                or not isinstance(rec.get("images"), list):
            if pid not in need_fetch:
                need_fetch.append(pid)

    if need_fetch:
        box = None if "theporndb" in host else _costar_box_for_host(gql, host, endpoint)
        if "theporndb" in host:
            for pid in need_fetch:
                prev = actors.get(pid) if isinstance(actors.get(pid), dict) else {}
                prev_images = _actor_profile_images(prev)
                actors[pid] = {
                    "image": prev_images[0] if prev_images else "",
                    "images": prev_images,
                    "aliases": list(prev.get("aliases") or []),
                    "birthdate": str(prev.get("birthdate") or ""),
                    "country": str(prev.get("country") or ""),
                    "at": now,
                    "used": now,
                }
        elif box is None:
            if "box" not in degraded:
                degraded.append("box")
        else:
            fetched = {}
            fetch_ok = True
            started = time.perf_counter()
            try:
                for start in range(0, len(need_fetch), COSTAR_BOX_BATCH):
                    batch = need_fetch[start:start + COSTAR_BOX_BATCH]
                    fetched.update(_box_performer_profiles(
                        box.get("endpoint"), box.get("api_key") or "", batch,
                        timeout=SYNC_BOX_TIMEOUT_HEAVY, http=http,
                        rpm=box.get("max_requests_per_minute"),
                    ))
            except Exception:  # noqa: BLE001 - 单次资料失败不阻断榜单
                fetch_ok = False
                degraded.append("profiles")
            finally:
                profile_ms = max(0, int(round((time.perf_counter() - started) * 1000)))
                profile_ok = fetch_ok
            if fetch_ok:
                for pid in need_fetch:
                    prev = actors.get(pid) if isinstance(actors.get(pid), dict) else {}
                    if pid not in fetched:
                        if "profiles-partial" not in degraded:
                            degraded.append("profiles-partial")
                        continue
                    got = fetched.get(pid)
                    if isinstance(got, dict):
                        images = _actor_profile_images(got)
                        if not images:
                            images = _actor_profile_images(prev)
                        actors[pid] = {
                            "image": images[0] if images else "",
                            "images": images,
                            "aliases": got.get("aliases") if got.get("aliases") else list(prev.get("aliases") or []),
                            "birthdate": got.get("birthdate") or str(prev.get("birthdate") or ""),
                            "country": got.get("country") or str(prev.get("country") or ""),
                            "at": now,
                            "used": now,
                        }
                    else:
                        # 源站返回 null（演员已删/查无此人）：保留旧字段，但记一次已查
                        prev_images = _actor_profile_images(prev)
                        actors[pid] = {
                            "image": prev_images[0] if prev_images else "",
                            "images": prev_images,
                            "aliases": list(prev.get("aliases") or []),
                            "birthdate": str(prev.get("birthdate") or ""),
                            "country": str(prev.get("country") or ""),
                            "at": now,
                            "used": now,
                        }

    # 单源上限 1024：最近最少使用的先淘汰
    if len(actors) > ACTOR_CACHE_CAP:
        ordered = sorted(
            actors.items(),
            key=lambda pair: (
                int((pair[1] or {}).get("used") or 0),
                int((pair[1] or {}).get("at") or 0),
                str(pair[0]),
            ),
        )
        for pid, _rec in ordered[:len(actors) - ACTOR_CACHE_CAP]:
            actors.pop(pid, None)
    cache["actors"] = actors
    _actor_cache_save(host, cache, root)

    entries = []
    entry_by_id = {}
    for row in rows:
        pid = str(row.get("id") or "").lower()
        prof = actors.get(pid) if isinstance(actors.get(pid), dict) else {}
        prof_images = _actor_profile_images(prof)
        entry = dict(row)
        entry["image"] = prof_images[0] if prof_images else ""
        entry["images"] = prof_images
        entry["aliases"] = list(prof.get("aliases") or [])
        entry["birthdate"] = str(prof.get("birthdate") or "")
        entry["country"] = str(prof.get("country") or "")
        entry["ver"] = _costar_entry_ver(entry)
        entries.append(entry)
        entry_by_id[pid] = entry

    changed = []
    for pid in ranks:
        entry = entry_by_id.get(pid)
        if entry is None:
            continue
        if str(known.get(pid) or "") != entry["ver"]:
            changed.append(entry)
    removed = [str(pid) for pid in known.keys() if str(pid) not in entry_by_id]
    new_hash = _fnv32("|".join(ranks))
    out = {
        "host": host,
        "rev": int(cat.get("rev") or 0),
        "at": now,
        "changed": changed,
        "removed": removed,
        "ranksHash": new_hash,
    }
    if degraded:
        out["degraded"] = list(dict.fromkeys(degraded))
    if profile_ms is not None:
        out["profileMs"] = profile_ms
        out["profileOk"] = profile_ok
    if new_hash != ranks_hash:
        out["ranks"] = ranks
    return out


# ─── 关注轮询：后台驱动 + 跨设备共享角标 ────────────────────────────────────
# 浏览器不再各自轮询/各算一份。后端 worker 每 6 小时到点补一轮源站数据；
# 任意一次手动刷新 / 静默后台更新（sync_fetch，perf）都会重置计时并落盘最新角标。
# 所有设备打开页面只读同一份 follow-badge.json，因此数字一致且无需等待浏览器节流。
FOLLOW_POLL_MS = 6 * 3600 * 1000
FOLLOW_RECONCILE_MS = 7 * 24 * 3600 * 1000
FOLLOW_RETRY_MS = 5 * 60 * 1000
FOLLOW_BADGE_FILE = "follow-badge.json"
FOLLOW_POLL_STATE_FILE = "follow-poll.json"
FOLLOW_OWNED_FILE = "follow-owned.json"
FOLLOW_WORKER_LOCK = "follow-worker"
FOLLOW_IDLE_SLEEP_S = 60
FOLLOW_WORKER_LOG_MAX = 256 * 1024
_FOLLOW_LOCK = threading.RLock()


def _follow_now_ms():
    return int(time.time() * 1000)


def _follow_data_file(name, root=None):
    d = plugin_data_dir(root)
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, name)


def _follow_read_json(path):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def follow_empty_badge():
    return {
        "version": 1,
        "unread": 0,
        "lastAt": 0,
        "nextAt": 0,
        "genAt": 0,
        "host": "",
        "endpoint": "",
        "source": "",
        "signature": "",
        "updatedAt": 0,
        "lastMs": 0,
        "lastOk": False,
        "lastPollAt": 0,
    }


def follow_normalize_badge(raw):
    out = follow_empty_badge()
    if not isinstance(raw, dict):
        return out
    for key in ("unread", "lastAt", "nextAt", "genAt", "updatedAt", "lastMs", "lastPollAt"):
        try:
            value = int(raw.get(key) or 0)
        except (TypeError, ValueError):
            value = 0
        out[key] = max(0, value)
    out["lastOk"] = bool(raw.get("lastOk"))
    for key in ("host", "endpoint", "source", "signature"):
        value = raw.get(key)
        out[key] = value if isinstance(value, str) else ""
    return out


def follow_badge_load(root=None):
    return follow_normalize_badge(
        _follow_read_json(_follow_data_file(FOLLOW_BADGE_FILE, root))
    )


def _follow_public_badge(state):
    out = follow_normalize_badge(state)
    last_at = out["lastAt"]
    out["nextAt"] = last_at + FOLLOW_POLL_MS if last_at > 0 else 0
    return {
        "unread": out["unread"],
        "lastAt": out["lastAt"],
        "nextAt": out["nextAt"],
        "genAt": out["genAt"],
        "host": out["host"],
        "endpoint": out["endpoint"],
        "updatedAt": out["updatedAt"],
        "lastMs": out["lastMs"],
        "lastOk": out["lastOk"],
        "lastPollAt": out["lastPollAt"],
    }


def _follow_badge_save(state, root=None):
    out = follow_normalize_badge(state)
    if out["lastAt"] > 0:
        out["nextAt"] = out["lastAt"] + FOLLOW_POLL_MS
    _write_atomic(
        _follow_data_file(FOLLOW_BADGE_FILE, root),
        _canonical(out),
    )
    return out


@_serialized(_FOLLOW_LOCK, "follow")
def _follow_record_poll_timing(ms, ok, root=None, at=None):
    """把 worker 最近一轮真实轮询耗时写进共享角标，供设置页网络状态读取。"""
    state = follow_badge_load(root)
    state["lastMs"] = max(0, int(round(ms)))
    state["lastOk"] = bool(ok)
    state["lastPollAt"] = int(_follow_now_ms() if at is None else at)
    return _follow_badge_save(state, root)


def _plugin_bool(value):
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value)
    return str(value or "").strip().lower() in ("1", "true", "on", "yes")


def _code_dedupe_enabled(gql):
    """读取插件 yml 的「按番号判定去重」；读不到按关闭处理。"""
    if gql is None:
        return False
    try:
        data = gql("query{configuration{plugins}}")
        raw = (((data or {}).get("configuration") or {}).get("plugins") or {}).get(PLUGIN_ID) or {}
        return _plugin_bool(raw.get("codeDedupe"))
    except Exception:  # noqa: BLE001 - 旧版 Stash / 查询异常：保持默认关闭
        return False


def _norm_code_key(code):
    return str(code or "").strip().lower()


def _follow_owned_load(root=None):
    raw = _follow_read_json(_follow_data_file(FOLLOW_OWNED_FILE, root))
    if not isinstance(raw, dict):
        return {"host": "", "endpoint": "", "keys": [], "codes": [], "codeDedupe": False, "at": 0}
    keys = raw.get("keys")
    keys = [str(x).lower() for x in keys] if isinstance(keys, list) else []
    codes = raw.get("codes")
    codes = [_norm_code_key(x) for x in codes if _norm_code_key(x)] if isinstance(codes, list) else []
    try:
        at = int(raw.get("at") or 0)
    except (TypeError, ValueError):
        at = 0
    return {
        "host": str(raw.get("host") or ""),
        "endpoint": str(raw.get("endpoint") or ""),
        "keys": keys,
        "codes": codes,
        "codeDedupe": bool(raw.get("codeDedupe")),
        "at": at,
    }


@_serialized(_FOLLOW_LOCK, "follow")
def _follow_owned_save(host, endpoint, keys, root=None, now_ms=None, codes=None, code_dedupe=False):
    row = {
        "host": str(host or ""),
        "endpoint": str(endpoint or "").lower(),
        "keys": sorted({str(k).lower() for k in keys if str(k)}),
        "codes": sorted({_norm_code_key(c) for c in (codes or []) if _norm_code_key(c)}),
        "codeDedupe": bool(code_dedupe),
        "at": _follow_now_ms() if now_ms is None else int(now_ms),
    }
    _write_atomic(
        _follow_data_file(FOLLOW_OWNED_FILE, root),
        _canonical(row),
    )
    return row


def _follow_owned_scan(gql, code_dedupe=False):
    """从本地 Stash 读已入库键；关番号去重时不查全库番号。读不到返回 None。"""
    if gql is None:
        return None
    fields = "stash_ids{endpoint stash_id}"
    if code_dedupe:
        fields = "code " + fields
    try:
        data = gql(
            "query{findScenes(scene_filter:{stash_id_endpoint:{modifier:NOT_NULL}},"
            "filter:{per_page:-1}){scenes{%s}}}" % fields
        )
    except Exception:  # noqa: BLE001 - 查询失败按降级处理
        return None
    rows = ((data or {}).get("findScenes") or {}).get("scenes") or []
    keys = []
    codes = []
    for scene in rows:
        if code_dedupe:
            code = _norm_code_key((scene or {}).get("code"))
            if code:
                codes.append(code)
        for link in (scene or {}).get("stash_ids") or []:
            ep = str((link or {}).get("endpoint") or "").strip()
            sid = str((link or {}).get("stash_id") or "").strip()
            if ep and sid:
                keys.append(("%s:%s" % (ep.lower(), sid.lower())))
    return {"keys": keys, "codes": codes, "codeDedupe": bool(code_dedupe)}


def _follow_poll_state_load(root=None):
    raw = _follow_read_json(_follow_data_file(FOLLOW_POLL_STATE_FILE, root))
    if not isinstance(raw, dict):
        return {"host": "", "endpoint": "", "watermark": "", "fullAt": 0, "at": 0}
    try:
        full_at = int(raw.get("fullAt") or 0)
    except (TypeError, ValueError):
        full_at = 0
    try:
        at = int(raw.get("at") or 0)
    except (TypeError, ValueError):
        at = 0
    return {
        "host": str(raw.get("host") or ""),
        "endpoint": str(raw.get("endpoint") or "").lower(),
        "watermark": str(raw.get("watermark") or ""),
        "fullAt": max(0, full_at),
        "at": max(0, at),
    }


@_serialized(_FOLLOW_LOCK, "follow")
def _follow_poll_state_save(host, endpoint, watermark, full_at, root=None, now_ms=None):
    row = {
        "host": str(host or ""),
        "endpoint": str(endpoint or "").lower(),
        "watermark": str(watermark or ""),
        "fullAt": max(0, int(full_at or 0)),
        "at": int(_follow_now_ms() if now_ms is None else now_ms),
    }
    _write_atomic(_follow_data_file(FOLLOW_POLL_STATE_FILE, root), _canonical(row))
    return row


def _follow_docs(root=None):
    return {name: meta_load(name, root) for name in ("follow", "ignore", "read", "prefs")}


def _follow_prefs(docs):
    raw = docs["prefs"].get("data")
    fields = raw.get("prefs") if isinstance(raw, dict) and isinstance(raw.get("prefs"), dict) else raw
    if not isinstance(fields, dict):
        fields = {}
    source = str(fields.get("source") or "").strip()
    days_raw = fields.get("recentDays", fields.get("lookbackDays"))
    if days_raw is None or days_raw == "":
        days = SYNC_WINDOW_DEFAULT
    else:
        try:
            days = int(float(days_raw))
        except (TypeError, ValueError):
            days = SYNC_WINDOW_DEFAULT
        if days <= 0:
            days = 0
        else:
            days = min(3650, max(1, days))
    return {
        "source": source,
        "windowDays": days,
        "previewCounted": fields.get("notifyPreviewScenes") is True,
    }


def _follow_boxes(raw_boxes):
    out = []
    for raw in raw_boxes or []:
        endpoint = str((raw or {}).get("endpoint") or "").strip()
        if not endpoint:
            continue
        host = host_of_endpoint(endpoint.lower())
        out.append({
            "host": host,
            "endpoint": endpoint,
            "name": str((raw or {}).get("name") or host),
        })
    return out


def _follow_query_boxes(gql):
    if gql is None:
        return []
    return _follow_boxes(_stash_boxes(gql))


def _follow_pick_box(boxes, wanted):
    wanted = str(wanted or "").strip().lower()
    if not boxes:
        return None
    if not wanted:
        return boxes[0]
    for box in boxes:
        if box["endpoint"].lower() == wanted:
            return box
    for box in boxes:
        if _same_box_endpoint(box["endpoint"], wanted):
            return box
    return None


def _follow_signature(box, docs, root=None):
    host = box["host"]
    cat = _load_catalog(_scope_dir(host, "perf", root))
    owned = _follow_owned_load(root)
    body = {
        "host": host,
        "endpoint": box["endpoint"].lower(),
        "follow": docs["follow"].get("rev"),
        "ignore": docs["ignore"].get("rev"),
        "read": docs["read"].get("rev"),
        "prefs": docs["prefs"].get("rev"),
        "catalog": [cat.get("rev"), cat.get("generatedAt")],
        "owned": [owned.get("at"), owned.get("host"), len(owned.get("keys") or []),
                  len(owned.get("codes") or []), bool(owned.get("codeDedupe"))],
    }
    return hashlib.sha1(_canonical(body).encode("utf-8")).hexdigest()


def _follow_target_ids(docs, endpoint):
    """选中源下需要查询源站的关注演员 id（已排除忽略演员组）。"""
    endpoint = str(endpoint or "").lower()
    follow_data = docs["follow"].get("data")
    follow_rows = follow_data.get("performers") if isinstance(follow_data, dict) else {}
    if not isinstance(follow_rows, dict):
        return []
    ignore_data = docs["ignore"].get("data")
    ignore_data = ignore_data if isinstance(ignore_data, dict) else {}
    ignored_perf = _source_key_index(ignore_data.get("performers") or {})
    out = []
    for rec in follow_rows.values():
        if not isinstance(rec, dict):
            continue
        rec_ep = str(rec.get("endpoint") or "").lower()
        stash_id = str(rec.get("stashId") or rec.get("stash_id") or "").strip()
        if not stash_id or (rec_ep and not _same_box_endpoint(rec_ep, endpoint)):
            continue
        if _source_key_matches(ignored_perf, rec_ep, stash_id) or _source_key_matches(
            ignored_perf, endpoint, stash_id
        ):
            continue
        if stash_id not in out:
            out.append(stash_id)
    return out


def _follow_compute_unread(box, docs, root=None, owned_keys=None, today_iso=None, now_ms=None,
                           owned_codes=None):
    """按前端 groupFollowedScenes / totalUnread 同口径计算共享角标。"""
    endpoint = box["endpoint"].lower()
    host = box["host"]
    prefs = _follow_prefs(docs)
    followed = [sid.lower() for sid in _follow_target_ids(docs, endpoint)]
    ignore_data = docs["ignore"].get("data")
    ignore_data = ignore_data if isinstance(ignore_data, dict) else {}
    ignored_scene = {str(k).lower() for k in (ignore_data.get("scenes") or {})}

    cat = _load_catalog(_scope_dir(host, "perf", root))
    gen_at = int(cat.get("generatedAt") or 0) * 1000
    if not followed or not cat.get("chunks"):
        return 0, gen_at

    read_marks, _ = _split_read_data(docs["read"].get("data"))
    read_keys = _source_key_index(read_marks or {})
    ignored_scene_idx = _source_key_index(ignored_scene)
    owned = {str(k).lower() for k in (owned_keys or [])}
    owned_idx = _source_key_index(owned)
    owned_codes = {_norm_code_key(c) for c in (owned_codes or []) if _norm_code_key(c)}
    day = today_iso or today().isoformat()
    window_days = prefs["windowDays"]
    start = None
    if window_days > 0:
        try:
            d = datetime.date.fromisoformat(day)
            start = (d - datetime.timedelta(days=window_days)).isoformat()
        except ValueError:
            start = None

    scenes = []
    seen = set()
    scope_dir = _scope_dir(host, "perf", root)
    for meta in cat.get("chunks") or []:
        key = (meta or {}).get("key")
        if not key:
            continue
        ch = _read_chunk(scope_dir, key) or {}
        for sc in ch.get("scenes") or []:
            sid = str((sc or {}).get("id") or "")
            if not sid or sid in seen:
                continue
            seen.add(sid)
            if _source_key_matches(ignored_scene_idx, endpoint, sid) or _source_key_matches(
                owned_idx, endpoint, sid
            ):
                continue
            if owned_codes and _norm_code_key((sc or {}).get("code")) in owned_codes:
                continue
            release_date = str((sc or {}).get("release_date") or "")
            if release_date:
                if release_date > day and not prefs["previewCounted"]:
                    continue
                if start is not None and release_date < start:
                    continue
            perfs = {str(p).lower() for p in ((sc or {}).get("performers") or []) if str(p)}
            scenes.append((sid.lower(), perfs))

    unread = 0
    for stash_id in followed:
        for sid, perfs in scenes:
            if stash_id not in perfs:
                continue
            if _source_key_matches(read_keys, endpoint, sid):
                continue
            unread += 1
    return unread, gen_at


@_serialized(_FOLLOW_LOCK, "follow")
def _follow_recompute(box, docs, root=None, owned_keys=None, reset_timer=False,
                      source="", now_ms=None, owned_codes=None):
    now = _follow_now_ms() if now_ms is None else int(now_ms)
    prev = follow_badge_load(root)
    unread, gen_at = _follow_compute_unread(
        box, docs, root, owned_keys, now_ms=now, owned_codes=owned_codes
    )
    same_source = (
        str(prev.get("host") or "").lower() == str(box["host"]).lower()
        and str(prev.get("endpoint") or "").lower() == str(box["endpoint"]).lower()
    )
    last_at = prev.get("lastAt") or 0
    if reset_timer:
        last_at = now
    elif not same_source:
        last_at = 0
    state = {
        "version": 1,
        "unread": unread,
        "lastAt": int(last_at),
        "genAt": gen_at if gen_at > 0 else int(prev.get("genAt") or 0),
        "host": box["host"],
        "endpoint": box["endpoint"],
        "source": source,
        "signature": _follow_signature(box, docs, root),
        "updatedAt": now,
        "lastMs": int(prev.get("lastMs") or 0),
        "lastOk": bool(prev.get("lastOk")),
        "lastPollAt": int(prev.get("lastPollAt") or 0),
    }
    return _follow_badge_save(state, root)


def _follow_handle_sync(raw_boxes, results, gql, root=None, code_dedupe=None):
    """sync_fetch（perf）成功：选中源刷新成功就重算并重置 6 小时计时。"""
    boxes = _follow_boxes(raw_boxes)
    if not boxes:
        return None
    docs = _follow_docs(root)
    box = _follow_pick_box(boxes, _follow_prefs(docs)["source"])
    if box is None:
        return None
    ok_host = any(
        isinstance(r, dict) and r.get("ok") and r.get("host") == box["host"]
        and r.get("scope") == "perf"
        for r in (results or [])
    )
    if not ok_host:
        return None
    now = _follow_now_ms()
    if code_dedupe is None:
        code_dedupe = _code_dedupe_enabled(gql)
    scan = _follow_owned_scan(gql, bool(code_dedupe))
    if scan is not None:
        owned_keys = scan["keys"]
        owned_codes = scan["codes"] if code_dedupe else []
        _follow_owned_save(
            box["host"], box["endpoint"], owned_keys, root, now,
            codes=scan["codes"], code_dedupe=bool(code_dedupe),
        )
    else:
        cached = _follow_owned_load(root)
        same = (
            cached.get("host") == box["host"]
            and cached.get("endpoint", "").lower() == box["endpoint"].lower()
            and bool(cached.get("codeDedupe")) == bool(code_dedupe)
        )
        owned_keys = cached["keys"] if same else []
        owned_codes = cached["codes"] if (same and code_dedupe) else []
    state = _follow_recompute(
        box, docs, root, owned_keys=owned_keys, reset_timer=True,
        source="refresh", now_ms=now, owned_codes=owned_codes,
    )
    return _follow_public_badge(state)


def do_follow_badge_get(args, root=None, gql=None, now_ms=None):
    """跨设备共享角标：返回后端唯一快照；元数据/镜像变化时即时重算（不拉源站）。"""
    now = _follow_now_ms() if now_ms is None else int(now_ms)
    docs = _follow_docs(root)
    existing = follow_badge_load(root)
    box = None
    try:
        boxes = _follow_query_boxes(gql)
        box = _follow_pick_box(boxes, _follow_prefs(docs)["source"])
    except Exception as error:  # noqa: BLE001 - 读不到源列表就沿用已有状态
        _log("warn", "关注角标读源列表失败: %s" % error)
    if box is None and existing.get("host") and existing.get("endpoint"):
        box = {"host": existing["host"], "endpoint": existing["endpoint"]}
    if box is None:
        return _follow_public_badge(follow_empty_badge())

    code_dedupe = _code_dedupe_enabled(gql)
    cached = _follow_owned_load(root)
    owned_ok = (
        cached.get("host") == box["host"]
        and cached.get("endpoint", "").lower() == box["endpoint"].lower()
        and int(cached.get("at") or 0) > 0
        and bool(cached.get("codeDedupe")) == bool(code_dedupe)
    )
    if not owned_ok and gql is not None:
        own_scan = _follow_owned_scan(gql, bool(code_dedupe))
        if own_scan is not None:
            _follow_owned_save(
                box["host"], box["endpoint"], own_scan["keys"], root,
                _follow_now_ms() if now_ms is None else now,
                codes=own_scan["codes"], code_dedupe=bool(code_dedupe),
            )
            cached = _follow_owned_load(root)
            owned_ok = True
    owned_keys = cached["keys"] if owned_ok else []
    owned_codes = cached["codes"] if (owned_ok and code_dedupe) else []

    sig = _follow_signature(box, docs, root)
    same_box = (
        str(existing.get("host") or "").lower() == str(box["host"]).lower()
        and str(existing.get("endpoint") or "").lower() == str(box["endpoint"]).lower()
    )
    if existing.get("signature") == sig and same_box:
        return _follow_public_badge(existing)

    state = _follow_recompute(
        box, docs, root, owned_keys=owned_keys, reset_timer=False,
        source=str(existing.get("source") or "badge"), now_ms=now,
        owned_codes=owned_codes,
    )
    return _follow_public_badge(state)


def _follow_resolve_apikey(conn, root=None):
    api_key = str(conn.get("ApiKey") or conn.get("apikey") or "").strip()
    if api_key:
        return api_key
    base = root or config_dir()
    if not base:
        return ""
    for name in ("config.yml", "config.yaml"):
        path = os.path.join(str(base), name)
        if not os.path.isfile(path):
            continue
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as f:
                text = f.read()
        except OSError:
            continue
        matched = re.search(r"(?m)^\s{0,4}api_?key\s*:\s*[\"']?([^\"'\s#]+)", text)
        if matched:
            return matched.group(1)
    return ""


def _follow_worker_script():
    here = os.path.dirname(os.path.abspath(__file__))
    for path in (
        os.path.join(here, "follow_worker.py"),
        os.path.join(here, "backend", "follow_worker.py"),
    ):
        if os.path.isfile(path):
            return path
    return ""


def _follow_worker_active(root=None):
    try:
        with _cross_lock(FOLLOW_WORKER_LOCK, root, timeout=0):
            return False
    except ValueError:
        return True


def _follow_ensure_worker(payload=None):
    """按需异步拉起后台关注轮询 worker（非阻塞、单实例由 worker 文件锁保证）。"""
    root = _DATA_ROOT
    if _follow_worker_active(root):
        return {"started": False, "alive": True}
    script = _follow_worker_script()
    if not script:
        return {"started": False, "alive": False, "error": "missing worker script"}
    conn = dict((payload or {}).get("server_connection") or {})
    scheme = conn.get("Scheme") or conn.get("scheme") or "http"
    host = conn.get("Host") or conn.get("host") or "127.0.0.1"
    if host in ("0.0.0.0", "::", "[::]", ""):
        host = "127.0.0.1"
    port = conn.get("Port") or conn.get("port") or 9999
    outgoing = {
        "Scheme": scheme,
        "Host": host,
        "Port": port,
        "Dir": root or conn.get("Dir") or conn.get("dir") or "",
        "ApiKey": _follow_resolve_apikey(conn, root),
    }
    cookie = conn.get("SessionCookie") or conn.get("sessionCookie") or {}
    if cookie:
        outgoing["SessionCookie"] = cookie
    kwargs = {
        "stdin": subprocess.DEVNULL,
        "stdout": subprocess.DEVNULL,
        "stderr": subprocess.DEVNULL,
        "cwd": os.path.dirname(script) or None,
        "close_fds": True,
    }
    if os.name == "nt":
        kwargs["creationflags"] = 0x00000008 | 0x08000000
    else:
        kwargs["start_new_session"] = True
    try:
        subprocess.Popen(
            [sys.executable, script, json.dumps(outgoing, ensure_ascii=False)],
            **kwargs,
        )
    except Exception as error:  # noqa: BLE001 - 拉起失败不影响页面角标
        _log("warn", "关注轮询 worker 启动失败: %s" % error)
        return {"started": False, "alive": False, "error": str(error)}
    return {"started": True, "alive": True}


def _follow_worker_log(message, root=None):
    try:
        path = _follow_data_file("follow-worker.log", root)
        try:
            if os.path.isfile(path) and os.path.getsize(path) > FOLLOW_WORKER_LOG_MAX:
                os.replace(path, path + ".1")
        except OSError:
            pass
        with open(path, "a", encoding="utf-8") as f:
            f.write("%s %s\n" % (time.strftime("%Y-%m-%d %H:%M:%S"), message))
    except OSError:
        pass


def _follow_fetch_ms(row, elapsed_ms):
    value = row.get("fetchMs") if isinstance(row, dict) else None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return max(0, int(round(value)))
    return elapsed_ms()


def _follow_poll_now(gql, root=None, now_ms=None):
    """worker 到点的一轮：必要时向源站补一轮 sync_fetch（内部会写角标并重置计时）。"""
    now = _follow_now_ms() if now_ms is None else int(now_ms)
    started = time.perf_counter()

    def elapsed_ms():
        return max(1, int(round((time.perf_counter() - started) * 1000)))

    docs = _follow_docs(root)
    prefs = _follow_prefs(docs)
    boxes = _follow_query_boxes(gql)
    box = _follow_pick_box(boxes, prefs["source"])
    if box is None:
        # 没配置源就没有回源请求：保留上一次真实轮询耗时，不伪造网络采样
        saved = follow_badge_load(root)
        return {"ok": False, "polled": False, "error": "no-source",
                "badge": _follow_public_badge(saved)}
    follow_ids = _follow_target_ids(docs, box["endpoint"])
    if not follow_ids:
        # 没有关注演员时不会请求源站：只重算角标与计时，不写入「关注轮询」网络耗时
        cached = _follow_owned_load(root)
        owned = cached["keys"] if cached.get("host") == box["host"] else []
        state = _follow_recompute(
            box, docs, root, owned_keys=owned, reset_timer=True,
            source="poll", now_ms=now,
        )
        state["lastAt"] = state.get("lastAt") or now
        return {"ok": True, "polled": True, "badge": _follow_public_badge(state)}
    host = box["host"]
    cat = _load_catalog(_scope_dir(host, "perf", root))
    cached_days = int(cat.get("windowDays") or 0)
    wanted = prefs["windowDays"]
    need_full = (
        not cat.get("chunks")
        or (wanted == 0 and cached_days != 0)
        or (wanted > 0 and cached_days > 0 and wanted > cached_days)
        or (wanted > 0 and cached_days == 0)
    )
    poll_state = _follow_poll_state_load(root)
    same_state = (
        str(poll_state.get("host") or "").lower() == host.lower()
        and str(poll_state.get("endpoint") or "").lower() == box["endpoint"].lower()
    )
    poll_wm = str(poll_state.get("watermark") or "") if same_state else ""
    poll_full_at = int(poll_state.get("fullAt") or 0) if same_state else 0
    reconcile_due = poll_full_at <= 0 or (now - poll_full_at >= FOLLOW_RECONCILE_MS)
    full_mode = need_full or reconcile_due or not poll_wm
    mode = "full" if full_mode else "incr"
    try:
        out = do_sync_fetch(
            {
                "syncMode": mode,
                "windowDays": wanted or SYNC_WINDOW_DEFAULT,
                "scope": "perf",
                "host": host,
                "endpoint": box["endpoint"],
                "performerIds": follow_ids,
                "watermark": poll_wm,
            },
            gql=gql,
            root=root,
        )
    except Exception:
        _follow_record_poll_timing(elapsed_ms(), False, root, at=now)
        raise
    rows = out.get("sources") or []
    ok = any(isinstance(r, dict) and r.get("ok") for r in rows)
    if not ok:
        failed_row = next((r for r in rows if isinstance(r, dict)), {})
        saved = _follow_record_poll_timing(
            _follow_fetch_ms(failed_row, elapsed_ms), False, root, at=now)
        return {"ok": False, "polled": False, "error": "source-fetch-failed",
                "result": out, "badge": _follow_public_badge(saved)}
    row = next((r for r in rows if isinstance(r, dict) and r.get("ok")), {})
    used_mode = str(row.get("syncMode") or mode)
    max_date = str(row.get("maxDate") or "")
    new_wm = max((day for day in (poll_wm, max_date) if day), default="")
    _follow_poll_state_save(
        host, box["endpoint"], new_wm,
        now if used_mode == "full" else poll_full_at, root, now,
    )
    saved = _follow_record_poll_timing(
        _follow_fetch_ms(row, elapsed_ms), True, root, at=now)
    return {"ok": True, "polled": True, "badge": _follow_public_badge(saved)}


def follow_worker_step(gql, root=None, now_ms=None):
    now = _follow_now_ms() if now_ms is None else int(now_ms)
    state = follow_badge_load(root)
    last_at = state["lastAt"]
    if last_at > 0 and now - last_at < FOLLOW_POLL_MS:
        return {"ok": True, "polled": False, "nextAt": last_at + FOLLOW_POLL_MS}
    try:
        return _follow_poll_now(gql, root=root, now_ms=now)
    except Exception as error:  # noqa: BLE001 - worker 不能因一轮失败退出
        _follow_worker_log("关注轮询失败: %s" % error, root)
        return {"ok": False, "polled": False, "error": str(error)}


def run_follow_worker(conn, once=False):
    """后台 worker 主循环：持有跨进程锁单实例运行，每 6 小时轮询一次。"""
    conn = conn if isinstance(conn, dict) else {}
    root = conn.get("Dir") or conn.get("dir") or None
    if root:
        set_data_root(root)
    lock = _cross_lock(FOLLOW_WORKER_LOCK, root, timeout=0)
    try:
        lock.__enter__()
    except ValueError:
        return 0
    try:
        gql = _server_gql({"server_connection": conn})
        _follow_worker_log("worker 启动 root=%s" % (root or ""), root)
        while True:
            result = follow_worker_step(gql, root=root)
            if once:
                return result
            if not result.get("ok"):
                time.sleep(FOLLOW_RETRY_MS / 1000.0)
                continue
            if result.get("polled"):
                state = follow_badge_load(root)
                next_at = state["nextAt"] or (_follow_now_ms() + FOLLOW_POLL_MS)
            else:
                next_at = int(result.get("nextAt") or (_follow_now_ms() + FOLLOW_POLL_MS))
            wait_ms = min(FOLLOW_IDLE_SLEEP_S * 1000, max(1000, next_at - _follow_now_ms()))
            time.sleep(wait_ms / 1000.0)
    except Exception as error:  # noqa: BLE001 - 守护进程异常落日志后退出，等下次页面拉起
        _follow_worker_log("worker 退出: %s" % error, root)
        return 0
    finally:
        lock.__exit__(None, None, None)


def run_plugin_operation(payload):
    """按 mode 分发；任何异常都折成 JSON 错误，不把栈抛给 Stash。"""
    args = payload.get("args") if isinstance(payload, dict) else None
    args = args if isinstance(args, dict) else {}
    mode = str(args.get("mode") or "ping")
    base = {"mode": mode, "ok": True, "error": None, "version": read_version()}
    try:
        if mode == "ping":
            return base
        if mode == "sync_fetch":
            # 唯一需要 Stash 连接上下文的操作；其余只吃 args。
            result = dict(base)
            result.update(do_sync_fetch(args, gql=_server_gql(payload)) or {})
            return result
        if mode == "module_sync":
            result = dict(base)
            result.update(do_module_sync(args, gql=_server_gql(payload)) or {})
            return result
        if mode == "perf_fill_new":
            result = dict(base)
            result.update(do_perf_fill_new(args, gql=_server_gql(payload)) or {})
            return result
        if mode == "costars_sync":
            result = dict(base)
            result.update(do_costars_sync(args, gql=_server_gql(payload)) or {})
            return result
        if mode == "follow_badge_get":
            result = dict(base)
            result.update(do_follow_badge_get(args, gql=_server_gql(payload)) or {})
            result["worker"] = _follow_ensure_worker(payload)
            return result
        if mode.startswith("media_") or (
            mode == "task" and str(args.get("task") or "").startswith("Media")
        ):
            entry_dir = os.path.dirname(os.path.abspath(__file__))
            pkg_parent = os.path.dirname(entry_dir)
            if pkg_parent not in sys.path:
                sys.path.insert(0, pkg_parent)
            from backend.media import ops as media_ops

            result = dict(base)
            result.update(
                media_ops.run(
                    args,
                    _PLUGIN_DIR,
                    plugin_data_dir(),
                    task=(mode == "task"),
                )
                or {}
            )
            return result
        if mode.startswith("backfill_") or mode == "task":
            # 补档引擎懒加载：没装/没启用补档功能的实例不付 import 代价。
            entry_dir = os.path.dirname(os.path.abspath(__file__))
            pkg_parent = os.path.dirname(entry_dir)
            if pkg_parent not in sys.path:
                sys.path.insert(0, pkg_parent)
            from backend.backfill import ops as backfill_ops

            result = dict(base)
            result.update(backfill_ops.run(payload, PLUGIN_VERSION) or {})
            return result
        handler = OP_HANDLERS.get(mode)
        if handler is None:
            return dict(base, ok=False, error="Unknown mode: %s" % mode)
        result = dict(base)
        if mode == "test":
            conn = payload.get("server_connection") if isinstance(payload, dict) else None
            result.update(handler(args, gql=_server_gql(payload) if conn else None) or {})
            return result
        if mode in ("box_gql", "tpdb_get", "box_stats"):
            result = dict(base)
            result.update(handler(args, gql=_server_gql(payload)) or {})
            return result
        # 只传 args：第二个位置参数是测试用的 root，绝不能把整个 fragment 塞进去
        # （那样 plugin_data_dir 会拿 dict 的 repr 当路径，报 WinError 123）。
        result.update(handler(args) or {})
        return result
    except Exception as error:  # noqa: BLE001 - 边界处统一折成结果
        return dict(base, ok=False, error=str(error))


def _server_gql(payload):
    """用插件上下文里的 server_connection 直连 Stash GraphQL。

    Stash 给 raw 插件的字段是 Scheme/Host/Port/SessionCookie/Dir/PluginDir（Go 结构体
    没有 json tag，键名首字母大写），**没有** Endpoint/ApiKey；认证走会话 Cookie，
    不是 ApiKey。这里两种都给，本地调试时也能传 Endpoint。
    """
    conn = (payload or {}).get("server_connection") or {}
    endpoint = conn.get("Endpoint") or conn.get("endpoint") or ""
    if not endpoint:
        scheme = conn.get("Scheme") or conn.get("scheme") or "http"
        host = conn.get("Host") or conn.get("host") or "127.0.0.1"
        if host in ("0.0.0.0", "::", "[::]", ""):
            host = "127.0.0.1"
        port = conn.get("Port") or conn.get("port") or 9999
        endpoint = "%s://%s:%s/graphql" % (scheme, host, port)

    cookie = conn.get("SessionCookie") or conn.get("sessionCookie") or {}
    cookie_name = cookie.get("name") or cookie.get("Name") or ""
    cookie_value = cookie.get("value") or cookie.get("Value") or ""
    headers = {"Content-Type": "application/json"}
    if cookie_name and cookie_value:
        headers["Cookie"] = "%s=%s" % (cookie_name, cookie_value)
    api_key = conn.get("ApiKey") or conn.get("api_key") or ""
    if api_key:
        headers["ApiKey"] = api_key

    def gql(query):
        body = json.dumps({"query": query})
        return _unwrap(_http_json(endpoint, "POST", headers, body, 60000))

    return gql


# ─── 找资源与推送（Jackett / qBittorrent / Motrix / Whisparr）────────────────
# 浏览器不直连索引器与下载器（CORS / CSP / 混合内容都不稳），全部走后端。
# 凭据由前端从插件设置读出后随请求传入，后端不落盘、不写日志。
SEARCH_RESULT_LIMIT = 200
ADULT_CATEGORY = "6000"
TORRENT_MAX_BYTES = 8 * 1024 * 1024


def _arg_text(args, key, default=""):
    value = _arg(args, key, default)
    return str(value or "").strip()


def _int_arg(args, key, default, lo, hi):
    raw = _arg(args, key, None)
    if raw is None or str(raw).strip() == "":
        return default
    try:
        value = int(str(raw).strip())
    except (TypeError, ValueError):
        return default
    if value <= 0:
        return default
    return max(lo, min(hi, value))


def _http_raw(url, method="GET", headers=None, body=None, timeout_ms=30000,
              max_bytes=TORRENT_MAX_BYTES):
    """一次 HTTP 请求，返回 (status, bytes, headers)。失败抛 ValueError（前端原样展示）。"""
    if isinstance(body, str):
        body = body.encode("utf-8")
    request = urllib.request.Request(url, data=body, headers=headers or {}, method=method)
    try:
        with urllib.request.urlopen(request, timeout=max(1, timeout_ms) / 1000.0) as response:
            raw = response.read(max_bytes + 1)
            if len(raw) > max_bytes:
                raise ValueError("响应超过 %d MB，已拒绝" % (max_bytes // 1048576))
            return int(getattr(response, "status", 200)), raw, response.headers
    except urllib.error.HTTPError as error:
        try:
            raw = error.read(max_bytes)
        except Exception:  # noqa: BLE001 - 读正文失败不该盖掉状态码
            raw = b""
        return int(error.code), raw, error.headers or {}
    except urllib.error.URLError as error:
        reason = str(getattr(error, "reason", error))
        raise ValueError("连接失败：%s" % reason) from error
    except TimeoutError as error:
        raise ValueError("请求超时") from error


def _text(raw):
    return (raw or b"").decode("utf-8", "replace")


def _xml_local(tag):
    return tag.rsplit("}", 1)[-1].lower() if isinstance(tag, str) else ""


def _human_size(size):
    if not size or size <= 0:
        return "?"
    value = float(size)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if value < 1024:
            return "%.1f %s" % (value, unit)
        value /= 1024
    return "%.1f PB" % value


def _normalize_torznab_url(url):
    base = str(url or "").strip().rstrip("/")
    if not base:
        return base
    if base.endswith("/torznab"):
        return base
    if "/api/v2." in base:
        return base + "/torznab"
    return base + "/api/v2.0/indexers/all/results/torznab"


def _parse_torznab(xml_text):
    """Torznab XML → (results, error)。Newznab 的错误也是 XML，不能当成「没搜到」。"""
    results = []
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError as error:
        raise ValueError("索引器返回的不是有效 XML：%s" % error) from error
    ns = {"torznab": "http://torznab.com/schemas/2015/feed"}
    channel = root.find("channel")
    node = root if _xml_local(root.tag) == "error" else root.find("error")
    if node is None and channel is not None:
        node = channel.find("error")
    if node is not None:
        code = (node.get("code") or "").strip()
        desc = (node.get("description") or node.text or "").strip()
        head = "索引器返回错误" + ("（%s）" % code if code else "")
        return results, head + ("：" + desc if desc else "")
    if channel is None:
        return results, None

    for item in channel.findall("item"):
        title = (item.findtext("title") or "").strip()
        guid = (item.findtext("guid") or "").strip()
        link = (item.findtext("link") or "").strip()
        pub_date = (item.findtext("pubDate") or "").strip()
        try:
            size = int(item.findtext("size") or "0")
        except ValueError:
            size = 0
        seeders = leechers = None
        magnet = None
        tracker = None
        for attr in item.findall("torznab:attr", ns):
            name = attr.get("name", "")
            value = attr.get("value", "")
            if name == "seeders":
                try:
                    seeders = int(value)
                except ValueError:
                    pass
            elif name == "peers":
                try:
                    leechers = int(value)
                except ValueError:
                    pass
            elif name == "magneturl":
                magnet = value
            elif name == "tracker":
                tracker = value
        indexer = None
        for child in item:
            if not isinstance(child.tag, str):
                continue
            if child.tag.rsplit("}", 1)[-1].lower().endswith("indexer"):
                indexer = (child.text or "").strip() or (child.get("id") or "").strip()
                break
        if not magnet and link.startswith("magnet:"):
            magnet = link
        if not magnet and guid.startswith("magnet:"):
            magnet = guid
        if not title and magnet:
            found = re.search(r"dn=([^&]+)", magnet)
            if found:
                title = urllib.parse.unquote_plus(found.group(1))
        results.append({
            "title": title,
            "magnet": magnet or "",
            "link": link or guid,
            "size": size,
            "size_human": _human_size(size),
            "seeders": seeders if seeders is not None else -1,
            "leechers": leechers if leechers is not None else -1,
            "pub_date": pub_date,
            "indexer": indexer or tracker or "",
        })
    results.sort(key=lambda row: (bool(row["magnet"]), row["seeders"]), reverse=True)
    return results, None


def _indexer_arg(args, new_key, legacy_key):
    """合并后的 Indexer 字段优先，旧版 jackett* 字段兜底。"""
    return _arg_text(args, new_key) or _arg_text(args, legacy_key)


def do_search(args, root=None):
    query = _arg_text(args, "query")
    url = _normalize_torznab_url(_indexer_arg(args, "indexerUrl", "jackettUrl"))
    key = _indexer_arg(args, "indexerApiKey", "jackettApiKey")
    timeout_raw = _indexer_arg(args, "netTimeout", "jackettTimeout")
    timeout = _int_arg({"timeout": timeout_raw}, "timeout", 120, 10, 600)
    # 原版在分发处先校验关键词（`_safe_text` 空 → 「没有搜索关键词。」），
    # Jackett 配置在 do_search 里才校验：两项都缺时报的是关键词那条
    if not query:
        raise ValueError("没有搜索关键词。")
    if not url or not key:
        raise ValueError("Indexer 未配置：请在插件设置里填写 Indexer 的 API 地址与 API Key。")
    sep = "&" if "?" in url else "?"
    full = "%s%sapikey=%s&cat=%s&q=%s" % (
        url, sep, urllib.parse.quote(key), ADULT_CATEGORY, urllib.parse.quote(query))
    try:
        status, raw, _ = _http_raw(full, timeout_ms=timeout * 1000, max_bytes=8 * 1024 * 1024)
    except ValueError as error:
        raise ValueError("Indexer 搜索失败：%s（%d 秒超时）" % (error, timeout)) from error
    if status != 200:
        raise ValueError("Indexer 请求失败（HTTP %d）：%s" % (status, _text(raw)[:200]))
    results, error = _parse_torznab(_text(raw))
    if error:
        raise ValueError(error)
    total = len(results)
    shown = results[:SEARCH_RESULT_LIMIT]
    return {"query": query, "count": total, "shown": len(shown),
            "truncated": total > SEARCH_RESULT_LIMIT, "results": shown}


def _bdecode(data, i=0):
    char = data[i:i + 1]
    if char == b"d":
        i += 1
        out = {}
        while data[i:i + 1] != b"e":
            key, i = _bdecode(data, i)
            value, i = _bdecode(data, i)
            out[key] = value
        return out, i + 1
    if char == b"l":
        i += 1
        out = []
        while data[i:i + 1] != b"e":
            value, i = _bdecode(data, i)
            out.append(value)
        return out, i + 1
    if char == b"i":
        end = data.index(b"e", i)
        return int(data[i + 1:end]), end + 1
    end = data.index(b":", i)
    length = int(data[i:end])
    return data[end + 1:end + 1 + length], end + 1 + length


def _torrent_meta(raw):
    """(文件数, 名称)。单文件种子没有 info.files，也算 1 个。"""
    try:
        meta, _ = _bdecode(raw)
    except Exception:  # noqa: BLE001 - 半个种子文件按无效处理
        return 0, ""
    info = meta.get(b"info") or {}
    name = (info.get(b"name") or b"").decode("utf-8", "replace")
    files = info.get(b"files")
    if files:
        return len(files), name
    return (1 if name else 0), name


def _fetch_torrent(link):
    if not link or str(link).startswith("magnet:"):
        return b""
    try:
        status, raw, _ = _http_raw(link, timeout_ms=20000)
    except ValueError:
        return b""
    if status != 200 or not raw:
        return b""
    return raw if _torrent_meta(raw)[0] else b""


def _session_cookie(headers):
    lines = []
    try:
        lines = headers.get_all("Set-Cookie") or []
    except AttributeError:
        for key, value in (headers or {}).items():
            if str(key).lower() == "set-cookie":
                lines.append(value)
    pairs = []
    for line in lines:
        for part in re.split(r",\s*(?=[^=;,\s]+=)", line or ""):
            matched = re.match(r"\s*([^=;,\s]+)=([^;,]*)", part)
            if not matched:
                continue
            if "SID" in matched.group(1).upper():
                pairs.append("%s=%s" % (matched.group(1), matched.group(2)))
    return "; ".join(pairs)


def _form_body(data):
    return urllib.parse.urlencode(data).encode("utf-8")


def _qb_multipart(raw, savepath, category=""):
    boundary = "----stashDiscover" + base64.b16encode(os.urandom(8)).decode()
    parts = []
    if savepath:
        parts.append(("--%s\r\nContent-Disposition: form-data; name=\"savepath\"\r\n\r\n%s\r\n"
                      % (boundary, savepath)).encode("utf-8"))
    if category:
        parts.append(("--%s\r\nContent-Disposition: form-data; name=\"category\"\r\n\r\n%s\r\n"
                      % (boundary, category)).encode("utf-8"))
    parts.append(("--%s\r\nContent-Disposition: form-data; name=\"torrents\"; "
                  "filename=\"sd.torrent\"\r\nContent-Type: application/x-bittorrent\r\n\r\n"
                  % boundary).encode() + raw + b"\r\n")
    parts.append(("--%s--\r\n" % boundary).encode())
    return b"".join(parts), "multipart/form-data; boundary=%s" % boundary


def _qb_headers(args):
    base = _arg_text(args, "downloaderUrl").rstrip("/")
    user = _arg_text(args, "downloaderUsername")
    password = _arg_text(args, "downloaderPassword")
    key = password if password.lower().startswith("qbt_") else ""
    if not base:
        raise ValueError("下载器地址未填写。")
    if key:
        return base, {"Authorization": "Bearer %s" % key}
    status, raw, headers = _http_raw(
        base + "/api/v2/auth/login", method="POST",
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        body=_form_body({"username": user, "password": password}), timeout_ms=15000)
    text = _text(raw).strip()
    if not (status == 204 or (status == 200 and text == "Ok.")):
        raise ValueError("qBittorrent 登录失败（HTTP %d）：%s" % (status, text[:100]))
    cookie = _session_cookie(headers)
    if not cookie:
        raise ValueError("qBittorrent 登录成功但没有返回会话 cookie。")
    return base, {"Cookie": cookie}


def _push_qbittorrent(args, magnet, raw):
    base, headers = _qb_headers(args)
    category = _arg_text(args, "downloaderCategory")
    savepath = _arg_text(args, "savepath")
    if raw:
        body, content_type = _qb_multipart(raw, savepath, category)
        status, response, _ = _http_raw(
            base + "/api/v2/torrents/add", method="POST",
            headers=dict(headers, **{"Content-Type": content_type}),
            body=body, timeout_ms=30000)
    else:
        form = {"urls": magnet}
        if savepath:
            form["savepath"] = savepath
        if category:
            form["category"] = category
        status, response, _ = _http_raw(
            base + "/api/v2/torrents/add", method="POST",
            headers=dict(headers, **{"Content-Type": "application/x-www-form-urlencoded"}),
            body=_form_body(form), timeout_ms=15000)
    text = _text(response).strip()
    if status in (200, 201):
        if text.lower() == "fails.":
            return {"ok": True, "duplicate": True, "message": "已在下载器中"}
        return {"ok": True, "duplicate": False, "message": "已推送到下载器"}
    if status == 409:
        return {"ok": True, "duplicate": True, "message": "已在下载器中"}
    if status in (401, 403) and _arg_text(args, "downloaderPassword").lower().startswith("qbt_"):
        raise ValueError("qBittorrent 拒绝了 API 密钥（HTTP %d）。密钥需在 qB 5.2+ 设置里生成。"
                         % status)
    raise ValueError("qBittorrent 添加任务失败（HTTP %d）：%s" % (status, text[:200]))


def _motrix_auth(secret):
    return "Basic " + base64.b64encode((":" + secret).encode("utf-8")).decode()


def _post_json_raw(url, payload, headers=None, timeout_ms=15000):
    merged = {"Content-Type": "application/json"}
    merged.update(headers or {})
    return _http_raw(url, method="POST", headers=merged,
                     body=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                     timeout_ms=timeout_ms)


def _aria2_call(base, secret, method, params, timeout_ms=15000):
    args = (["token:" + secret] if secret else []) + list(params)
    status, raw, _ = _post_json_raw(
        base + "/jsonrpc",
        {"jsonrpc": "2.0", "id": PLUGIN_ID, "method": method, "params": args},
        timeout_ms=timeout_ms)
    try:
        obj = json.loads(_text(raw) or "null")
    except ValueError:
        return status, None, _text(raw)[:200]
    if isinstance(obj, dict) and obj.get("error"):
        error = obj["error"]
        if isinstance(error, dict):
            return status or 500, None, str(error.get("message") or error)
        return status or 500, None, str(error)
    return status, (obj or {}).get("result") if isinstance(obj, dict) else None, ""


def _rpc_call(base, secret, name, args, timeout_ms=15000):
    kind = name.split(":", 1)[0]
    status, raw, _ = _post_json_raw(
        "%s/rpc/%s/%s" % (base, kind, name), {"args": args},
        headers={"Authorization": _motrix_auth(secret)}, timeout_ms=timeout_ms)
    try:
        obj = json.loads(_text(raw) or "null")
    except ValueError:
        return status, None, _text(raw)[:200]
    if isinstance(obj, dict) and obj.get("error"):
        return status or 500, None, str(obj["error"])[:200]
    return status, obj, ""


def _motrix_probe(base, secret):
    status, raw, _ = _http_raw(base + "/rpc/auth/status",
                               headers={"Authorization": _motrix_auth(secret)},
                               timeout_ms=10000)
    try:
        obj = json.loads(_text(raw) or "null")
    except ValueError:
        obj = {}
    if status == 200 and isinstance(obj, dict) and obj.get("authed"):
        return "web", ""
    status, result, error = _aria2_call(base, secret, "aria2.getVersion", [], timeout_ms=10000)
    if status == 200 and isinstance(result, dict):
        return "aria2", ""
    return "", (error or _text(raw)[:120] or "HTTP %d" % status)


def _motrix_error(status, error):
    if status == 413:
        return "种子超过 Motrix Server 的请求体上限（默认 8 MiB）"
    if status == 429:
        return "Motrix Server 正在处理其它大请求，稍后再推"
    if status in (401, 403) or "unauthorized" in str(error).lower():
        return "Motrix 鉴权失败：检查 operator token"
    if error:
        return "Motrix 添加任务失败：%s" % error
    return "Motrix 返回 HTTP %d" % status


MOTRIX_CONFLICT = {
    "active-info-hash": "同一种子已在下载器中",
    "selection-mismatch": "同一种子已有任务，但选中的文件不同",
    "existing-files": "同一种子已有任务，文件也已在下载目录里",
}


def _push_motrix(args, magnet, raw):
    base = _arg_text(args, "downloaderUrl").rstrip("/")
    secret = _arg_text(args, "downloaderPassword")
    kind, why = _motrix_probe(base, secret)
    if not kind:
        health_status, health_raw, _ = _http_raw(base + "/healthz", timeout_ms=5000)
        if health_status == 200:
            raise ValueError("Motrix 鉴权失败：检查 operator token")
        raise ValueError("连不上 Motrix（%s）。桌面版地址填 http://127.0.0.1:16800。"
                         % (why or "unknown"))
    if kind == "aria2":
        if raw:
            status, result, error = _aria2_call(
                base, secret, "aria2.addTorrent", [base64.b64encode(raw).decode()])
        else:
            status, result, error = _aria2_call(base, secret, "aria2.addUri", [[magnet]])
        if result:
            return {"ok": True, "duplicate": False, "message": "已推送到下载器"}
        low = (error or "").lower()
        if "already registered" in low or "duplicate" in low:
            return {"ok": True, "duplicate": True, "message": "已在下载器中"}
        raise ValueError("Motrix 添加任务失败：%s" % error)
    _, settings, _ = _rpc_call(base, secret, "query:getSettings", [{}])
    save_dir = ""
    if isinstance(settings, dict):
        save_dir = str((settings.get("app") or {}).get("defaultSaveDir") or "").strip()
    if not save_dir:
        raise ValueError("读不到 Motrix 的默认下载目录，请先在 Motrix 里设置一个。")
    if raw:
        count, name = _torrent_meta(raw)
        if not count:
            raise ValueError("种子文件里读不到文件清单。")
        task = {
            "type": "bt",
            "payload": {"kind": "torrent-base64", "base64": base64.b64encode(raw).decode()},
            "selectedFiles": list(range(count)),
            "saveDir": save_dir,
        }
        if name:
            task["displayName"] = name
    else:
        task = {"type": "bt", "payload": {"kind": "magnet", "uri": magnet}, "saveDir": save_dir}
    status, result, error = _rpc_call(base, secret, "command:createTask", [task], timeout_ms=30000)
    outcome = str((result or {}).get("outcome") or "") if isinstance(result, dict) else ""
    if outcome in ("created", "reused", "rechecked"):
        return {"ok": True, "duplicate": outcome != "created",
                "message": "已在下载器中" if outcome != "created" else "已推送到下载器"}
    if outcome == "conflict":
        conflict = (result or {}).get("conflict") or {}
        text = MOTRIX_CONFLICT.get(str(conflict.get("reason") or ""), "同一种子已有任务")
        name = str(conflict.get("existingTaskName") or "").strip()
        return {"ok": True, "duplicate": True, "message": text + ("（%s）" % name if name else "")}
    raise ValueError(_motrix_error(status, error or str(result)[:160]))


def do_push_download(args, root=None):
    magnet = _arg_text(args, "magnet")
    link = _arg_text(args, "link")
    dl_type = _arg_text(args, "downloaderType").lower() or "qbittorrent"
    # 原版先校验下载器地址，再看种子/磁力（`stashDiscover.py:985-1001`）：
    # 两样都缺时报的是地址那条，不是「没有拿到种子」
    if not _arg_text(args, "downloaderUrl"):
        raise ValueError("下载器地址未填写。")
    raw = _fetch_torrent(link)
    if not raw and not magnet:
        if link.startswith("magnet:"):
            magnet = link
        else:
            raise ValueError("没有拿到种子或磁力链接。")
    if dl_type in ("qbittorrent", "qb", "qbit"):
        return _push_qbittorrent(args, magnet, raw)
    if dl_type in ("motrix", "motrix2", "aria2"):
        return _push_motrix(args, magnet, raw)
    raise ValueError("暂不支持下载器类型 %s，可选 qbittorrent 或 motrix。" % dl_type)


# ─── 设置页「连接测试」（原版 do_test 同口径）─────────────────────────────
# 五项在后端测（Jackett / 下载器 / Whisparr / Trailer Proxy），stash-box 由前端
# 直连 Stash 配置后追加 —— 浏览器本来就直连 Stash，不必为此在后端再开一条 GQL 通道。
# 这些都是只读探测：分类不存在、保存目录不在白名单之类的问题，等真推的时候才
# 发现就太晚了。

def _t(args, zh, en):
    """后端文案跟着前端语言走（runPluginOperation 每次都会带 lang）。"""
    return en if _arg_text(args, "lang", "zh").lower().startswith("en") else zh


def _host_label(url):
    try:
        netloc = urllib.parse.urlparse(url).netloc
    except ValueError:
        netloc = ""
    return netloc or url


def _reach(url, **kwargs):
    """_http_raw 的连接失败折成 (0, 错误文本)：测试项要回报「连不上」，不是抛。"""
    try:
        status, raw, headers = _http_raw(url, **kwargs)
        return status, _text(raw), headers
    except ValueError as error:
        return 0, str(error), {}


def _test_item(key, label, detail, hint="", ok=False, state=""):
    item = {"key": key, "label": label, "ok": ok, "detail": detail, "hint": hint}
    if state:
        item["state"] = state
    return item


def _test_jackett(args):
    url = _normalize_torznab_url(_indexer_arg(args, "indexerUrl", "jackettUrl"))
    key = _indexer_arg(args, "indexerApiKey", "jackettApiKey")
    if not url or not key:
        return _test_item("jackett", "Jackett",
                          _t(args, "URL 或 API Key 未填写", "URL or API key is missing"))
    sep = "&" if "?" in url else "?"
    caps = "%s%st=caps&apikey=%s" % (url, sep, urllib.parse.quote(key))
    status, body, _ = _reach(caps, timeout_ms=15000, max_bytes=1024 * 1024)
    host = _host_label(url)
    if status == 200:
        # caps 解析不出 indexer 列表（Jackett 的 caps 不含），只确认可达 + key 通过
        detail = _t(args, "%s 可达" % host, "%s reachable" % host)
        try:
            tree = ET.fromstring(body)
        except ET.ParseError:
            return _test_item("jackett", "Jackett", detail,
                              _t(args, "返回内容不是 Torznab XML，确认地址指向 Jackett 的 Torznab 接口",
                                 "The response is not Torznab XML — check that the URL points at "
                                 "Jackett's Torznab endpoint"), True)
        # 有的反代 / 版本会以 200 回 <error>，光看状态码会报「可达」
        xerr = tree if _xml_local(tree.tag) == "error" else tree.find("error")
        if xerr is not None:
            code = (xerr.get("code") or "").strip()
            desc = (xerr.get("description") or xerr.text or "").strip()
            return _test_item("jackett", "Jackett",
                              _t(args, "Jackett 返回错误" + ("（%s）" % code if code else ""),
                                 "Jackett returned an error" + (" (%s)" % code if code else "")),
                              desc)
        server = tree.find("server")
        title = (server.get("title") or "") if server is not None else ""
        if title:
            detail = "%s · %s" % (host, title)
        return _test_item("jackett", "Jackett", detail, "", True)
    if status in (401, 403):
        return _test_item("jackett", "Jackett",
                          _t(args, "API Key 无效（HTTP %d）" % status,
                             "API key rejected (HTTP %d)" % status),
                          _t(args, "用 Jackett 仪表盘右上角的 API Key；Prowlarr 的 key 不通用",
                             "Use the API key from the top-right of the Jackett dashboard; "
                             "a Prowlarr key will not work"))
    if status == 0:
        return _test_item("jackett", "Jackett",
                          _t(args, "连不上 %s" % host, "Can't reach %s" % host), body[:150])
    return _test_item("jackett", "Jackett", "HTTP %d" % status, body[:150])


def _category_hint(args, url, headers, category):
    """推送分类自检：读 qB 的分类表，确认设置里填的分类存在（只读，不创建）。
    分类名写错不会报错 —— qB 会静默新建一个同名分类，下载规则于是不生效。"""
    status, body, _ = _reach(url + "/api/v2/torrents/categories", headers=headers,
                             timeout_ms=10000, max_bytes=1024 * 1024)
    if status != 200:
        return _t(args, "读不到分类列表（HTTP %d）" % status,
                  "Could not read categories (HTTP %d)" % status)
    try:
        cats = json.loads(body or "{}")
    except ValueError:
        cats = {}
    if not isinstance(cats, dict):
        cats = {}
    if category in cats:
        path = str((cats.get(category) or {}).get("savePath") or "")
        suffix = " → %s" % path if path else ""
        return _t(args, "推送分类 %s%s" % (category, suffix),
                  "Push category %s%s" % (category, suffix))
    return _t(args, "推送分类「%s」在 qBittorrent 里不存在，先在那边建好" % category,
              "Push category \"%s\" doesn't exist in qBittorrent yet; create it there first"
              % category)


def _test_qbittorrent(args):
    url = _arg_text(args, "downloaderUrl").rstrip("/")
    user = _arg_text(args, "downloaderUsername")
    pwd = _arg_text(args, "downloaderPassword")
    # 密码栏同时承载 qB 5.2+ 的 API 密钥（qbt_ 开头）
    api_key = pwd if pwd.lower().startswith("qbt_") else ""
    if not url:
        return _test_item("qbittorrent", "qBittorrent", _t(args, "URL 未填写", "URL is missing"))
    host = _host_label(url)
    if api_key:
        # 密钥方式没有登录往返，用版本查询同时验证密钥
        hdr = {"Authorization": "Bearer %s" % api_key}
        status, body, _ = _reach(url + "/api/v2/app/version", headers=hdr,
                                 timeout_ms=10000, max_bytes=1024 * 1024)
        if status == 0:
            return _test_item("qbittorrent", "qBittorrent",
                              _t(args, "连不上 %s" % host, "Can't reach %s" % host), body[:150])
        if status in (401, 403):
            return _test_item("qbittorrent", "qBittorrent",
                              _t(args, "API 密钥被拒（HTTP %d）" % status,
                                 "API key refused (HTTP %d)" % status),
                              _t(args, "API 密钥需要 qB 5.2+；在 Web UI 设置的 API Key 处生成，以 qbt_ 开头",
                                 "API keys need qB 5.2+; generate one in the Web UI settings, "
                                 "it starts with qbt_"))
        if status != 200:
            return _test_item("qbittorrent", "qBittorrent",
                              _t(args, "API 密钥验证失败（HTTP %d）" % status,
                                 "API key check failed (HTTP %d)" % status), body[:150])
        version = body.strip() or "?"
    else:
        status, body, headers = _reach(
            url + "/api/v2/auth/login", method="POST",
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            body=_form_body({"username": user, "password": pwd}), timeout_ms=15000,
            max_bytes=1024 * 1024)
        if status == 403:
            return _test_item("qbittorrent", "qBittorrent",
                              _t(args, "登录被拒（HTTP 403）", "Login refused (HTTP 403)"),
                              _t(args, "连续登录失败后 qB 会临时封 IP，先在 Web UI 里登录一次解除",
                                 "qB temporarily bans the IP after repeated failed logins — "
                                 "log in once in the Web UI to clear it"))
        if status == 0:
            return _test_item("qbittorrent", "qBittorrent",
                              _t(args, "连不上 %s" % host, "Can't reach %s" % host), body[:150])
        # ≤5.2 → 200 "Ok."；5.3.0 → 204 空 body（会话 cookie 仍在）
        if not (status == 204 or (status == 200 and body.strip() == "Ok.")):
            return _test_item("qbittorrent", "qBittorrent",
                              _t(args, "登录失败（HTTP %d）" % status,
                                 "Login failed (HTTP %d)" % status),
                              body[:150] or _t(args, "检查用户名与密码", "Check the username and password"))
        cookie = _session_cookie(headers)
        if not cookie:
            return _test_item("qbittorrent", "qBittorrent",
                              _t(args, "登录成功但会话无效",
                                 "Logged in, but the session was not accepted"),
                              _t(args, "检查 Web UI 地址是否完整（含端口），以及反向代理是否拦截了会话信息",
                                 "Check that the Web UI URL is complete (including the port) and "
                                 "that no reverse proxy blocks the session"))
        hdr = {"Cookie": cookie}
        status, body, _ = _reach(url + "/api/v2/app/version", headers=hdr,
                                 timeout_ms=10000, max_bytes=1024 * 1024)
        if status != 200:
            return _test_item("qbittorrent", "qBittorrent",
                              _t(args, "会话无效（HTTP %d）" % status,
                                 "Session rejected (HTTP %d)" % status),
                              _t(args, "登录成功了但后续请求被拒，通常是反代没转发 cookie",
                                 "Login worked but later requests were refused — usually a "
                                 "reverse proxy not passing cookies through"))
        version = body.strip() or "?"

    status2, body2, _ = _reach(url + "/api/v2/app/preferences", headers=hdr,
                               timeout_ms=10000, max_bytes=1024 * 1024)
    save_path = ""
    if status2 == 200:
        try:
            save_path = str((json.loads(body2) or {}).get("save_path") or "")
        except (ValueError, AttributeError):
            save_path = ""
    detail = "%s · qBittorrent %s" % (host, version)
    if api_key:
        detail += _t(args, "（API 密钥）", " (API key)")
    hints = []
    if save_path:
        hints.append(_t(args, "默认保存路径 %s" % save_path, "Default save path %s" % save_path))
    category = _arg_text(args, "downloaderCategory")
    if category:
        hints.append(_category_hint(args, url, hdr, category))
    return _test_item("qbittorrent", "qBittorrent", detail,
                      " · ".join(h for h in hints if h), True)


def _test_motrix(args):
    base = _arg_text(args, "downloaderUrl").rstrip("/")
    secret = _arg_text(args, "downloaderPassword")
    if not base:
        return _test_item("motrix", "Motrix",
                          _t(args, "RPC 地址未填写", "RPC address is missing"),
                          _t(args, "桌面版填 http://127.0.0.1:16800，服务端填 Web 地址",
                             "Desktop: http://127.0.0.1:16800. Server: the Web UI address"))
    host = _host_label(base)
    kind, why = _motrix_probe(base, secret)
    if kind == "aria2":
        _, result, _ = _aria2_call(base, secret, "aria2.getVersion", [], timeout_ms=10000)
        ver = str((result or {}).get("version") or "") if isinstance(result, dict) else ""
        return _test_item("motrix", "Motrix", "%s · aria2 %s" % (host, ver or "?"),
                          _t(args, "桌面版，保存目录用 Motrix 的默认设置",
                             "Desktop build; downloads use Motrix's default folder"), True)
    if kind == "web":
        _, settings, _ = _rpc_call(base, secret, "query:getSettings", [{}])
        save_dir = ""
        if isinstance(settings, dict):
            save_dir = str((settings.get("app") or {}).get("defaultSaveDir") or "").strip()
        # Server 只肯写到 MOTRIX_ALLOWED_SAVE_DIRS 下面，提前问清楚，
        # 免得第一次推送才报 outside roots
        _, dirs, _ = _rpc_call(base, secret, "query:listAllowedSaveDirs", [{}])
        roots = []
        if isinstance(dirs, dict):
            roots = [str(p.get("path") or "").rstrip("/")
                     for p in (dirs.get("paths") or []) if p.get("path")]
        detail = _t(args, "%s · 服务端" % host, "%s · server" % host)
        if not roots:
            return _test_item("motrix", "Motrix", detail,
                              _t(args, "需要 Motrix Server 2.4 或更新版本",
                                 "Motrix Server 2.4 or newer is required"), True)
        inside = (not save_dir) or any(
            save_dir == root or save_dir.startswith(root + "/") for root in roots)
        if not inside:
            return _test_item("motrix", "Motrix", detail,
                              _t(args, "Server 只接受这些根目录下的路径：%s；把 Motrix 的默认下载目录改到其中"
                                 % ", ".join(roots),
                                 "The server only accepts paths under: %s — move Motrix's "
                                 "default folder inside one" % ", ".join(roots)))
        return _test_item("motrix", "Motrix", detail,
                          _t(args, "默认保存路径 %s" % (save_dir or roots[0]),
                             "Default save path %s" % (save_dir or roots[0])), True)

    health_status, health_body, _ = _reach(base + "/healthz", timeout_ms=5000,
                                           max_bytes=1024 * 1024)
    if health_status == 200:
        # /healthz 免鉴权，能通说明服务和端口都没问题，剩下的就是密钥
        return _test_item("motrix", "Motrix",
                          _t(args, "%s 拒绝了这个密钥" % host, "%s rejected the key" % host),
                          _t(args, "服务正常。服务端填 operator token（不是 Web 登录密码）",
                             "The server is fine. Use the operator token, not the Web login password"))
    return _test_item("motrix", "Motrix",
                      _t(args, "连不上 %s" % host, "Can't reach %s" % host),
                      (why or health_body or "")[:150])


def _test_downloader(args):
    # 前端会把没填的项当空串传上来；原版缺省即 qbittorrent，
    # 空串不兜底会变成「暂不支持 」
    dl_type = _arg_text(args, "downloaderType").lower() or "qbittorrent"
    if dl_type in ("motrix", "motrix2", "aria2"):
        return _test_motrix(args)
    if dl_type not in ("qbittorrent", "qb", "qbit"):
        # 原版这一项永远叫 qBittorrent，类型只出现在 detail 里
        return _test_item("qbittorrent", "qBittorrent",
                          _t(args, "暂不支持 %s" % dl_type, "%s is not supported" % dl_type))
    return _test_qbittorrent(args)


def _test_whisparr(args):
    base = _arg_text(args, "whisparrUrl").rstrip("/")
    key = _arg_text(args, "whisparrApiKey")
    # 没配不算失败：这是可选集成，配了才会出现发送按钮。但也别挂绿勾 ——
    # 绿勾意味着「测过了、通的」，未配置只是「用不上」，前端按三态渲染成短横线。
    if not base or not key:
        return _test_item("whisparr", "Whisparr",
                          _t(args, "未配置（可选）", "Not configured (optional)"),
                          _t(args, "填 URL 与 API Key 后，stashdb 场景弹窗会出现发送按钮",
                             "Fill in the URL and API key to get the send button on stashdb scenes"),
                          True, "skip")
    status, body = _whisparr_req(base, key, "GET", "/api/v3/system/status")
    if status != 200:
        return _test_item("whisparr", "Whisparr", _whisparr_err(status, body))
    version = "?"
    try:
        version = (json.loads(body) or {}).get("version") or "?"
    except ValueError:
        version = "?"
    detail = "%s · Whisparr %s" % (_host_label(base), version)
    root = ""
    status, body = _whisparr_req(base, key, "GET", "/api/v3/rootfolder")
    if status == 200:
        try:
            rows = json.loads(body) or []
        except ValueError:
            rows = []
        root = str((rows[0].get("path") or "") if rows else "")
    hint = _t(args, "根目录 %s" % root, "Root folder %s" % root) if root \
        else _t(args, "还没有根目录，发送会失败", "No root folder yet — sending will fail")
    return _test_item("whisparr", "Whisparr", detail, hint, True)


TRAILER_PROXY_PROBE_URL = "https://r18.dev/"


def _normalize_proxy_url(value):
    """与 backend/media/rules.py 的 normalize_proxy 同口径：空 / 非法 / 非 HTTP(S) 返回空串。"""
    text = str(value or "").strip()
    if not text:
        return ""
    entry_dir = os.path.dirname(os.path.abspath(__file__))
    for pkg_dir in (
        entry_dir,
        os.path.dirname(entry_dir),
    ):
        if pkg_dir not in sys.path:
            sys.path.insert(0, pkg_dir)
    try:
        from backend.media.rules import normalize_proxy

        return normalize_proxy(text)
    except Exception:  # noqa: BLE001 - 极端打包缺文件时仍给出同样的校验结果
        pass
    if "://" not in text:
        text = "http://" + text
    try:
        parsed = urllib.parse.urlsplit(text)
        _ = parsed.port
    except ValueError:
        return ""
    if parsed.scheme.lower() not in ("http", "https") or not parsed.hostname:
        return ""
    return text.rstrip("/")


def _proxy_reach(proxy_url, url=TRAILER_PROXY_PROBE_URL, timeout_ms=8000):
    """只走代理探测一次（不回退直连）：任何 HTTP 响应都说明代理隧道可用。"""
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({"http": proxy_url, "https": proxy_url})
    )
    request = urllib.request.Request(url, headers={"User-Agent": "stashDiscover"})
    try:
        with opener.open(request, timeout=max(1, timeout_ms) / 1000.0) as response:
            return int(getattr(response, "status", 0) or 200), ""
    except urllib.error.HTTPError as error:
        return int(error.code or 1), ""
    except Exception as error:  # noqa: BLE001 - 测试项只回报失败原因，不抛
        return 0, str(error)


def _test_trailer_proxy(args):
    raw = _arg_text(args, "trailerProxy")
    if not raw:
        return _test_item(
            "trailerProxy",
            "Trailer Proxy",
            _t(args, "未配置（可选）", "Not configured (optional)"),
            _t(
                args,
                "填 HTTP/HTTPS 代理地址后，预告片查询优先走代理",
                "Fill in an HTTP/HTTPS proxy to route trailer lookups through it",
            ),
            True,
            "skip",
        )
    proxy = _normalize_proxy_url(raw)
    if not proxy:
        return _test_item(
            "trailerProxy",
            "Trailer Proxy",
            _t(args, "代理地址无效", "Invalid proxy URL"),
            _t(
                args,
                "仅支持 HTTP/HTTPS 代理（不支持 socks5）",
                "Only HTTP/HTTPS proxies are supported (socks5 is not)",
            ),
        )
    host = _host_label(proxy)
    status, error = _proxy_reach(proxy)
    if status == 0:
        return _test_item(
            "trailerProxy",
            "Trailer Proxy",
            _t(args, "连不上代理 %s" % host, "Can't reach proxy %s" % host),
            (error or "")[:150],
        )
    if status == 407:
        return _test_item(
            "trailerProxy",
            "Trailer Proxy",
            _t(args, "代理需要认证（HTTP 407）", "Proxy authentication required (HTTP 407)"),
            _t(
                args,
                "在代理地址里填写用户名和密码",
                "Put the username and password in the proxy URL",
            ),
        )
    return _test_item(
        "trailerProxy",
        "Trailer Proxy",
        _t(args, "代理 %s 可达" % host, "Proxy %s reachable" % host),
        "",
        True,
    )


def _test_path_items(args, gql=None):
    """入库路径核查：下载器侧路径、Stash 侧路径（含库路径）与两侧路径一致性。

    复用补档引擎的同一套口径，避免设置页测试与发现页自检各说各话。
    """
    entry_dir = os.path.dirname(os.path.abspath(__file__))
    pkg_parent = os.path.dirname(entry_dir)
    if pkg_parent not in sys.path:
        sys.path.insert(0, pkg_parent)
    from backend.backfill import engine

    class _PathCtx:
        def __init__(self, zh, query):
            self.zh = zh
            self._query = query

        def gql(self, query):
            if self._query is None:
                raise RuntimeError("Stash GraphQL unavailable")
            return self._query(query)

    lang = _arg_text(args, "lang", "zh").lower()
    ctx = _PathCtx(not lang.startswith("en"), gql)
    cfg = engine._normalize_config(
        {
            "downloaderType": _arg_text(args, "downloaderType"),
            "downloaderUrl": _arg_text(args, "downloaderUrl"),
            "downloaderUsername": _arg_text(args, "downloaderUsername"),
            "downloaderPassword": _arg_text(args, "downloaderPassword"),
            "savePath": _arg_text(args, "savePath"),
            "stashPath": _arg_text(args, "stashPath"),
            "pathProbe": args.get("pathProbe", False) if isinstance(args, dict) else False,
        }
    )
    dlc = None
    dlc_error = ""
    if engine.downloader_kind(cfg) == "motrix" and engine.downloader_url(cfg):
        try:
            dlc = engine.make_downloader(cfg)
            dlc.login()
        except Exception as err:  # noqa: BLE001 - 测试项只回报原因
            dlc_error = str(err)
    save_ok, save_state, save_detail, save_hint = engine.downloader_side_path_check(
        ctx, cfg, dlc=dlc, dlc_error=dlc_error
    )
    stash_ok, stash_state, stash_detail, stash_hint = engine.stash_side_path_check(ctx, cfg)
    map_ok, map_state, map_detail, map_hint = engine.path_mapping_check(ctx, cfg)

    def item(key, label, ok, state, detail, hint):
        return _test_item(
            key,
            label,
            detail,
            hint,
            ok,
            state if state == "unknown" else "",
        )

    return [
        item(
            "savePath",
            "Downloader Save Path",
            save_ok,
            save_state,
            save_detail,
            save_hint,
        ),
        item(
            "stashPath",
            "Stash-side Download Path",
            stash_ok,
            stash_state,
            stash_detail,
            stash_hint,
        ),
        item(
            "pathMap",
            _t(args, "路径一致性", "Path consistency"),
            map_ok,
            map_state,
            map_detail,
            map_hint,
        ),
    ]


def do_test(args, root=None, gql=None):
    """设置页「测试」：一次全测，逐项回报（原版 do_test 同口径）。"""
    items = [
        _test_jackett(args),
        _test_downloader(args),
        *_test_path_items(args, gql),
        _test_whisparr(args),
        _test_trailer_proxy(args),
    ]
    return {"mode": "test", "ok": all(item["ok"] for item in items), "items": items}


# ─── Whisparr（仅 v3，仅 stashdb 源）─────────────────────────────────────────

def _whisparr_req(base, key, method, path, payload=None, timeout_ms=25000):
    headers = {"X-Api-Key": key, "Accept": "application/json"}
    body = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    status, raw, _ = _http_raw(base + path, method=method, headers=headers, body=body,
                              timeout_ms=timeout_ms)
    return status, _text(raw)


def _whisparr_err(status, body):
    detail = ""
    try:
        parsed = json.loads(body or "null")
    except ValueError:
        parsed = None
    if isinstance(parsed, list):
        parts = []
        for item in parsed[:3]:
            if not isinstance(item, dict):
                continue
            message = str(item.get("errorMessage") or "").strip()
            prop = str(item.get("propertyName") or "").strip()
            if prop and prop.lower() != "path" and prop not in message:
                parts.append("%s: %s" % (prop, message))
            else:
                parts.append(message)
        detail = "; ".join(part for part in parts if part)
    elif isinstance(parsed, dict):
        detail = parsed.get("message") or ""
    detail = detail or (body or "")[:160]
    if status == 401:
        return "Whisparr 的 API Key 不对"
    return "Whisparr 返回 %d：%s" % (status, detail)


def _whisparr_find(base, key, stash_id):
    status, body = _whisparr_req(
        base, key, "GET", "/api/v3/movie?stashId=%s" % urllib.parse.quote(stash_id, safe=""))
    if status != 200:
        return None, (status, body)
    try:
        array = json.loads(body or "[]")
    except ValueError:
        return None, (status, body)
    return (array[0] if isinstance(array, list) and array else None), None


def _whisparr_profiles_fetch(base, key):
    status, body = _whisparr_req(base, key, "GET", "/api/v3/qualityprofile")
    if status != 200:
        return [], (status, body)
    try:
        array = json.loads(body or "[]") or []
    except ValueError:
        return [], (status, body)
    out = []
    for item in array:
        if not isinstance(item, dict) or item.get("id") is None:
            continue
        out.append({"id": item.get("id"), "name": str(item.get("name") or "").strip()})
    out.sort(key=lambda row: row["id"])
    return out, None


def do_whisparr_status(args, root=None):
    base = _arg_text(args, "whisparrUrl").rstrip("/")
    key = _arg_text(args, "whisparrApiKey")
    if not base or not key:
        return {"configured": False}
    stash_id = _arg_text(args, "stashId")
    if not stash_id:
        return {"configured": True, "ok": False, "message": "这条场景没有 stash-box ID"}
    movie, error = _whisparr_find(base, key, stash_id)
    if error:
        return {"configured": True, "ok": False, "message": _whisparr_err(error[0], error[1])}
    return {"configured": True, "ok": True, "exists": bool(movie),
            "has_file": bool((movie or {}).get("hasFile"))}


def _arg_flag(args, key, default=True):
    value = _arg(args, key, None)
    if value is None or value == "":
        return default
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in ("1", "true", "yes", "on")


def _arg_int_ids(args, key):
    value = args.get(key) if isinstance(args, dict) else None
    if isinstance(value, str):
        raw = value.strip()
        if raw.startswith("["):
            try:
                value = json.loads(raw)
            except ValueError:
                value = []
        else:
            value = raw.split(",")
    if not isinstance(value, (list, tuple, set)):
        return []
    out, seen = [], set()
    for item in value:
        try:
            num = int(str(item).strip())
        except (TypeError, ValueError):
            continue
        if num > 0 and num not in seen:
            seen.add(num)
            out.append(num)
    return out


def do_whisparr_push(args, root=None):
    base = _arg_text(args, "whisparrUrl").rstrip("/")
    key = _arg_text(args, "whisparrApiKey")
    if not base or not key:
        raise ValueError("Whisparr 未配置：设置里填 URL 和 API Key。")
    stash_id = _arg_text(args, "stashId")
    if not stash_id:
        raise ValueError("这条场景没有 stash-box ID，无法交给 Whisparr。")
    movie, error = _whisparr_find(base, key, stash_id)
    if error:
        raise ValueError(_whisparr_err(error[0], error[1]))
    if movie:
        return {"ok": True, "exists": True, "message": "已在 Whisparr 里"}
    status, body = _whisparr_req(base, key, "GET", "/api/v3/rootfolder")
    folders = []
    if status == 200:
        try:
            folders = json.loads(body or "[]") or []
        except ValueError:
            folders = []
    if not folders:
        raise ValueError("Whisparr 里没有根目录。先在 Whisparr 设置 → 媒体管理 里加一个。")
    paths = [str((folder or {}).get("path") or "") for folder in folders if isinstance(folder, dict)]
    root_folder = paths[0] if paths else ""
    wanted_root = _arg_text(args, "rootFolder")

    def norm_root(value):
        return str(value or "").replace("\\", "/").rstrip("/").casefold()

    if wanted_root:
        match = next((path for path in paths if norm_root(path) == norm_root(wanted_root)), None)
        if match is None:
            raise ValueError("Whisparr 里找不到所选根目录：%s" % wanted_root)
        root_folder = match
    profiles, error = _whisparr_profiles_fetch(base, key)
    if error:
        raise ValueError(_whisparr_err(error[0], error[1]))
    if not profiles:
        raise ValueError("Whisparr 里没有质量档案。")
    wanted = _arg_text(args, "profile")
    chosen = next((row for row in profiles if str(row["id"]) == wanted), None) if wanted else None
    missing = wanted if (wanted and not chosen) else ""
    if chosen is None:
        chosen = next((row for row in profiles if row["name"].lower() == "any"), None) or profiles[0]
    payload = {
        "title": _arg_text(args, "title") or stash_id,
        "stashId": stash_id,
        "foreignId": stash_id,
        "monitored": _arg_flag(args, "monitored", True),
        "qualityProfileId": chosen["id"],
        "rootFolderPath": root_folder,
        "tags": _arg_int_ids(args, "tags"),
        "addOptions": {"searchForMovie": _arg_flag(args, "searchOnAdd", True)},
    }
    year = _arg_text(args, "year")
    if year.isdigit():
        payload["year"] = int(year)
    status, body = _whisparr_req(base, key, "POST", "/api/v3/movie", payload)
    if status in (200, 201, 202):
        if missing:
            message = "未找到档案 %s，已用「%s」发送" % (missing, chosen["name"])
        else:
            message = "已发送到 Whisparr（%s）" % chosen["name"]
        return {"ok": True, "exists": False, "profile": chosen,
                "fallback": bool(missing), "message": message}
    if "MovieExistsValidator" in (body or ""):
        return {"ok": True, "exists": True, "message": "已在 Whisparr 里"}
    raise ValueError(_whisparr_err(status, body))


OP_HANDLERS = {
    "sync_put": do_sync_put,
    "chunk_get": do_chunk_get,
    "mirror_get": do_mirror_get,
    "meta_get": do_meta_get,
    "bootstrap_get": do_bootstrap_get,
    "meta_put": do_meta_put,
    "meta_patch": do_meta_patch,
    "meta_merge": do_meta_merge,
    "meta_query": do_meta_query,
    "meta_reset": do_meta_reset,
    "search": do_search,
    "box_gql": do_box_gql,
    "module_sync": do_module_sync,
    "tpdb_get": do_tpdb_get,
    "box_stats": do_box_stats,
    "push_download": do_push_download,
    "test": do_test,
    "whisparr_status": do_whisparr_status,
    "whisparr_push": do_whisparr_push,
    "maintenance_reset": do_maintenance_reset,
    "maintenance_init": do_maintenance_init,
}


_LOG_LEVEL_TAG = {
    "info": "i",
    "i": "i",
    "warn": "w",
    "warning": "w",
    "w": "w",
    "error": "e",
    "e": "e",
}


def _log(level, message):
    """Stash 的插件日志约定：stderr + \\x01<级别>\\x02 前缀（i / w / e）。"""
    tag = _LOG_LEVEL_TAG.get(str(level or "").strip().lower(), "i")
    print("\x01%s\x02[%s] %s" % (tag, PLUGIN_ID, message), file=sys.stderr, flush=True)


def _read_fragment():
    """Stash 把 fragment 从 stdin 写进来（JSON，不换行）；手工调试时也允许 argv 传文件/内联 JSON。"""
    if len(sys.argv) > 1:
        arg = str(sys.argv[1])
        if arg.endswith(".json") and os.path.isfile(arg):
            with open(arg, "r", encoding="utf-8") as f:
                return json.load(f)
        try:
            return json.loads(arg)
        except ValueError:
            pass
    raw = sys.stdin.read()
    return json.loads(raw) if raw.strip() else {}


def _apply_server_dir(payload):
    """用 Stash 给的配置目录定数据中心；插件目录被软链/挪走时它也仍然对。"""
    conn = payload.get("server_connection") if isinstance(payload, dict) else None
    base = (conn or {}).get("Dir") or (conn or {}).get("dir")
    if base:
        set_data_root(base)


def main():
    try:
        payload = _read_fragment()
    except (OSError, ValueError) as error:
        print(json.dumps({"error": "bad plugin fragment: %s" % error}, ensure_ascii=False), flush=True)
        return 0

    _apply_server_dir(payload)
    result = run_plugin_operation(payload)
    if result.get("error"):
        # 通道约定：{"error": ...} → GraphQL 直接把这句话抛给前端
        print(json.dumps({"error": result["error"]}, ensure_ascii=False), flush=True)
        return 0
    print(json.dumps({"output": result}, ensure_ascii=False), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
