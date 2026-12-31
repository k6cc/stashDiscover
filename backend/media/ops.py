"""媒体 op：探测、预告片下载 task、缓存台账/状态、预取名单快照。"""
import os
import time
import urllib.error
import urllib.request
import uuid

from . import rules, store
from . import worker as media_worker

IMAGE_TIMEOUT_S = 20
TRAILER_TIMEOUT_S = 60
TRAILER_PROXY_TIMEOUT_S = 10
TRAILER_CHUNK = 1024 * 256
SHOT_MAX_BYTES = 30 * 1024 * 1024
MEDIA_LOG_MAX = 256 * 1024
SERVE_UNAVAILABLE_DETAIL = "media cache directory is not writable"


def _local_log(data_dir, message):
    """媒体错误写插件数据目录 media.log（不刷 Stash 日志页），256KB 轮转为 .1。"""
    line = "%s %s\n" % (
        time.strftime("%Y-%m-%d %H:%M:%S"),
        str(message).replace("\r", " ").replace("\n", " "),
    )
    try:
        os.makedirs(data_dir, exist_ok=True)
        path = os.path.join(data_dir, "media.log")
        if os.path.isfile(path) and os.path.getsize(path) > MEDIA_LOG_MAX:
            os.replace(path, path + ".1")
        with open(path, "a", encoding="utf-8") as handle:
            handle.write(line)
    except OSError:
        pass


def _prepare_serve(data_dir, plugin_dir):
    try:
        store.ensure_serve_link(data_dir, plugin_dir)
        return True
    except OSError as exc:
        _local_log(data_dir, "serve link unavailable: %s" % exc)
        return False


def _int(value, fallback=0):
    try:
        return int(value)
    except (TypeError, ValueError):
        return fallback


def _source_key(args):
    return str(args.get("source") or args.get("host") or "").strip().lower()


def _trailer_proxy(args):
    value = args.get("proxy")
    if value is None:
        value = args.get("trailer_proxy")
    if value is None:
        value = args.get("trailerProxy")
    return rules.normalize_proxy(value)


def _widen_response_timeout(response, timeout):
    """代理阶段用短连接超时；连上后恢复正常读取超时（私有属性访问失败时忽略）。"""
    try:
        response.fp.raw._sock.settimeout(timeout)
    except Exception:  # noqa: BLE001
        pass


def _scene_id(args):
    return str(args.get("scene_id") or args.get("sceneId") or "").strip()


def _entry_key(source, scene_id):
    return "%s|%s" % (source, scene_id)


def _normalize_links(value):
    out = []
    if isinstance(value, list):
        for item in value:
            url = item.get("url") if isinstance(item, dict) else item
            text = str(url or "").strip()
            if text:
                out.append({"url": text})
    return out


def _download_image(url, headers):
    request_headers = {"User-Agent": "stashDiscover"}
    request_headers.update({str(k): str(v) for k, v in (headers or {}).items()})
    request = urllib.request.Request(url, headers=request_headers)
    with urllib.request.urlopen(request, timeout=IMAGE_TIMEOUT_S) as response:
        content_type = str(response.headers.get("Content-Type") or "").lower()
        data = response.read(SHOT_MAX_BYTES + 1)
        if len(data) > SHOT_MAX_BYTES:
            raise ValueError("image too large")
        return data, content_type


def _ext_for_type(content_type, url=""):
    if "png" in content_type:
        return ".png"
    if "webp" in content_type:
        return ".webp"
    if "gif" in content_type:
        return ".gif"
    lower = url.lower().split("?")[0]
    for ext in (".jpg", ".jpeg", ".png", ".webp", ".gif"):
        if lower.endswith(ext):
            return ".jpg" if ext == ".jpeg" else ext
    return ".jpg"


def _ttl_for(state, persist):
    return store.media_ttl_ms(state, persist)


def _shot_plan(state, data_dir, source_urls, persist, now, force_local=False, allow_local=True):
    """检查每张剧照是否需要本地化/是否已有有效本地文件；返回 (计划, 待下载列表)。"""
    plan = []
    downloads = []
    files = state.get("files") or {}
    for url in source_urls[: store.MAX_SHOTS]:
        text = str(url or "").strip()
        if not text:
            continue
        if not allow_local:
            plan.append({"url": text, "local": False})
            continue
        policy = rules.shots_policy(text) or {}
        needs_local = force_local or policy.get("cache") == "always" or bool(policy.get("headers"))
        if not needs_local:
            plan.append({"url": text, "local": False})
            continue
        fid = store.file_id("shot", text)
        record = files.get(fid)
        rel_path = str((record or {}).get("relPath") or "")
        expires_at = (
            store.effective_expiry_ms(state, record)
            if isinstance(record, dict)
            else 0
        )
        if (
            isinstance(record, dict)
            and record.get("status") == "ok"
            and rel_path
            and os.path.exists(store.asset_path(data_dir, rel_path))
            and expires_at > now
        ):
            plan.append({"url": text, "local": True, "existing": rel_path, "record": record})
            continue
        plan.append({"url": text, "local": True})
        downloads.append((text, policy.get("headers") or {}))
    return plan, downloads


