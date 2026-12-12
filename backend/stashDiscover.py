# -*- coding: utf-8 -*-
"""stashDiscover 后端入口。

P2 起这里多了「源接入层」：端点归一化、按源排队与 429 退避、stash-box GraphQL 与
TPDB REST 的取数。语义与前端 `src/api/box.ts` / `src/core/ratelimit.ts` 一一对应
（两份实现，各自有测试）。仍是单文件：dist 只拷这一个 py，不做构建期拼接。
"""
import datetime
import hashlib
import json
import os
import re
import shutil
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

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


# ─── 超时分档（与前端 core/timeouts.ts 同口径）────────────────────────────────
DISCOVERY_TIMEOUT_MS = 20000
DISCOVERY_HEAVY_TIMEOUT_MS = 35000
TAB_PAGE_TIMEOUT_MS = 15000
TAB_SCAN_BUDGET_MS = 45000
RETRY_BUDGET_MS = 45000
ENDPOINT_PROBE_TIMEOUT_MS = 8000
ENDPOINT_BAD_TTL_MS = 10 * 60 * 1000

# ─── 限流与退避（与前端 core/ratelimit.ts 同口径）─────────────────────────────
MAX_RETRIES = 2
BACKOFF_BASE_MS = 2000
RETRY_AFTER_CAP_MS = 15000
SOFT_RETRY_MS = 1500
MIN_RETRY_ATTEMPT_MS = 5000
PENALTY_MS = 5 * 60 * 1000
PENALTY_DELAY_MS = 1000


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


def is_local_host(hostname):
    """局域网 / 本机 / docker 服务名：不做端点改写。"""
    host = str(hostname or "").lower()
    if host in ("localhost", "[::1]", "::1"):
        return True
    if host.startswith("127.") or host.startswith("10.") or host.startswith("192.168."):
        return True
    if host.startswith("172."):
        second = host.split(".")[1] if host.count(".") >= 1 else ""
        if second.isdigit() and 16 <= int(second) <= 31:
            return True
    if host.endswith(".local") or "." not in host:
        return True
    return False


def equivalent_endpoints(endpoint):
    """源站自己就会这么跳的等价写法，顺序即尝试顺序。"""
    raw = str(endpoint or "")
    try:
        parts = urllib.parse.urlsplit(raw)
    except ValueError:
        return []
    if not parts.scheme or not parts.hostname:
        return []
    if is_local_host(parts.hostname):
        return []

    original_path = parts.path or "/"
    path = "/graphql" if original_path == "/" else original_path
    host = parts.netloc
    bare = host[4:] if host.lower().startswith("www.") else host
    is_http = parts.scheme == "http"
    out = []

    def push(scheme, candidate_host):
        candidate = "%s://%s%s" % (scheme, candidate_host, path)
        if parts.query:
            candidate += "?" + parts.query
        if candidate != raw and candidate not in out:
            out.append(candidate)

    if path != original_path:
        push("https" if is_http else parts.scheme, host)
    if is_http:
        push("https", host)
    if bare != host:
        push("https", bare)
    return out


def host_of(endpoint):
    try:
        return urllib.parse.urlsplit(str(endpoint or "")).netloc or str(endpoint or "")
    except ValueError:
        return str(endpoint or "")


class SourceGate(object):
    """按源排队：默认零间隔；被 429 打过之后 5 分钟惩罚期内间隔 1s。"""

    def __init__(self, now_ms=None):
        self._now = now_ms or (lambda: int(time.time() * 1000))
        self._gates = {}
        self._gaps = {}

    def _state(self, key):
        return self._gates.setdefault(key, {"last_at": 0, "penalize_until": 0})

    def take(self, key):
        state = self._state(key)
        now = self._now()
        base = self._gaps.get(key, 0)
        gap = max(PENALTY_DELAY_MS, base) if now < state["penalize_until"] else base
        wait = max(0, state["last_at"] + gap - now)
        state["last_at"] = now + wait
        return wait

    def penalize(self, key):
        self._state(key)["penalize_until"] = self._now() + PENALTY_MS

    def gap_of(self, key):
        return self._gaps.get(key, 0)

    def set_gap(self, key, ms):
        self._gaps[key] = max(0, int(ms))

    def penalized_until(self, key):
        return self._state(key)["penalize_until"]


