"""预告片 / 剧照源站规则引擎（移植自 stashDiscoverLite 的 scrapers 规则）。

规则 JSON 放在 backend/media/rule_data/，按 order 从低到高尝试：第一条匹配场景链接且
后端可达的规则决定结果。只依赖标准库，网络错误按"该规则无结果"处理。
"""
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request

RULES_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "rule_data")
REQUEST_TIMEOUT_S = 25
USER_AGENT = "stashDiscover"
_RULES = None
_PLACEHOLDER_RE = re.compile(r"\{(\w+)\}")
_MATCHES = {}


def load_rules():
    global _RULES
    if _RULES is not None:
        return _RULES
    rules = []
    try:
        names = sorted(os.listdir(RULES_DIR))
    except OSError:
        names = []
    for name in names:
        if not name.endswith(".json"):
            continue
        try:
            with open(os.path.join(RULES_DIR, name), encoding="utf-8") as handle:
                rule = json.load(handle)
        except (OSError, ValueError):
            continue
        if isinstance(rule, dict) and rule.get("id"):
            rules.append(rule)
    rules.sort(key=lambda item: (int(item.get("order") or 100), str(item.get("id") or "")))
    _RULES = rules
    return rules


def reset_rules_for_tests():
    global _RULES
    _RULES = None
    _MATCHES.clear()


def _patterns(rule):
    key = tuple(str(pattern) for pattern in rule.get("match") or [])
    compiled = _MATCHES.get(key)
    if compiled is None:
        compiled = []
        for pattern in key:
            try:
                compiled.append(re.compile(pattern))
            except re.error:
                continue
        _MATCHES[key] = compiled
    return compiled


def _url_of(item):
    return str(item.get("url") if isinstance(item, dict) else item or "")


def match_rule(rule, urls):
    compiled = _patterns(rule)
    for item in urls or []:
        url = _url_of(item)
        for pattern in compiled:
            found = pattern.search(url)
            if found:
                return url, found.groupdict()
    return None


def _fill(template, ctx):
    return _PLACEHOLDER_RE.sub(lambda m: str(ctx.get(m.group(1), "")), str(template or ""))


def _request(url, headers=None, method="GET", timeout=None):
    extra = {"User-Agent": USER_AGENT}
    extra.update({str(k): str(v) for k, v in (headers or {}).items()})
    request = urllib.request.Request(url, headers=extra, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout or REQUEST_TIMEOUT_S) as response:
            body = response.read()
            return response.status, body, response.headers
    except urllib.error.HTTPError as error:
        body = b""
        try:
            body = error.read()[:400]
        except Exception:  # noqa: BLE001
            pass
        return error.code, body, error.headers
    except Exception as error:  # noqa: BLE001
        raise ValueError(str(error)) from error


def _http(url, headers=None, ajax=False):
    extra = dict(headers or {})
    if ajax:
        extra.setdefault("X-Requested-With", "XMLHttpRequest")
    status, body, _headers = _request(url, headers=extra)
    text = body.decode("utf-8", "replace")
    if status != 200:
        raise ValueError("HTTP %s: %s" % (status, text[:120]))
    return text


def _cookie_applies(spec, url):
    try:
        parsed = urllib.parse.urlsplit(url)
        host = (parsed.hostname or "").lower()
        path = parsed.path or "/"
    except ValueError:
        return False
    try:
        declared = urllib.parse.urlsplit(str(spec.get("url") or ""))
    except ValueError:
        declared = None
    domain = str(spec.get("domain") or (declared.hostname if declared else "") or "").strip().lower()
    if not domain or not host:
        return False
    if domain.startswith("."):
        if host != domain[1:] and not host.endswith(domain):
            return False
    elif host != domain:
        return False
    return path.startswith(str(spec.get("path") or "/"))


def _session_request(rule, url, headers, ajax, cookies):
    session = rule.get("session") or {}
    merged = {str(name): str(value) for name, value in (session.get("headers") or {}).items()}
    merged.update(headers or {})
    pairs = {}
    for spec in session.get("cookies") or []:
        if not isinstance(spec, dict):
            continue
        name = str(spec.get("name") or "").strip()
        if name and _cookie_applies(spec, url):
            pairs[name] = str(spec.get("value") or "")
    for name, value in (cookies or {}).items():
        if str(name).strip():
            pairs[str(name)] = str(value)
    if pairs:
        merged["Cookie"] = "; ".join("%s=%s" % (k, v) for k, v in pairs.items())
    return _http(url, headers=merged, ajax=ajax)