def _local_shot_rel(state, data_dir, shot_url, now):
    record = (state.get("files") or {}).get(store.file_id("shot", shot_url))
    if not isinstance(record, dict) or record.get("status") != "ok":
        return ""
    rel_path = str(record.get("relPath") or "")
    if not rel_path or store.effective_expiry_ms(state, record) <= now:
        return ""
    if not os.path.exists(store.asset_path(data_dir, rel_path)):
        return ""
    return rel_path


def _write_shot_file(data_dir, state, shot_url, pair, persist, now):
    """把已下载的剧照写入缓存目录与 files 台账；失败返回空串。"""
    data, content_type = pair
    ext = _ext_for_type(content_type, shot_url)
    rel_path = "shots/" + store.file_name(shot_url, ext)
    target = store.asset_path(data_dir, rel_path)
    try:
        os.makedirs(os.path.dirname(target), exist_ok=True)
        tmp = target + ".tmp-%d" % os.getpid()
        with open(tmp, "wb") as handle:
            handle.write(data)
        os.replace(tmp, target)
    except OSError:
        return ""
    ttl = _ttl_for(state, persist)
    state.setdefault("files", {})[store.file_id("shot", shot_url)] = {
        "kind": "shot",
        "relPath": rel_path,
        "sourceUrl": shot_url,
        "bytes": len(data),
        "fetchedAt": now,
        "expiresAt": now + ttl,
        "lastAccessAt": now,
        "status": "ok",
    }
    return rel_path


def _shot_job_for_key(state, key):
    job = state.get("shotJob")
    if isinstance(job, dict) and str(job.get("key") or "") == key:
        return job
    return None


def _shot_job_pending_urls(job):
    if not isinstance(job, dict) or str(job.get("status") or "") == "done":
        return set()
    failed = {str(url) for url in job.get("failed") or []}
    return {str(url) for url in job.get("urls") or [] if str(url) not in failed}