def retry_wait_for(error, attempt, deadline_ms, timeout_ms, now_ms, soft_wait_ms=None):
    """返回要等的毫秒数；None = 放弃。"""
    if not isinstance(error, SourceError):
        return None
    at = now_ms
    if error.kind == "rate-limit":
        if attempt >= MAX_RETRIES or at >= deadline_ms:
            return None
        retry_after = error.retry_after_ms
        if retry_after is not None and retry_after > RETRY_AFTER_CAP_MS:
            return None
        want = retry_after if retry_after is not None else BACKOFF_BASE_MS * (2 ** attempt)
        wait = min(want, RETRY_AFTER_CAP_MS)
        if at + wait >= deadline_ms:
            return None
        return wait

    if error.kind in ("unreachable", "timeout"):
        if attempt >= 1:
            return None
        soft = SOFT_RETRY_MS if soft_wait_ms is None else soft_wait_ms
        if soft_wait_ms is not None:
            return None if at + soft + MIN_RETRY_ATTEMPT_MS >= deadline_ms else soft
        return None if at + soft + timeout_ms >= deadline_ms else soft

    return None


def resolve_source(boxes, preferred_endpoint=None, preferred_box=None):
    """首选源：endpoint 全等 → preferredBox 子串 → 第一个源（不看名字）。"""
    usable = [b for b in (boxes or []) if b and b.get("endpoint")]
    wanted = str(preferred_endpoint or "").strip().lower()
    if wanted:
        for box in usable:
            if str(box.get("endpoint", "")).lower() == wanted:
                return box
    fragment = str(preferred_box or "").strip().lower()
    if fragment:
        for box in usable:
            if fragment in str(box.get("endpoint", "")).lower():
                return box
    return usable[0] if usable else None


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
            return json.loads(raw) if raw.strip() else None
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
        kind = "auth" if error.code in (401, 403) else "source"
        raise SourceError(kind, "HTTP %d" % error.code, status=error.code,
                          body=detail or None) from error
    except urllib.error.URLError as error:
        raise SourceError("unreachable", str(error.reason)) from error
    except ValueError as error:
        raise SourceError("unreachable", "non-JSON response") from error


def request_json(url, method, headers, body, timeout_ms, gate, gate_key, now_ms=None,
                 budget_ms=None, soft_wait_ms=None, http=None):
    """带排队、超时与退避重试的 JSON 请求。"""
    http = http or _http_json
    now = now_ms or (lambda: int(time.time() * 1000))
    deadline = now() + (RETRY_BUDGET_MS if budget_ms is None else budget_ms)
    attempt = 0
    while True:
        wait = gate.take(gate_key) if gate is not None else 0
        if wait:
            _sleep_ms(wait)
        remaining = deadline - now()
        effective = min(timeout_ms, remaining) if remaining > 0 else timeout_ms
        try:
            return http(url, method, headers, body, effective)
        except SourceError as error:
            retry_in = retry_wait_for(error, attempt, deadline, timeout_ms, now(), soft_wait_ms)
            if retry_in is None:
                raise
            attempt += 1
            _sleep_ms(retry_in)


def _sleep_ms(ms):
    if ms > 0:
        time.sleep(ms / 1000.0)


# ─── stash-box GraphQL ──────────────────────────────────────────────────────
BOX_SCENE_FIELDS = (
    "id title code details release_date production_date duration director "
    "urls { url site { name } } "
    "studio { id name } "
    "performers { as performer { id name gender } } "
    "tags { id name } "
    "images { url }"
)