def _fetch(rule, spec, ctx):
    if isinstance(spec, str):
        name = spec
        request = (rule.get("requests") or {}).get(name) or {}
    else:
        name = ""
        request = spec or {}
    cache = ctx.setdefault("_requests", {})
    key = "%s:%s" % (rule.get("id"), name) if name else ""
    if key and key in cache:
        return cache[key]
    url = _fill(request.get("url"), ctx)
    headers = {
        str(header): _fill(value, ctx)
        for header, value in (request.get("headers") or {}).items()
    }
    if request.get("session") is True:
        body = _session_request(rule, url, headers, request.get("ajax") is True, request.get("cookies") or {})
    else:
        body = _http(url, headers=headers, ajax=request.get("ajax") is True)
    if key:
        cache[key] = body
    return body


def _json_values(data, path):
    current = [data]
    for part in str(path or "").split("."):
        multi = part.endswith("[*]")
        key = part[:-3] if multi else part
        nxt = []
        for node in current:
            if not isinstance(node, dict):
                continue
            value = node.get(key)
            if multi:
                if isinstance(value, list):
                    nxt.extend(value)
            elif value is not None:
                nxt.append(value)
        current = nxt
    return [value for value in current if isinstance(value, str)]


def _extract(spec, body):
    extract = spec.get("extract") or {}
    if "json" in extract:
        try:
            data = json.loads(body)
        except ValueError:
            return []
        return _json_values(data, extract["json"])
    if "html_regex" in extract:
        pattern = str(extract["html_regex"] or "")
        try:
            found = re.findall(pattern, body)
        except re.error:
            return []
        values = []
        for item in found:
            if isinstance(item, tuple):
                item = item[0] if item else ""
            if isinstance(item, str) and item:
                values.append(item)
        return values
    return []


def _post(values, spec):
    post = spec.get("post") or {}
    steps = []
    for step in post.get("replace") or []:
        regex = str(step.get("regex") or "")
        if not regex:
            continue
        with_ = re.sub(r"\$(\d+)", lambda m: "\\" + m.group(1), str(step.get("with") or ""))
        try:
            steps.append((re.compile(regex), with_))
        except re.error:
            continue
    out = []
    for value in values:
        text = value
        for pattern, with_ in steps:
            text = pattern.sub(with_, text)
        if text:
            out.append(text)
    if post.get("unique"):
        seen = set()
        unique = []
        for value in out:
            if value in seen:
                continue
            seen.add(value)
            unique.append(value)
        out = unique
    limit = post.get("limit")
    if isinstance(limit, int) and limit > 0:
        out = out[:limit]
    return out


def _run_media(rule, spec, ctx):
    if "steps" in spec:
        values = []
        for step in spec.get("steps") or []:
            body = _fetch(rule, step.get("from") or step.get("request") or {}, ctx)
            values = _post(_extract(step, body), step)
            if not values:
                return []
            if step.get("as"):
                ctx[str(step["as"])] = values[0]
                continue
            return values
        return []
    body = _fetch(rule, spec.get("from") or spec.get("request") or {}, ctx)
    return _post(_extract(spec, body), spec)


def _probe(rule, ctx):
    probe = (rule.get("probe") or {}).get("backend") or {}
    name = probe.get("request") if isinstance(probe, dict) else ""
    if not name:
        return True
    try:
        _fetch(rule, str(name), ctx)
        return True
    except Exception:  # noqa: BLE001
        return False