def media_probe(args, plugin_dir, data_dir):
    source = _source_key(args)
    scene_id = _scene_id(args)
    links = _normalize_links(args.get("links"))
    want_trailer = args.get("enable_trailer") is not False
    want_shots = args.get("enable_shots") is not False
    persist = args.get("persist") is not False
    force = args.get("force") is True
    poll_only = args.get("poll") is True
    prefetch_mode = args.get("prefetch") is True
    serve_ready = args.get("_serve_ready", True) is not False
    proxy = _trailer_proxy(args) if want_trailer else ""
    key = _entry_key(source, scene_id)
    if not source or not scene_id:
        return {"ok": False, "error": "missing source or scene_id"}
    if not want_trailer and not want_shots:
        return {
            "key": key,
            "trailerUrl": "",
            "trailerStatus": "off",
            "shots": [],
            "shotsLocal": [],
            "shotsStatus": "off",
            "checkedAt": 0,
            "cached": False,
            "sourceRule": "",
        }

    now = store.now_ms()
    fingerprint = store.link_hash(links)
    rule_sig = rules.rules_signature()
    with store.edit_state(data_dir) as state:
        cfg_now = store.normalize_config(state.get("config"))
        force_local = bool(
            serve_ready
            and persist
            and cfg_now["persistent"]
            and ((not prefetch_mode) or cfg_now.get("prefetchDownload") is True)
        )
        entry = (state.get("entries") or {}).get(key)
        if isinstance(entry, dict) and not force:
            probe_ttl = store.probe_ttl_ms(state, entry)
            fresh = now - _int(entry.get("checkedAt")) < probe_ttl
            same_links = str(entry.get("linkHash") or "") == fingerprint
            same_rules = str(entry.get("ruleSig") or "") == rule_sig
            probed = entry.get("probed") if isinstance(entry.get("probed"), dict) else {}
            covers = (not want_trailer or probed.get("trailer") is True) and (
                not want_shots or probed.get("shots") is True
            )
            if fresh and same_links and same_rules and covers:
                shots = []
                shots_local_flags = []
                shots_pending_flags = []
                shots_status = str(entry.get("shotsStatus") or "none")
                missing_local = False
                if want_shots and shots_status == "ok":
                    if not serve_ready:
                        shots = [str(url) for url in entry.get("shots") or []]
                        shots_local_flags = [False] * len(shots)
                        shots_pending_flags = [False] * len(shots)
                    else:
                        local = entry.get("shotsLocal") if isinstance(entry.get("shotsLocal"), dict) else {}
                        job = _shot_job_for_key(state, key)
                        job_pending = _shot_job_pending_urls(job)
                        for url in entry.get("shots") or []:
                            shot_url = str(url)
                            rel = local.get(shot_url) if isinstance(local, dict) else None
                            if rel:
                                if os.path.exists(store.asset_path(data_dir, str(rel))):
                                    shots.append(store.asset_url(str(rel)))
                                    shots_local_flags.append(True)
                                    shots_pending_flags.append(False)
                                    continue
                                # 本地文件被清掉：按未本地化继续判断
                            if force_local:
                                if job is not None:
                                    if str(job.get("status") or "") != "done":
                                        pending = shot_url in job_pending
                                        shots.append(shot_url)
                                        shots_local_flags.append(False)
                                        shots_pending_flags.append(pending)
                                        continue
                                    if poll_only:
                                        # 轮询到失败 / 下载结束：停止转圈并退回源 URL
                                        shots.append(shot_url)
                                        shots_local_flags.append(False)
                                        shots_pending_flags.append(False)
                                        continue
                                    # 手动重新打开遇到失败 / 缺失：重新探测并重试一轮
                                    missing_local = True
                                    break
                                if poll_only:
                                    shots.append(shot_url)
                                    shots_local_flags.append(False)
                                    shots_pending_flags.append(False)
                                    continue
                                missing_local = True
                                break
                            if rel:
                                missing_local = True
                                break
                            shots.append(shot_url)
                            shots_local_flags.append(False)
                            shots_pending_flags.append(False)
                if not missing_local:
                    return {
                        "key": key,
                        "trailerUrl": str(entry.get("trailerUrl") or "") if want_trailer else "",
                        "trailerStatus": str(entry.get("trailerStatus") or "none")
                        if want_trailer
                        else "off",
                        "shots": shots,
                        "shotsLocal": shots_local_flags if want_shots else [],
                        "shotsPending": shots_pending_flags if want_shots else [],
                        "shotsStatus": shots_status if want_shots else "off",
                        "checkedAt": _int(entry.get("checkedAt")),
                        "cached": True,
                        "sourceRule": str(entry.get("sourceRule") or ""),
                    }

        found = {"shots": [], "trailer": "", "source": "", "matchedRule": "", "errors": []}
    if links:
        try:
            found = rules.find(
                links,
                proxy=proxy,
                want_shots=want_shots,
                want_trailer=want_trailer,
            )
        except Exception as exc:  # noqa: BLE001
            found["errors"] = [str(exc)]
    matched = str(found.get("matchedRule") or "")
    trailer_url = str(found.get("trailer") or "")
    shots_src = [str(url) for url in (found.get("shots") or []) if str(url or "").strip()]
    trailer_status = "ok" if trailer_url else ("none" if matched else "nosource")
    shots_status = "ok" if shots_src else ("none" if matched else "nosource")
    if found.get("errors") and not trailer_url and not shots_src:
        trailer_status = "error" if want_trailer else "off"
        shots_status = "error" if want_shots else "off"
    if not want_trailer:
        trailer_url = ""
        trailer_status = "off"
    if not want_shots:
        shots_src = []
        shots_status = "off"

    # 剧照本地化：持久缓存 + 手动查看时后台逐张下载，当前请求立即返回；
    # 预取仍同步完成。先短锁读已有记录，再锁外下载图片，最后短锁写文件与台账。
    plan = []
    downloaded = {}
    pending_downloads = []
    async_shots = False
    if want_shots and shots_status == "ok":
        with store.lock(data_dir):
            snapshot = store.load_state(data_dir)
            cfg_now = store.normalize_config(snapshot.get("config"))
            force_local = bool(
                serve_ready
                and persist
                and cfg_now["persistent"]
                and ((not prefetch_mode) or cfg_now.get("prefetchDownload") is True)
            )
            plan, pending_downloads = _shot_plan(
                snapshot,
                data_dir,
                shots_src,
                persist,
                now,
                force_local=force_local,
                allow_local=serve_ready,
            )
        async_shots = bool(
            serve_ready and force_local and (not prefetch_mode) and pending_downloads
        )
        if not async_shots:
            for shot_url, headers in pending_downloads:
                try:
                    downloaded[shot_url] = _download_image(shot_url, headers)
                except Exception:  # noqa: BLE001
                    # 本地化失败退回源 URL，不阻塞其余剧照。
                    continue

    pending_urls = [shot_url for shot_url, _ in pending_downloads] if async_shots else []
    pending_set = set(pending_urls)
    result = {}
    spawn_gen = ""
    with store.edit_state(data_dir) as state:
        shots_local = {}
        shots_final = []
        shots_local_flags = []
        shots_pending_flags = []
        if want_shots and shots_status == "ok":
            for item in plan:
                shot_url = item["url"]
                if not item.get("local"):
                    shots_final.append(shot_url)
                    shots_local_flags.append(False)
                    shots_pending_flags.append(False)
                    continue
                existing = item.get("existing")
                if existing:
                    record = item.get("record")
                    if isinstance(record, dict):
                        record["lastAccessAt"] = now
                    shots_local[shot_url] = existing
                    shots_final.append(store.asset_url(existing))
                    shots_local_flags.append(True)
                    shots_pending_flags.append(False)
                    continue
                if shot_url in pending_set:
                    shots_final.append(shot_url)
                    shots_local_flags.append(False)
                    shots_pending_flags.append(True)
                    continue
                pair = downloaded.get(shot_url)
                if pair is None:
                    shots_final.append(shot_url)
                    shots_local_flags.append(False)
                    shots_pending_flags.append(False)
                    continue
                rel_path = _write_shot_file(data_dir, state, shot_url, pair, persist, now)
                if not rel_path:
                    shots_final.append(shot_url)
                    shots_local_flags.append(False)
                    shots_pending_flags.append(False)
                    continue
                shots_local[shot_url] = rel_path
                shots_final.append(store.asset_url(rel_path))
                shots_local_flags.append(True)
                shots_pending_flags.append(False)

        existing_entry = (state.get("entries") or {}).get(key)
        base_entry = {}
        if (
            isinstance(existing_entry, dict)
            and str(existing_entry.get("linkHash") or "") == fingerprint
            and str(existing_entry.get("ruleSig") or "") == rule_sig
        ):
            base_entry = dict(existing_entry)
        trailer_failed = want_trailer and trailer_status == "error"
        shots_failed = want_shots and shots_status == "error"
        probed = dict(base_entry.get("probed") or {})
        if want_trailer and not trailer_failed:
            probed["trailer"] = True
        if want_shots and not shots_failed:
            probed["shots"] = True
        new_entry = dict(base_entry)
        new_entry.update(
            {
                "source": source,
                "sceneId": scene_id,
                "linkHash": fingerprint,
                "ruleSig": rule_sig,
                "checkedAt": now,
                "probed": probed,
                "sourceRule": str(found.get("source") or base_entry.get("sourceRule") or ""),
            }
        )
        if want_trailer:
            if trailer_failed:
                new_entry.setdefault("trailerUrl", "")
                new_entry.setdefault("trailerStatus", "none")
            else:
                new_entry["trailerUrl"] = trailer_url
                new_entry["trailerStatus"] = trailer_status
        else:
            new_entry.setdefault("trailerUrl", "")
            new_entry.setdefault("trailerStatus", "none")
        if want_shots:
            if shots_failed:
                new_entry.setdefault("shots", [])
                new_entry.setdefault("shotsStatus", "none")
                new_entry.setdefault("shotsLocal", {})
            else:
                new_entry["shots"] = shots_src
                new_entry["shotsStatus"] = shots_status
                new_entry["shotsLocal"] = shots_local
        else:
            new_entry.setdefault("shots", [])
            new_entry.setdefault("shotsStatus", "none")
            new_entry.setdefault("shotsLocal", {})
        state.setdefault("entries", {})[key] = new_entry
        if want_shots and shots_status == "ok" and pending_urls:
            existing_job = state.get("shotJob")
            reuse = (
                isinstance(existing_job, dict)
                and str(existing_job.get("key") or "") == key
                and str(existing_job.get("status") or "") == "running"
                and list(existing_job.get("urls") or []) == pending_urls
            )
            if reuse:
                spawn_gen = str(existing_job.get("gen") or "")
            else:
                gen = uuid.uuid4().hex
                state["shotJob"] = {
                    "gen": gen,
                    "key": key,
                    "source": source,
                    "sceneId": scene_id,
                    "urls": pending_urls,
                    "failed": [],
                    "status": "running",
                    "persist": persist,
                    "createdAt": now,
                }
                spawn_gen = gen
        result = {
            "key": key,
            "trailerUrl": trailer_url,
            "trailerStatus": trailer_status,
            "shots": shots_final,
            "shotsLocal": shots_local_flags if want_shots else [],
            "shotsPending": shots_pending_flags if want_shots else [],
            "shotsStatus": shots_status,
            "checkedAt": now,
            "cached": False,
            "sourceRule": new_entry["sourceRule"],
        }
    if spawn_gen:
        try:
            from . import shot_worker

            shot_worker.ensure_shot_worker(plugin_dir, data_dir, spawn_gen)
        except Exception:  # noqa: BLE001
            # 拉起失败不影响本次返回；前端下次探测/轮询会再次尝试。
            pass
    return result