def box_gql(endpoint, api_key, query, variables, timeout_ms=DISCOVERY_TIMEOUT_MS, gate=None,
            rewritten=None, now_ms=None, http=None):
    """stash-box 查询；网络层失败时按等价端点重试（只改本次，不改用户配置）。

    `rewritten` 是 dict：命中就把改写记进去，供后续调用优先使用。
    """
    http = http or _http_json
    headers = {"Content-Type": "application/json"}
    if api_key:
        headers["ApiKey"] = api_key
    payload = json.dumps({"query": query, "variables": variables or {}})

    def send(url, limit_ms):
        return request_json(url, "POST", headers, payload, limit_ms, gate, endpoint,
                            now_ms=now_ms, http=http)

    try:
        return _unwrap(send(endpoint, timeout_ms))
    except SourceError as error:
        if error.kind != "unreachable":
            raise
        candidates = []
        known = (rewritten or {}).get(endpoint)
        if known:
            candidates.append(known)
        candidates.extend([u for u in equivalent_endpoints(endpoint) if u not in candidates])
        if not candidates:
            raise
        last = error
        for candidate in candidates:
            try:
                data = send(candidate, min(timeout_ms, ENDPOINT_PROBE_TIMEOUT_MS))
            except SourceError as retry_error:
                last = retry_error
                if retry_error.kind not in ("unreachable", "timeout"):
                    if rewritten is not None:
                        rewritten[endpoint] = candidate
                    raise
                continue
            if rewritten is not None:
                rewritten[endpoint] = candidate
            return _unwrap(data)
        raise last from error


def _unwrap(body):
    if isinstance(body, dict) and body.get("errors"):
        message = "; ".join(str(e.get("message", "unknown")) for e in body["errors"])
        raise SourceError("source", "graphql: " + message)
    data = (body or {}).get("data") if isinstance(body, dict) else None
    if data is None:
        raise SourceError("source", "graphql: empty data")
    return data


# ─── TPDB REST ──────────────────────────────────────────────────────────────
TPDB_BASE = "https://api.theporndb.net"
TPDB_GAP_MS = 900
TPDB_NET_RETRY_MS = 10000
PER_PAGE_CEIL = 100
PER_PAGE_DEFAULT = 25


def per_page_from_error(body):
    """从 422 正文取上限：{"message":"The per page field must not be greater than 25"}"""
    matched = re.search(r"not be greater than (\d+)", str(body or ""), re.I)
    if matched:
        value = int(matched.group(1))
        if 0 < value <= PER_PAGE_CEIL:
            return value
    return PER_PAGE_DEFAULT


def scene_per_page(want, learned=None):
    """场景条数：学过就夹到学到的值；没学过按 100 试（让 422 教我们）。"""
    wanted = max(1, min(PER_PAGE_CEIL, int(want or PER_PAGE_CEIL)))
    return wanted if learned is None else min(wanted, int(learned))


def tpdb_get(path, api_key, timeout_ms=TAB_PAGE_TIMEOUT_MS, gate=None, http=None, now_ms=None):
    """TPDB REST 请求：带 900ms 间隔与更长的断连重试等待。"""
    http = http or _http_json
    headers = {"Accept": "application/json"}
    if api_key:
        headers["Authorization"] = "Bearer " + api_key
    if gate is not None and gate.gap_of(TPDB_BASE) == 0:
        gate.set_gap(TPDB_BASE, TPDB_GAP_MS)
    return request_json(TPDB_BASE + path, "GET", headers, None, timeout_ms, gate, TPDB_BASE,
                        now_ms=now_ms, soft_wait_ms=TPDB_NET_RETRY_MS, http=http)


def tpdb_page(path, api_key, timeout_ms=TAB_PAGE_TIMEOUT_MS, gate=None, http=None, now_ms=None,
              learned=None):
    """单页直取：422 学到更小的页长后，把 URL 里的 per_page 换掉重发一次。"""
    try:
        return tpdb_get(path, api_key, timeout_ms, gate, http, now_ms)
    except SourceError as error:
        if error.status != 422:
            raise
        matched = re.search(r"(per_page=)(\d+)", path)
        learned_value = per_page_from_error(error.body)
        if not matched or int(matched.group(2)) <= learned_value:
            raise
        return tpdb_get(re.sub(r"per_page=\d+", "per_page=%d" % learned_value, path),
                        api_key, timeout_ms, gate, http, now_ms)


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


# ─── 镜像：目录、块键、指纹、落盘（2026-12-11 口径，与旧实现逐字一致）─────────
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
    return sorted(scenes,
                  key=lambda s: (str(s.get("release_date") or ""), str(s.get("id") or "")),
                  reverse=True)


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


