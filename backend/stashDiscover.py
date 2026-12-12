# -*- coding: utf-8 -*-
"""stashDiscover 后端入口。

P2 起这里多了「源接入层」：端点归一化、按源排队与 429 退避、stash-box GraphQL 与
TPDB REST 的取数。语义与前端 `src/api/box.ts` / `src/core/ratelimit.ts` 一一对应
（两份实现，各自有测试）。仍是单文件：dist 只拷这一个 py，不做构建期拼接。
"""
import json
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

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