def media_trailer_ensure(args, plugin_dir, data_dir):
    url = str(args.get("trailer_url") or args.get("url") or "").strip()
    if not url:
        return {"status": "none", "url": "", "bytes": 0, "totalBytes": 0}
    if args.get("_serve_ready", True) is False:
        # 无法建立本地静态目录链接时退回源地址直接播放，不落无效本地文件。
        return {"status": "ok", "url": url, "bytes": 0, "totalBytes": 0}
    force = args.get("force") is True
    now = store.now_ms()
    with store.edit_state(data_dir) as state:
        fid = store.file_id("trailer", url)
        record = (state.get("files") or {}).get(fid)
        if isinstance(record, dict):
            status = str(record.get("status") or "")
            rel_path = str(record.get("relPath") or "")
            path = store.asset_path(data_dir, rel_path) if rel_path else ""
            expires_at = store.effective_expiry_ms(state, record)
            if status == "ok" and rel_path and os.path.exists(path) and expires_at > now:
                record["lastAccessAt"] = now
                return {
                    "status": "ok",
                    "url": store.asset_url(rel_path),
                    "bytes": _int(record.get("bytes")),
                    "totalBytes": _int(record.get("totalBytes")) or _int(record.get("bytes")),
                }
            if status == "downloading" and now - _int(record.get("lastAccessAt")) < store.DOWNLOADING_STALE_MS:
                if not force:
                    return {
                        "status": "downloading",
                        "url": "",
                        "bytes": _int(record.get("bytes")),
                        "totalBytes": _int(record.get("totalBytes")),
                    }
            if status == "error" and not force and now - _int(record.get("fetchedAt")) < store.ERROR_TTL_MS:
                return {
                    "status": "error",
                    "url": "",
                    "bytes": _int(record.get("bytes")),
                    "totalBytes": _int(record.get("totalBytes")),
                    "detail": str(record.get("error") or "download failed"),
                }
        return {"status": "ready", "url": "", "bytes": 0, "totalBytes": 0}