def ingest(host, scenes, mode="full", window=None, spill=None, sweep=False,
           scope="perf", extra=None, root=None):
    """把一批原始场景写进某个源（某个口径）的块目录。sync_put 与 sync_fetch 共用。"""
    window = int(window or SYNC_WINDOW_DEFAULT)
    window = max(1, min(window, 3650))
    spill = SYNC_SPILL_DAYS if spill is None else max(0, min(int(spill), 365))

    d = _scope_dir(host, scope, root)
    cat = _load_catalog(d)
    # 窗口标记只跟着「这轮真的覆盖了整个窗口」的轮次走
    if mode != "full" and int(cat.get("windowDays") or 0):
        window = min(int(cat["windowDays"]), window)
    old_meta = {m.get("key"): m for m in (cat.get("chunks") or []) if m.get("key")}

    groups = {}
    for sc in scenes:
        groups.setdefault(_chunk_key((sc or {}).get("release_date")), []).append(sc)

    written, new_meta, skipped, oversized = [], {}, [], []
    dropped = []
    family_old = {}
    for k, m in old_meta.items():
        family_old.setdefault(_base_of(k), {})[k] = m

    for base, group in groups.items():
        fam = family_old.get(base) or {}
        # 预告整块重取：未来日期会被改期/删条目，合并会留下幽灵
        rebuild = bool(fam) and mode == "incr" and not (sweep and base == SYNC_PREVIEW_KEY)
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

        # 这一族里没再出现的分片整块下线
        for k in sorted(fam):
            if k in keep_keys or k in dropped:
                continue
            dropped.append(k)
            try:
                os.remove(_chunk_path(d, k))
            except OSError:
                pass

    # full 的语义是「这一次就是该窗口的全貌」：没出现的块属于源站已删
    if mode != "incr":
        for key in list(old_meta):
            if _base_of(key) in groups or key in dropped:
                continue
            dropped.append(key)
            try:
                os.remove(_chunk_path(d, key))
            except OSError:
                pass
    elif sweep and SYNC_PREVIEW_KEY not in groups:
        for k in [x for x in old_meta if _base_of(x) == SYNC_PREVIEW_KEY and x not in dropped]:
            dropped.append(k)
            try:
                os.remove(_chunk_path(d, k))
            except OSError:
                pass

    # 窗口外（窗口 + 余量）的块整块丢掉，文件一起删
    cutoff = (today() - datetime.timedelta(days=window + spill)).isoformat()
    metas = dict(old_meta)
    metas.update(new_meta)
    kept, pruned = [], []
    for key, m in metas.items():
        if key in dropped:
            continue
        if key != SYNC_PREVIEW_KEY and (m.get("maxDate") or "") and m["maxDate"] < cutoff:
            pruned.append(key)
            try:
                os.remove(_chunk_path(d, key))
            except OSError:
                pass
            continue
        kept.append(m)
    kept.sort(key=lambda m: (m.get("key") == SYNC_PREVIEW_KEY, str(m.get("key") or "")))

    cat = {
        "fm": SYNC_FMT,
        "host": host,
        "scope": scope,
        "windowDays": window,
        "spillDays": spill,
        "generatedAt": int(time.time()),
        "rev": int(cat.get("rev") or 0) + 1,
        "chunks": kept,
    }
    for k, v in (extra or {}).items():
        cat[k] = v
    _write_atomic(_catalog_path(d), _canonical(cat))
    return {
        "host": host,
        "scope": scope,
        "syncMode": mode,
        "rev": cat["rev"],
        "windowDays": window,
        "spillDays": spill,
        "written": written,
        "skipped": skipped,
        "dropped": dropped,
        "pruned": pruned,
        "oversized": oversized,
        "chunks": kept,
    }


def _watermark(d):
    """各块 maxDate 的最大值（预告块不参与，否则水位会被未来日期顶到明天）。"""
    cat = _load_catalog(d)
    days = [m.get("maxDate") for m in (cat.get("chunks") or [])
            if m.get("key") != SYNC_PREVIEW_KEY and m.get("maxDate")]
    return max(days) if days else ""


# ─── 共享 meta（关注 / 忽略 / 性别偏好 / 已读 / 页面偏好）────────────────────
META_NAMES = ("follow", "ignore", "gender", "read", "prefs")
META_MAX_BYTES = 8 * 1024 * 1024


