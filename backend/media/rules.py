"""预告片 / 剧照源站规则引擎（移植自 stashDiscoverLite 的 scrapers 规则）。

规则 JSON 放在 backend/media/rule_data/，按 order 从低到高尝试：第一条匹配场景链接且
后端可达的规则决定结果。只依赖标准库，网络错误按"该规则无结果"处理。
"""
import hashlib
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


def rules_signature():
    """规则文件内容签名：规则变更后，旧探测缓存自动失效重查一次。"""
    digest = hashlib.sha256()
    try:
        names = sorted(os.listdir(RULES_DIR))
    except OSError:
        names = []
    for name in names:
        if not name.endswith(".json"):
            continue
        try:
            with open(os.path.join(RULES_DIR, name), "rb") as handle:
                data = handle.read()
        except OSError:
            continue
        digest.update(name.encode("utf-8"))
        digest.update(b"\0")
        digest.update(data)
        digest.update(b"\0")
    return digest.hexdigest()[:16]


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


PROXY_ATTEMPT_TIMEOUT_S = 8


def normalize_proxy(value):
    """归一化 HTTP/HTTPS 代理地址；空值或非法 / 非 HTTP(S) 代理返回空串（直连）。"""
    text = str(value or "").strip()
    if not text:
        return ""
    if "://" not in text:
        text = "http://" + text
    try:
        parsed = urllib.parse.urlsplit(text)
        # 访问 port 会校验端口合法性（非法端口在这里抛 ValueError）
        _ = parsed.port
    except ValueError:
        return ""
    if parsed.scheme.lower() not in ("http", "https") or not parsed.hostname:
        return ""
    return text.rstrip("/")


def open_url(url, headers=None, method="GET", timeout=None, proxy="", proxy_timeout=None):
    """代理优先、连接失败回退直连。目标返回的 HTTPError 视为已响应，不重试直连。"""
    timeout = timeout or REQUEST_TIMEOUT_S
    proxy_url = normalize_proxy(proxy)
    if proxy_url:
        request = urllib.request.Request(url, headers=dict(headers or {}), method=method)
        try:
            opener = urllib.request.build_opener(
                urllib.request.ProxyHandler({"http": proxy_url, "https": proxy_url})
            )
            attempt = proxy_timeout if proxy_timeout is not None else PROXY_ATTEMPT_TIMEOUT_S
            return opener.open(request, timeout=min(timeout, attempt))
        except urllib.error.HTTPError:
            raise
        except Exception:  # noqa: BLE001
            pass
    request = urllib.request.Request(url, headers=dict(headers or {}), method=method)
    return urllib.request.urlopen(request, timeout=timeout)


def _request(url, headers=None, method="GET", timeout=None, proxy=""):
    extra = {"User-Agent": USER_AGENT}
    extra.update({str(k): str(v) for k, v in (headers or {}).items()})
    try:
        with open_url(
            url,
            headers=extra,
            method=method,
            timeout=timeout or REQUEST_TIMEOUT_S,
            proxy=proxy,
        ) as response:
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


def _http(url, headers=None, ajax=False, proxy=""):
    extra = dict(headers or {})
    if ajax:
        extra.setdefault("X-Requested-With", "XMLHttpRequest")
    status, body, _headers = _request(url, headers=extra, proxy=proxy)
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


def _session_request(rule, url, headers, ajax, cookies, proxy=""):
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
    return _http(url, headers=merged, ajax=ajax, proxy=proxy)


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
    proxy = str(ctx.get("_proxy") or "")
    if request.get("session") is True:
        body = _session_request(rule, url, headers, request.get("ajax") is True, request.get("cookies") or {}, proxy=proxy)
    else:
        body = _http(url, headers=headers, ajax=request.get("ajax") is True, proxy=proxy)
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
    out = []
    for value in current:
        if isinstance(value, str):
            out.append(value)
        elif isinstance(value, (int, float)) and not isinstance(value, bool):
            out.append(str(value))
    return out


def _extract(spec, body):
    extract = spec.get("extract") or {}
    if "json" in extract:
        try:
            data = json.loads(body)
        except ValueError:
            return []
        paths = extract["json"] if isinstance(extract["json"], list) else [extract["json"]]
        # 多个路径按顺序取第一个非空结果（合集名：日文 → 英文 → 通用名）
        for path in paths:
            values = _json_values(data, path)
            if values:
                return values
        return []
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