def _resolve_total(header, offset):
    try:
        unit, rest = str(header or "").split(" ", 1)
        span, total = rest.split("/", 1)
        start = span.split("-", 1)[0]
        if unit.lower() != "bytes" or int(start) != offset:
            return None
        return 0 if total.strip() == "*" else int(total)
    except (AttributeError, TypeError, ValueError):
        return None


def trailer_fetch_task(args, plugin_dir, data_dir):
    url = str(args.get("trailer_url") or args.get("url") or "").strip()
    if args.get("_serve_ready", True) is False:
        _local_log(
            data_dir,
            "trailer error source=%s scene=%s url=%s detail=%s"
            % (_source_key(args) or "-", _scene_id(args) or "-", url or "-", SERVE_UNAVAILABLE_DETAIL),
        )
        return {"ok": False, "status": "error", "detail": SERVE_UNAVAILABLE_DETAIL}
    if not url:
        detail = "missing trailer url"
        _local_log(data_dir, "trailer error source=- scene=- url=- detail=%s" % detail)
        return {"ok": False, "status": "error", "detail": detail}
    try:
        return _trailer_fetch(args, plugin_dir, data_dir, url)
    except Exception as exc:  # noqa: BLE001 - 任务失败走台账 + 本地日志，不把错误抛回 Stash 日志页
        detail = str(exc).strip() or exc.__class__.__name__
        short_url = url if len(url) <= 200 else url[:197] + "..."
        _local_log(
            data_dir,
            "trailer error source=%s scene=%s url=%s detail=%s"
            % (_source_key(args) or "-", _scene_id(args) or "-", short_url, detail),
        )
        return {"ok": False, "status": "error", "detail": detail}