def meta_path(name, root=None):
    d = plugin_data_dir(root)
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, "meta-%s.json" % name)


def meta_empty():
    return {"rev": 0, "updatedAt": 0, "data": None}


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


def do_meta_get(args, root=None):
    name = _norm_meta(_arg(args, "name", ""))
    doc = meta_load(name, root)
    return {"name": name, "rev": doc["rev"], "updatedAt": doc["updatedAt"],
            "data": doc["data"], "ids": _meta_ids(doc["data"])}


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


def do_meta_patch(args, root=None):
    """只给 read 用：浏览器只传本批新增，服务端读旧文件按最大时间戳合并。"""
    name = _norm_meta(_arg(args, "name", ""))
    if name != "read":
        raise ValueError("meta_patch only supports read")
    rev = int(_arg(args, "rev", 0) or 0)
    patch = _arg(args, "data", None)
    if not isinstance(patch, dict):
        raise ValueError("meta_patch data must be an object")
    current = meta_load(name, root)
    current_rev = int(current.get("rev") or 0)
    if rev != current_rev:
        return {"name": name, "ok": False, "stale": True, "rev": current_rev,
                "updatedAt": int(current.get("updatedAt") or 0),
                "ids": _meta_ids(current.get("data"))}
    merged = dict(current.get("data") or {}) if isinstance(current.get("data"), dict) else {}
    for key, at in patch.items():
        try:
            stamp = int(at)
        except (TypeError, ValueError):
            continue
        if stamp >= int(merged.get(key) or 0):
            merged[key] = stamp
    doc = meta_save(name, current_rev + 1, merged, root)
    return {"name": name, "ok": True, "rev": doc["rev"], "updatedAt": doc["updatedAt"],
            "ids": len(merged)}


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
    return {"host": host, "removedFiles": removed}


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
SYNC_BOX_TIMEOUT = 20
SYNC_BOX_TIMEOUT_HEAVY = 35
SYNC_BOX_OVERLAP_DAYS = 1
SYNC_BOX_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
               "(KHTML, like Gecko) Chrome/126.0 Safari/537.36")
TPDB_REST_BASE = "https://api.theporndb.net"
TPDB_PER_PAGE = 25
TPDB_MAX_PAGES = 80
TPDB_MAX_ROWS = 400
TPDB_REST_TIMEOUT = 25
TPDB_REST_BATCH = 20

SYNC_BOX_QUERY = ("query($input:SceneQueryInput!){queryScenes(input:$input){count scenes{%s}}}"
                  % BOX_SCENE_FIELDS)


def host_of_endpoint(endpoint):
    ep = str(endpoint or "").strip().rstrip("/").lower()
    ep = ep.split("://", 1)[-1]
    if ep.endswith("/graphql"):
        ep = ep[: -len("/graphql")]
    return ep


def _box_api(endpoint, api_key, variables, timeout, tries=3, http=None):
    """直连 stash-box。纯读，重试安全（页面内取数才不许重试）。"""
    http = http or _http_json
    url = str(endpoint or "").strip().rstrip("/")
    if not url.endswith("/graphql"):
        url += "/graphql"
    headers = {"Content-Type": "application/json", "Accept": "application/json",
               "ApiKey": api_key or "", "User-Agent": SYNC_BOX_UA}
    payload = json.dumps({"query": SYNC_BOX_QUERY, "variables": variables})
    last = None
    for attempt in range(max(1, tries)):
        try:
            body = http(url, "POST", headers, payload, int(timeout * 1000))
            if isinstance(body, dict) and body.get("errors"):
                raise SourceError("source", "stash-box error: %s" % (body["errors"],))
            return ((body or {}).get("data") or {}).get("queryScenes") or {}
        except SourceError as error:
            last = error
            if error.status and error.status < 500:
                raise
        except Exception as error:  # noqa: BLE001 - 网络层各种异常统一重试
            last = error
        if attempt + 1 < tries:
            time.sleep(1.5 * (attempt + 1))
    raise last if last else RuntimeError("stash-box request failed")