def _resolve_url(url, spec, proxy=""):
    """按规则配置的多步页面解析把页面型 URL 换成直链；失败保留原 URL。"""
    resolve = spec.get("resolve") or {}
    if not isinstance(resolve, dict) or not resolve or not url:
        return url
    match = str(resolve.get("match") or "")
    if match:
        try:
            if not re.search(match, url):
                return url
        except re.error:
            return url
    base_headers = {str(name): str(value) for name, value in (resolve.get("headers") or {}).items()}
    ctx = {"url": url}
    current = url
    for step in resolve.get("steps") or []:
        if not isinstance(step, dict):
            continue
        ctx["value"] = current
        target = _fill(step.get("url") or "{value}", ctx)
        headers = {name: _fill(value, ctx) for name, value in base_headers.items()}
        headers.update(
            {str(name): _fill(value, ctx) for name, value in (step.get("headers") or {}).items()}
        )
        try:
            body = _http(target, headers=headers, proxy=proxy)
        except Exception:  # noqa: BLE001
            return url
        values = _post(_extract(step, body), step)
        if not values:
            return url
        current = values[0]
        alias = str(step.get("as") or "").strip()
        if alias:
            ctx[alias] = current
    return current


def _probe(rule, ctx):
    probe = (rule.get("probe") or {}).get("backend") or {}
    name = probe.get("request") if isinstance(probe, dict) else ""
    if not name:
        return True
    try:
        _fetch(rule, str(name), ctx)
        return True
    except Exception as exc:  # noqa: BLE001
        ctx["_probeError"] = str(exc)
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
        status, _body, _headers = _request(
            url,
            headers=headers,
            method=method,
            proxy=str(ctx.get("_proxy") or ""),
        )
    except Exception:  # noqa: BLE001
        return ""
    return url if 200 <= status < 300 else ""


def _pad_id(value, width):
    """把 `SSIS-001` / `ssis001` 归一成 r18 的 content_id（字母小写 + 数字补零）。"""
    text = "".join(ch for ch in str(value or "") if ch.isalnum())
    found = re.match(r"^([A-Za-z]+)(\d+)$", text)
    if not found:
        return str(value or "")
    return found.group(1).lower() + found.group(2).zfill(int(width))


def _rule_context(rule, urls):
    match = match_rule(rule, urls)
    if not match:
        return None
    ctx = {"url": match[0]}
    ctx.update(match[1])
    if rule.get("id_pad") and ctx.get("id"):
        ctx["id"] = _pad_id(ctx["id"], int(rule["id_pad"]))
    return ctx


def _rule_contexts(rule, urls):
    """同一规则的每个匹配链接各生成一份上下文（按 url/id 去重，保持顺序）。"""
    out = []
    seen = set()
    for item in urls or []:
        url = _url_of(item)
        found = None
        for pattern in _patterns(rule):
            found = pattern.search(url)
            if found:
                break
        if not found:
            continue
        ctx = {"url": url}
        ctx.update(found.groupdict())
        if rule.get("id_pad") and ctx.get("id"):
            ctx["id"] = _pad_id(ctx["id"], int(rule["id_pad"]))
        key = (url, str(ctx.get("id") or ""))
        if key in seen:
            continue
        seen.add(key)
        out.append(ctx)
    return out


def find(urls, proxy="", want_shots=True, want_trailer=True):
    """探测一条场景链接：返回 {shots, trailer, source, statuses, matchedRule}。"""
    shots = []
    trailer = ""
    source = ""
    matched = ""
    errors = []
    proxy_url = normalize_proxy(proxy)
    if not want_shots and not want_trailer:
        return {
            "shots": [],
            "trailer": "",
            "source": "",
            "matchedRule": "",
            "errors": [],
        }
    for rule in load_rules():
        ctx = _rule_context(rule, urls)
        if ctx is None:
            continue
        ctx["_proxy"] = proxy_url
        if not _probe(rule, ctx):
            if ctx.get("_probeError"):
                errors.append("%s probe: %s" % (rule.get("id") or "", ctx["_probeError"]))
            continue
        rule_id = str(rule.get("id") or "")
        if not matched:
            matched = rule_id
        ctx["_shots"] = []
        if want_shots and not shots and rule.get("shots"):
            try:
                values = _run_media(rule, rule["shots"], ctx)
            except Exception as exc:  # noqa: BLE001
                errors.append("%s shots: %s" % (rule_id, exc))
                values = []
            ctx["_shots"] = values
            if values:
                shots = values
                source = source or rule_id
        if want_trailer and not trailer and rule.get("trailer"):
            try:
                values = _run_media(rule, rule["trailer"], ctx)
            except Exception as exc:  # noqa: BLE001
                errors.append("%s trailer: %s" % (rule_id, exc))
                values = []
            if not values and rule["trailer"].get("fallback"):
                values = [url for url in [_fallback(rule, rule["trailer"], ctx)] if url]
            if values:
                trailer = _resolve_url(values[0], rule["trailer"], proxy=proxy_url)
                source = source or rule_id
        if (not want_shots or shots) and (not want_trailer or trailer):
            break
    return {
        "shots": shots,
        "trailer": trailer,
        "source": source,
        "matchedRule": matched,
        "errors": errors,
    }