def _trailer_fetch(args, plugin_dir, data_dir, url):
    persist = args.get("persist") is not False
    policy = rules.trailer_policy(url) or {}
    headers = {
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
        ),
        "Accept": "video/*,*/*;q=0.8",
    }
    headers.update({str(k): str(v) for k, v in (policy.get("headers") or {}).items()})
    rel_path = "trailers/" + store.file_name(url, ".mp4")
    target = store.asset_path(data_dir, rel_path)
    part = target + ".part"
    os.makedirs(os.path.dirname(target), exist_ok=True)
    fid = store.file_id("trailer", url)

    with store.edit_state(data_dir) as state:
        ttl = _ttl_for(state, persist)
        now = store.now_ms()
        size = os.path.getsize(part) if os.path.exists(part) else 0
        state.setdefault("files", {})[fid] = {
            "kind": "trailer",
            "relPath": rel_path,
            "sourceUrl": url,
            "bytes": size,
            "totalBytes": 0,
            "fetchedAt": now,
            "expiresAt": now + ttl,
            "lastAccessAt": now,
            "status": "downloading",
            "error": "",
        }

    if size:
        headers["Range"] = "bytes=%d-" % size
    proxy = _trailer_proxy(args)
    try:
        response = rules.open_url(
            url,
            headers=headers,
            method="GET",
            timeout=TRAILER_TIMEOUT_S,
            proxy=proxy,
            proxy_timeout=TRAILER_PROXY_TIMEOUT_S,
        )
        _widen_response_timeout(response, TRAILER_TIMEOUT_S)
    except urllib.error.HTTPError as exc:
        if size and exc.code == 416:
            try:
                os.remove(part)
            except OSError:
                pass
        _mark_error(data_dir, fid, "HTTP %s" % exc.code)
        raise ValueError("HTTP %s" % exc.code) from exc
    except Exception as exc:  # noqa: BLE001
        _mark_error(data_dir, fid, str(exc))
        raise

    total = 0
    mode = "wb"
    offset = size
    last_write = 0.0
    try:
        with response:
            content_type = str(response.headers.get("Content-Type") or "").lower()
            if not content_type.startswith("video/"):
                raise ValueError("unsupported trailer type: %s" % content_type)
            status = getattr(response, "status", None) or 200
            if offset and status == 206:
                total = _resolve_total(response.headers.get("Content-Range"), offset)
                if total is None:
                    raise ValueError("unexpected resume response")
                mode = "ab"
            else:
                offset = 0
                total = _int(response.headers.get("Content-Length"))
                mode = "wb"
            written = offset
            with open(part, mode) as handle:
                while True:
                    chunk = response.read(TRAILER_CHUNK)
                    if not chunk:
                        break
                    written += len(chunk)
                    if written > store.MAX_TRAILER_BYTES:
                        raise ValueError("trailer too large")
                    handle.write(chunk)
                    now_s = time.time()
                    if now_s - last_write >= 0.4:
                        last_write = now_s
                        try:
                            _update_progress(data_dir, fid, written, total)
                        except Exception:  # noqa: BLE001
                            pass
        if written <= 0:
            raise ValueError("empty trailer")
        if total and written != total:
            raise ValueError("incomplete trailer: %s/%s" % (written, total))
        os.replace(part, target)
        now = store.now_ms()
        with store.edit_state(data_dir) as state:
            ttl = _ttl_for(state, persist)
            record = (state.get("files") or {}).get(fid) or {}
            record.update(
                {
                    "kind": "trailer",
                    "relPath": rel_path,
                    "sourceUrl": url,
                    "bytes": written,
                    "totalBytes": total or written,
                    "fetchedAt": now,
                    "expiresAt": now + ttl,
                    "lastAccessAt": now,
                    "status": "ok",
                    "error": "",
                }
            )
            state.setdefault("files", {})[fid] = record
        return {
            "ok": True,
            "status": "ok",
            "url": store.asset_url(rel_path),
            "bytes": written,
            "totalBytes": total or written,
        }
    except Exception as exc:  # noqa: BLE001
        _mark_error(data_dir, fid, str(exc))
        raise


def _update_progress(data_dir, fid, size, total):
    with store.edit_state(data_dir) as state:
        record = (state.get("files") or {}).get(fid)
        if isinstance(record, dict):
            record["bytes"] = size
            record["totalBytes"] = total
            record["lastAccessAt"] = store.now_ms()
            record["status"] = "downloading"


def _mark_error(data_dir, fid, message):
    try:
        with store.edit_state(data_dir) as state:
            record = (state.get("files") or {}).get(fid)
            if isinstance(record, dict):
                record["status"] = "error"
                record["error"] = str(message)[:200]
                record["fetchedAt"] = store.now_ms()
                record["lastAccessAt"] = store.now_ms()
    except Exception:  # noqa: BLE001
        pass


def media_cache_status(args, plugin_dir, data_dir):
    with store.edit_state(data_dir) as state:
        return store.stats(state, data_dir)


def media_config_get(args, plugin_dir, data_dir):
    with store.edit_state(data_dir) as state:
        return {"config": store.normalize_config(state.get("config"))}


def media_config_set(args, plugin_dir, data_dir):
    patch = args.get("config") if isinstance(args.get("config"), dict) else args
    allowed = {key: patch[key] for key in store.DEFAULT_CONFIG if key in patch}
    with store.edit_state(data_dir) as state:
        merged = dict(store.normalize_config(state.get("config")))
        merged.update(allowed)
        state["config"] = store.normalize_config(merged)
        return {"config": state["config"]}


def media_cache_clear(args, plugin_dir, data_dir):
    with store.edit_state(data_dir) as state:
        result = store.clear_all(state, data_dir)
        result.update(store.stats(state, data_dir))
        return result


def _prefetch_options(args):
    return {
        "enable_trailer": args.get("enable_trailer") is not False,
        "enable_shots": args.get("enable_shots") is not False,
        "trailer_proxy": str(args.get("trailer_proxy") or "").strip(),
    }


def _prefetch_can_run(state):
    cfg = store.normalize_config(state.get("config"))
    if not cfg["persistent"] or not cfg["prefetchEnabled"]:
        return False
    if state.get("prefetchPaused") is True:
        return False
    prefetch = state.get("prefetch")
    if not isinstance(prefetch, dict):
        return False
    if int(prefetch.get("expiresAt") or 0) <= store.now_ms():
        return False
    return media_worker.has_pending(prefetch)


def _prefetch_state_result(state, data_dir):
    return {
        "prefetch": store.prefetch_payload(state),
        "stats": store.stats(state, data_dir),
    }




def _feature_off_state(state, data_dir):
    """预告片与剧照查询都关闭：关闭持久缓存/预取并清空媒体缓存。"""
    cfg = store.normalize_config(state.get("config"))
    if not (
        cfg["persistent"]
        or cfg["prefetchEnabled"]
        or state.get("files")
        or state.get("entries")
        or state.get("prefetch")
        or state.get("prefetchPaused")
    ):
        return False
    store.clear_all(state, data_dir)
    cfg["persistent"] = False
    cfg["prefetchEnabled"] = False
    state["config"] = store.normalize_config(cfg)
    return True