def _box_scenes(endpoint, api_key, box_ids, since, timeout, kind="performers", http=None):
    out = []
    for page in range(1, SYNC_BOX_MAX_PAGES + 1):
        inp = {"per_page": SYNC_BOX_PAGE_SIZE, "page": page, "sort": "DATE", "direction": "DESC"}
        if box_ids:
            inp[kind] = {"value": box_ids, "modifier": "INCLUDES"}
        if since:
            inp["date"] = {"value": since, "modifier": "GREATER_THAN"}
        res = _box_api(endpoint, api_key, {"input": inp}, timeout, http=http)
        rows = res.get("scenes") or []
        out.extend(rows)
        if not rows or len(rows) < SYNC_BOX_PAGE_SIZE:
            break
        if page * SYNC_BOX_PAGE_SIZE >= int(res.get("count") or 0):
            break
    return out


def _tpdb_api(api_key, path, timeout=None, tries=3, http=None):
    http = http or _http_json
    headers = {"Accept": "application/json", "Authorization": "Bearer %s" % (api_key or ""),
               "User-Agent": SYNC_BOX_UA}
    last = None
    for attempt in range(max(1, tries)):
        try:
            return http(TPDB_REST_BASE + path, "GET", headers, None,
                        int((timeout or TPDB_REST_TIMEOUT) * 1000))
        except SourceError as error:
            if error.status == 404:
                return None
            last = error
            if error.status and error.status < 500:
                raise
        except Exception as error:  # noqa: BLE001
            last = error
        if attempt + 1 < tries:
            time.sleep(1.5 * (attempt + 1))
    raise last if last else RuntimeError("TPDB request failed")


def _tpdb_int_id(api_key, kind, uuid, http=None):
    path = ("/sites/" if kind == "studio" else "/performers/") + \
        urllib.parse.quote(str(uuid), safe="")
    data = _tpdb_api(api_key, path, http=http)
    if not isinstance(data, dict):
        return data if isinstance(data, int) else None
    if isinstance(data.get("data"), dict):
        data = data["data"]
    if kind == "studio":
        return data.get("id")
    if data.get("is_parent") is False:
        return None
    return data.get("_id")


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


def _tpdb_scenes(api_key, kind, uuid_ids, since, http=None):
    scenes, seen, skipped = [], set(), []
    pairs = []
    for uid in uuid_ids:
        iid = _tpdb_int_id(api_key, "studio" if kind == "studios" else "performer", uid, http=http)
        if iid is None:
            skipped.append(str(uid))
        else:
            pairs.append((str(uid), iid))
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
            body = _tpdb_api(api_key, path + tail + "&page=%d" % page, http=http)
            rows = ((body or {}).get("data") or []) if isinstance(body, dict) else []
            if not rows:
                break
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
            last_page = int(((body or {}).get("meta") or {}).get("last_page") or 1)
            if page >= last_page:
                break
            page += 1
        if got >= TPDB_MAX_ROWS or page > TPDB_MAX_PAGES:
            truncated = True
    return scenes, skipped, truncated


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
    for row in rows:
        for sid in row.get("stash_ids") or []:
            ep = (sid.get("endpoint") or "").lower()
            box_id = str(sid.get("stash_id") or "").strip()
            if ep and box_id:
                bucket = out.setdefault(ep, [])
                if box_id not in bucket:
                    bucket.append(box_id)
    return out