def _cover_of(rule, ctx):
    """封面候选：竖版 / 横版模板优先，规则直接抽到的 URL 进通用候选。"""
    cover = rule.get("cover") or {}
    out = {"portrait": [], "landscape": [], "candidates": []}
    templates = cover.get("templates") or {}
    for key in ("portrait", "landscape"):
        for template in templates.get(key) or []:
            url = _fill(template, ctx)
            if url and url not in out[key]:
                out[key].append(url)
    sources = []
    if cover.get("from") or cover.get("extract"):
        sources.append(cover)
    fallback = cover.get("fallback")
    if isinstance(fallback, dict) and fallback:
        merged = dict(fallback)
        merged.setdefault("from", cover.get("from") or cover.get("request") or "")
        sources.append(merged)
    for spec in sources:
        try:
            values = _run_media(rule, spec, ctx)
        except Exception:  # noqa: BLE001 - 封面缺一个来源不影响剧照
            values = []
        for url in values:
            if url and url not in out["candidates"]:
                out["candidates"].append(url)
    return out


def _cover_filled(cover):
    return bool(cover.get("portrait") or cover.get("landscape") or cover.get("candidates"))


def _merge_cover(dest, src):
    for key in ("portrait", "landscape", "candidates"):
        for url in (src or {}).get(key) or []:
            if url and url not in dest[key]:
                dest[key].append(url)


def _series_of(rule, ctx):
    series = rule.get("series") or {}
    out = {"id": "", "name": ""}
    for key in ("id", "name"):
        spec = series.get(key)
        if not isinstance(spec, dict) or not (spec.get("from") or spec.get("extract")):
            continue
        try:
            values = _run_media(rule, spec, ctx)
        except Exception:  # noqa: BLE001
            values = []
        out[key] = str(values[0]).strip() if values else ""
    return out


def discover(urls):
    """补档关联用：按场景链接一次带出剧照 / 封面 / 合集（不查预告片）。

    多条规则都匹配时，剧照 / 封面先到的非空结果生效；系列优先日文原文（规则
    `series.lang == "ja"`），同语种以内先到的非空结果生效。单条规则内部各请求走
    `_requests` 缓存，probe 的请求不会被重复发。
    """
    shots = []
    cover = {"portrait": [], "landscape": [], "candidates": []}
    series = {"id": "", "name": ""}
    series_rank = 0
    source = ""
    matched = ""
    errors = []
    for rule in load_rules():
        contexts = _rule_contexts(rule, urls)
        if not contexts:
            continue
        probed = []
        for ctx in contexts:
            if _probe(rule, ctx):
                probed.append(ctx)
        # 同一规则可能命中多个链接（如 r18 的 mono / digital 两个 id）：
        # 剧照/合集用第一条可达上下文；封面把每条可达上下文的候选并起来。
        rule_id = str(rule.get("id") or "")
        if not probed:
            continue
        if not matched:
            matched = rule_id
        ctx = probed[0]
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
        if rule.get("cover") and not _cover_filled(cover):
            rule_cover = {"portrait": [], "landscape": [], "candidates": []}
            for cover_ctx in probed:
                try:
                    found = _cover_of(rule, cover_ctx)
                except Exception as exc:  # noqa: BLE001
                    errors.append("%s cover: %s" % (rule_id, exc))
                    found = None
                if found:
                    _merge_cover(rule_cover, found)
            if _cover_filled(rule_cover):
                cover = rule_cover
        if rule.get("series"):
            for series_ctx in probed:
                try:
                    found_series = _series_of(rule, series_ctx)
                except Exception as exc:  # noqa: BLE001
                    errors.append("%s series: %s" % (rule_id, exc))
                    found_series = None
                if found_series and (found_series["id"] or found_series["name"]):
                    rank = 2 if str((rule.get("series") or {}).get("lang") or "") == "ja" else 1
                    if not (series["id"] or series["name"]) or rank > series_rank:
                        series = found_series
                        series_rank = rank
    return {
        "shots": shots,
        "cover": cover,
        "series": series,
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


def now_ms():
    return int(time.time() * 1000)