def _prefetch_cached_status(state, data_dir, item, now, cfg, enable_trailer, enable_shots):
    """重建预取名单时复用仍然有效的探测/文件缓存，避免重复预取同一场景。"""
    if not enable_trailer and not enable_shots:
        return ""
    entry = (state.get("entries") or {}).get(item["key"])
    if not isinstance(entry, dict):
        return ""
    checked = _int(entry.get("checkedAt"))
    if checked <= 0 or now - checked >= store.probe_ttl_ms(state, entry):
        return ""
    if str(entry.get("linkHash") or "") != store.link_hash(item.get("links") or []):
        return ""
    if str(entry.get("ruleSig") or "") != rules.rules_signature():
        return ""
    probed = entry.get("probed") if isinstance(entry.get("probed"), dict) else {}
    if enable_trailer and probed.get("trailer") is not True:
        return ""
    if enable_shots and probed.get("shots") is not True:
        return ""
    trailer_ok = enable_trailer and str(entry.get("trailerStatus") or "") == "ok"
    shots_ok = enable_shots and str(entry.get("shotsStatus") or "") == "ok"
    download = cfg.get("prefetchDownload") is True
    if shots_ok:
        local = entry.get("shotsLocal") if isinstance(entry.get("shotsLocal"), dict) else {}
        for url in entry.get("shots") or []:
            rel = local.get(url) if isinstance(local, dict) else None
            if rel:
                if not os.path.exists(store.asset_path(data_dir, str(rel))):
                    return ""
                continue
            if download:
                return ""
    if download and trailer_ok:
        url = str(entry.get("trailerUrl") or "")
        record = (state.get("files") or {}).get(store.file_id("trailer", url)) if url else None
        if not isinstance(record, dict) or str(record.get("status") or "") != "ok":
            return ""
        rel_path = str(record.get("relPath") or "")
        if not rel_path or store.effective_expiry_ms(state, record) <= now:
            return ""
        if not os.path.exists(store.asset_path(data_dir, rel_path)):
            return ""
    return "ok" if (trailer_ok or shots_ok) else "none"


def media_prefetch_prepare(args, plugin_dir, data_dir):
    if args.get("_serve_ready", True) is False:
        with store.edit_state(data_dir) as state:
            state["prefetch"] = None
            state["prefetchPaused"] = False
            result = {"status": "off", **_prefetch_state_result(state, data_dir)}
        return result
    signature = str(args.get("signature") or "")
    raw_items = args.get("items") if isinstance(args.get("items"), list) else []
    enable_trailer = args.get("enable_trailer") is not False
    enable_shots = args.get("enable_shots") is not False
    options = _prefetch_options(args)
    now = store.now_ms()
    should_start = False
    with store.edit_state(data_dir) as state:
        if not enable_trailer and not enable_shots:
            _feature_off_state(state, data_dir)
            result = {"status": "off", **_prefetch_state_result(state, data_dir)}
        else:
            store.sweep(state, data_dir, now, refresh_action=True)
            cfg = store.normalize_config(state.get("config"))
            if not cfg["persistent"] or not cfg["prefetchEnabled"]:
                state["prefetch"] = None
                state["prefetchPaused"] = False
                result = {"status": "off", **_prefetch_state_result(state, data_dir)}
            else:
                current = state.get("prefetch")
                if (
                    isinstance(current, dict)
                    and _int(current.get("expiresAt")) > now
                    and str(current.get("signature") or "") == signature
                    and isinstance(current.get("items"), list)
                ):
                    current["options"] = options
                    should_start = _prefetch_can_run(state)
                    result = {"status": "resumed", **_prefetch_state_result(state, data_dir)}
                else:
                    items = []
                    seen = set()
                    # 5 个来源各由前端按自己的上限截断；这里只兜总量上限（5 × 200）。
                    for raw in raw_items:
                        if not isinstance(raw, dict):
                            continue
                        source = str(raw.get("source") or "").strip().lower()
                        scene_id = str(raw.get("scene_id") or raw.get("sceneId") or "").strip()
                        key = _entry_key(source, scene_id)
                        if not source or not scene_id or key in seen:
                            continue
                        seen.add(key)
                        items.append(
                            {
                                "key": key,
                                "source": source,
                                "scene_id": scene_id,
                                "links": _normalize_links(raw.get("links")),
                                "title": str(raw.get("title") or ""),
                            }
                        )
                        if len(items) >= 1000:
                            break
                    statuses = {}
                    for item in items:
                        cached = _prefetch_cached_status(
                            state, data_dir, item, now, cfg, enable_trailer, enable_shots
                        )
                        if cached:
                            statuses[item["key"]] = cached
                    state["prefetch"] = {
                        "createdAt": now,
                        "expiresAt": now + store.PREFETCH_TTL_MS,
                        "signature": signature,
                        "items": items,
                        "statuses": statuses,
                        "options": options,
                    }
                    should_start = _prefetch_can_run(state)
                    result = {"status": "created", **_prefetch_state_result(state, data_dir)}
    if should_start:
        result["worker"] = media_worker.ensure_worker(plugin_dir, data_dir)
    return result