def do_sync_fetch(args, gql=None, http=None, root=None):
    mode = str(_arg(args, "syncMode", "incr") or "incr").strip().lower()
    mode = "full" if mode == "full" else "incr"
    window = _arg_int(args, "windowDays", SYNC_WINDOW_DEFAULT, 1, 3650)
    spill = _arg_int(args, "spillDays", SYNC_SPILL_DAYS, 0, 365)
    timeout = _arg_int(args, "timeoutSec", SYNC_BOX_TIMEOUT_HEAVY, 5, 120)
    scope = _norm_scope(_arg(args, "scope", "perf"))
    only = str(_arg(args, "host", "") or "").strip().lower()
    kind = "studios" if scope == "studios" else "performers"

    data = gql("{configuration{general{stashBoxes{name endpoint api_key}}}}")
    boxes = ((data.get("configuration") or {}).get("general") or {}).get("stashBoxes") or []
    linked = _linked_ids(gql, scope)
    floor = (today() - datetime.timedelta(days=window)).isoformat()

    results, skipped_boxes = [], []
    for box in boxes:
        ep = (box.get("endpoint") or "").lower()
        host = host_of_endpoint(ep)
        if only and host != only:
            continue
        box_ids = linked.get(ep) or []
        api_key = (box.get("api_key") or "").strip()
        is_tpdb = "theporndb" in host
        if not box_ids or not api_key:
            reason = ("no-favorite-studios" if scope == "studios" else "no-linked-performers") \
                if api_key else "no-api-key"
            skipped_boxes.append({"host": host or ep, "reason": reason})
            continue

        d = _scope_dir(host, scope, root)
        since = floor
        if mode == "incr":
            wm = _watermark(d)
            if wm:
                try:
                    wm_day = min(datetime.date.fromisoformat(wm[:10]), today())
                    since = max(floor, (wm_day - datetime.timedelta(days=SYNC_BOX_OVERLAP_DAYS)).isoformat())
                except ValueError:
                    since = floor

        scenes, seen, batches, failed = [], set(), 0, None
        skipped_ids, truncated = [], False
        if is_tpdb:
            batches = 1
            try:
                scenes, skipped_ids, truncated = _tpdb_scenes(api_key, kind, box_ids, since, http=http)
            except Exception as error:  # noqa: BLE001 - 整轮失败要回报，不吞
                failed = str(error)
        else:
            for i in range(0, len(box_ids), SYNC_PERF_BATCH):
                batches += 1
                try:
                    rows = _box_scenes(ep, api_key, box_ids[i:i + SYNC_PERF_BATCH], since,
                                       timeout, kind=kind, http=http)
                except Exception as error:  # noqa: BLE001
                    failed = str(error)
                    break
                for sc in rows:
                    sid = str((sc or {}).get("id") or "")
                    if sid and sid not in seen:
                        seen.add(sid)
                        scenes.append(sc)
        if failed:
            # 一批失败就整轮作废：宁可这一轮空转，也不写半份数据（水位不动，不会丢）
            results.append({"host": host, "scope": scope, "ok": False, "since": since,
                            "batches": batches, "rows": len(scenes), "error": failed})
            continue

        extra = {}
        if scope == "studios":
            extra["favSig"] = _fav_sig(box_ids)
            extra["favCount"] = len(box_ids)
        if is_tpdb and truncated:
            extra["truncated"] = True
        out = ingest(host, scenes, mode=mode, window=window, spill=spill, sweep=True,
                     scope=scope, extra=extra, root=root)
        row = {"host": host, "scope": scope, "ok": True, "since": since, "batches": batches,
               "rows": len(scenes), "rev": out["rev"], "written": out["written"],
               "skipped": out["skipped"], "dropped": out["dropped"], "pruned": out["pruned"],
               "oversized": out["oversized"],
               "totalRows": sum(c.get("rows") or 0 for c in out["chunks"])}
        if is_tpdb:
            row["via"] = "rest"
            row["skippedIds"] = skipped_ids
            row["truncated"] = truncated
        results.append(row)

    return {"scope": scope, "syncMode": mode, "windowDays": window, "spillDays": spill,
            "sources": results, "skipped": skipped_boxes}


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
        handler = OP_HANDLERS.get(mode)
        if handler is None:
            return dict(base, ok=False, error="Unknown mode: %s" % mode)
        result = dict(base)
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


OP_HANDLERS = {
    "sync_put": do_sync_put,
    "chunk_get": do_chunk_get,
    "meta_get": do_meta_get,
    "meta_put": do_meta_put,
    "meta_patch": do_meta_patch,
    "meta_merge": do_meta_merge,
    "meta_query": do_meta_query,
    "meta_reset": do_meta_reset,
    "maintenance_reset": do_maintenance_reset,
}


def _log(level, message):
    """Stash 的插件日志约定：stderr + \\x01<级别>\\x02 前缀。"""
    print("\x01%s\x02[%s] %s" % (level, PLUGIN_ID, message), file=sys.stderr, flush=True)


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