def _fallback(rule, spec, ctx):
    fallback = spec.get("fallback") or {}
    if not fallback:
        return ""
    captures = fallback.get("capture") or {}
    template = str(fallback.get("url") or "")

    def specs_of(value):
        return value if isinstance(value, list) else [value]

    def of_source(value, source):
        return [
            item for item in specs_of(value)
            if isinstance(item, dict) and item.get("from") == source
        ]

    def capture(name, capture_spec):
        source = str(capture_spec.get("from") or "")
        pattern = str(capture_spec.get("regex") or "")
        if not pattern:
            return
        if source == "shots":
            values = [str(url) for url in ctx.get("_shots") or []]
        else:
            body = (ctx.get("_requests") or {}).get("%s:%s" % (rule.get("id"), source))
            if body is None:
                try:
                    body = _fetch(rule, source, ctx)
                except Exception:  # noqa: BLE001
                    body = ""
            values = [str(body)] if body else []
        for value in values:
            try:
                found = re.search(pattern, value)
            except re.error:
                found = None
            if found and found.groups():
                ctx[name] = found.group(1)
                return

    for name, value in captures.items():
        if str(ctx.get(name) or ""):
            continue
        for capture_spec in specs_of(value):
            if not isinstance(capture_spec, dict):
                continue
            if capture_spec.get("from") == "shots":
                continue
            capture(str(name), capture_spec)
            if ctx.get(name):
                break
    for key in _PLACEHOLDER_RE.findall(template):
        if key == "url" or str(ctx.get(key) or "").strip():
            continue
        if of_source(captures.get(key), "shots"):
            continue
        return ""
    if (
        any(of_source(value, "shots") for value in captures.values())
        and not ctx.get("_shots")
        and rule.get("shots")
    ):
        try:
            ctx["_shots"] = _run_media(rule, rule["shots"], ctx)
        except Exception:  # noqa: BLE001
            ctx["_shots"] = []
    for name, value in captures.items():
        if str(ctx.get(name) or ""):
            continue
        for capture_spec in of_source(value, "shots"):
            capture(str(name), capture_spec)
            if ctx.get(name):
                break
    for key in _PLACEHOLDER_RE.findall(template):
        if key != "url" and not str(ctx.get(key) or "").strip():
            return ""
    url = _fill(template, ctx)
    if not url:
        return ""
    headers = {
        str(header): _fill(value, ctx)
        for header, value in (fallback.get("headers") or {}).items()
    }
    method = str(fallback.get("method") or "HEAD").upper()
    try:
        status, _body, _headers = _request(url, headers=headers, method=method)
    except Exception:  # noqa: BLE001
        return ""
    return url if 200 <= status < 300 else ""


def _rule_context(rule, urls):
    match = match_rule(rule, urls)
    if not match:
        return None
    ctx = {"url": match[0]}
    ctx.update(match[1])
    return ctx


def find(urls):
    """探测一条场景链接：返回 {shots, trailer, source, statuses, matchedRule}。"""
    shots = []
    trailer = ""
    source = ""
    matched = ""
    errors = []
    for rule in load_rules():
        ctx = _rule_context(rule, urls)
        if ctx is None:
            continue
        if not _probe(rule, ctx):
            continue
        rule_id = str(rule.get("id") or "")
        if not matched:
            matched = rule_id
        ctx["_shots"] = []
        if not shots and rule.get("shots"):
            try:
                values = _run_media(rule, rule["shots"], ctx)
            except Exception as exc:  # noqa: BLE001
                errors.append("%s shots: %s" % (rule_id, exc))
                values = []
            ctx["_shots"] = values
            if values:
                shots = values
                source = source or rule_id
        if not trailer and rule.get("trailer"):
            try:
                values = _run_media(rule, rule["trailer"], ctx)
            except Exception as exc:  # noqa: BLE001
                errors.append("%s trailer: %s" % (rule_id, exc))
                values = []
            if not values and rule["trailer"].get("fallback"):
                values = [url for url in [_fallback(rule, rule["trailer"], ctx)] if url]
            if values:
                trailer = values[0]
                source = source or rule_id
        if shots and trailer:
            break
    return {
        "shots": shots,
        "trailer": trailer,
        "source": source,
        "matchedRule": matched,
        "errors": errors,
    }


def host_matches(url, hosts):
    try:
        host = (urllib.parse.urlsplit(str(url or "")).hostname or "").lower()
    except ValueError:
        return False
    for item in hosts or []:
        suffix = str(item or "").strip().lower().lstrip(".")
        if suffix and (host == suffix or host.endswith("." + suffix)):
            return True
    return False


def shots_policy(url):
    for rule in load_rules():
        shots = rule.get("shots") or {}
        if host_matches(url, shots.get("hosts")):
            return {
                "rule": str(rule.get("id") or ""),
                "headers": dict(shots.get("headers") or {}),
                "cache": str(shots.get("cache") or "auto"),
            }
    return None


def trailer_policy(url):
    for rule in load_rules():
        trailer = rule.get("trailer") or {}
        if host_matches(url, trailer.get("hosts")):
            return {
                "rule": str(rule.get("id") or ""),
                "headers": dict(trailer.get("headers") or {}),
            }
    return None


def trailer_only(urls):
    for rule in load_rules():
        ctx = _rule_context(rule, urls)
        if ctx is None or not rule.get("trailer"):
            continue
        if not _probe(rule, ctx):
            continue
        try:
            values = _run_media(rule, rule["trailer"], ctx)
        except Exception:  # noqa: BLE001
            values = []
        if values:
            return values[0]
        if rule["trailer"].get("fallback"):
            found = _fallback(rule, rule["trailer"], ctx)
            if found:
                return found
    return ""


def now_ms():
    return int(time.time() * 1000)