def media_prefetch_mark(args, plugin_dir, data_dir):
    key = str(args.get("key") or "")
    status = str(args.get("status") or "")
    if status not in ("ok", "none", "error", "skip"):
        return {"ok": False, "error": "bad prefetch status"}
    with store.edit_state(data_dir) as state:
        prefetch = state.get("prefetch")
        if not isinstance(prefetch, dict):
            return {"ok": False, "error": "no prefetch snapshot"}
        keys = {str(item.get("key") or "") for item in prefetch.get("items") or []}
        if key not in keys:
            return {"ok": False, "error": "unknown prefetch item"}
        prefetch.setdefault("statuses", {})[key] = status
        return {"ok": True, "stats": store.stats(state, data_dir)}


def media_prefetch_get(args, plugin_dir, data_dir):
    with store.edit_state(data_dir) as state:
        return _prefetch_state_result(state, data_dir)


def media_prefetch_pause(args, plugin_dir, data_dir):
    with store.edit_state(data_dir) as state:
        if isinstance(state.get("prefetch"), dict):
            state["prefetchPaused"] = True
        return {
            "ok": True,
            "paused": state.get("prefetchPaused") is True,
            **_prefetch_state_result(state, data_dir),
        }


def media_prefetch_resume(args, plugin_dir, data_dir):
    serve_ready = args.get("_serve_ready", True) is not False
    with_options = any(
        key in args for key in ("enable_trailer", "enable_shots", "trailer_proxy")
    )
    should_start = False
    with store.edit_state(data_dir) as state:
        state["prefetchPaused"] = False
        prefetch = state.get("prefetch")
        if isinstance(prefetch, dict) and with_options:
            prefetch["options"] = _prefetch_options(args)
        should_start = serve_ready and _prefetch_can_run(state)
        result = {
            "ok": True,
            "paused": False,
            **_prefetch_state_result(state, data_dir),
        }
    if should_start:
        result["worker"] = media_worker.ensure_worker(plugin_dir, data_dir)
    return result


def media_prefetch_ensure(args, plugin_dir, data_dir):
    with store.lock(data_dir):
        state = store.load_state(data_dir)
    result = {
        "prefetch": store.prefetch_payload(state),
        "stats": store.stats(state, data_dir),
        "started": False,
        "alive": False,
    }
    if args.get("_serve_ready", True) is not False and _prefetch_can_run(state):
        info = media_worker.ensure_worker(plugin_dir, data_dir)
        result["started"] = bool(info.get("started"))
        result["alive"] = bool(info.get("alive"))
    return result


def media_feature_off(args, plugin_dir, data_dir):
    changed = False
    with store.lock(data_dir):
        state = store.load_state(data_dir)
        changed = _feature_off_state(state, data_dir)
        if changed:
            store.save_state(data_dir, state)
    return {"ok": True, "cleared": changed, "stats": store.stats(state, data_dir)}


def run(args, plugin_dir, data_dir, task=False):
    mode = str(args.get("mode") or "")
    if task:
        task_name = str(args.get("task") or "")
        if task_name in ("MediaTrailer", "Media: Trailer", "Trailer"):
            if not _prepare_serve(data_dir, plugin_dir):
                return {"ok": False, "status": "error", "detail": SERVE_UNAVAILABLE_DETAIL}
            return trailer_fetch_task(args, plugin_dir, data_dir)
        return {"ok": False, "error": "Unknown media task: %s" % task_name}
    serve_ready = _prepare_serve(data_dir, plugin_dir)
    handlers = {
        "media_probe": media_probe,
        "media_trailer_ensure": media_trailer_ensure,
        "media_trailer_fetch": trailer_fetch_task,
        "media_feature_off": media_feature_off,
        "media_cache_status": media_cache_status,
        "media_cache_clear": media_cache_clear,
        "media_config_get": media_config_get,
        "media_config_set": media_config_set,
        "media_prefetch_prepare": media_prefetch_prepare,
        "media_prefetch_mark": media_prefetch_mark,
        "media_prefetch_get": media_prefetch_get,
        "media_prefetch_pause": media_prefetch_pause,
        "media_prefetch_resume": media_prefetch_resume,
        "media_prefetch_ensure": media_prefetch_ensure,
    }
    handler = handlers.get(mode)
    if handler is None:
        return {"ok": False, "error": "Unknown media mode: %s" % mode}
    call_args = dict(args)
    call_args["_serve_ready"] = serve_ready
    return handler(call_args, plugin_dir, data_dir)
