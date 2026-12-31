# -*- coding: utf-8 -*-
"""找资源与推送：Torznab 解析/排序、qB（含 API key 与分类测试）、Motrix、Whisparr。

全部用假的 _http_raw，不发真实网络请求。
"""
import json
import sys
import unittest
from email.message import Message
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from support import load_backend, manifest_version  # noqa: E402

SD = load_backend(manifest_version())

TORZNAB = """<?xml version="1.0"?>
<rss xmlns:torznab="http://torznab.com/schemas/2015/feed">
<channel>
  <item>
    <title>Slow Release</title><guid>https://x/1</guid><link>https://x/1.torrent</link>
    <size>1048576</size>
    <torznab:attr name="seeders" value="2"/>
    <torznab:attr name="magneturl" value="magnet:?xt=urn:1"/>
    <jackettindexer id="a">Indexer A</jackettindexer>
  </item>
  <item>
    <title>Fast Release</title><guid>magnet:?xt=urn:2</guid><link>magnet:?xt=urn:2</link>
    <size>2048</size>
    <torznab:attr name="seeders" value="50"/>
    <torznab:attr name="magneturl" value="magnet:?xt=urn:2"/>
    <jackettindexer id="b">Indexer B</jackettindexer>
  </item>
  <item>
    <title>No Magnet</title><guid>https://x/3</guid><link>https://x/3</link>
    <torznab:attr name="seeders" value="99"/>
  </item>
</channel>
</rss>"""


class FakeHTTP:
    def __init__(self):
        self.calls = []
        self.routes = []

    def add(self, needle, status, body, headers=None, method=None):
        self.routes.append((needle, status, body, headers or {}, method))

    def __call__(self, url, method="GET", headers=None, body=None, timeout_ms=30000,
                 max_bytes=0):
        self.calls.append({"url": url, "method": method, "headers": headers or {}, "body": body})
        for needle, status, payload, extra, wanted in self.routes:
            if needle in url and (wanted is None or wanted == method):
                raw = payload if isinstance(payload, bytes) else str(payload).encode("utf-8")
                return status, raw, extra
        return 404, b"", {}


def cookie_headers(value):
    message = Message()
    message.add_header("Set-Cookie", value)
    return message


class SearchTest(unittest.TestCase):
    def setUp(self):
        self.http = FakeHTTP()
        self.orig = SD._http_raw
        SD._http_raw = self.http

    def tearDown(self):
        SD._http_raw = self.orig

    def test_torznab_url_normalization(self):
        self.assertEqual(SD._normalize_torznab_url("http://h:9117"),
                         "http://h:9117/api/v2.0/indexers/all/results/torznab")
        self.assertEqual(SD._normalize_torznab_url("http://h:9117/api/v2.0/indexers/all/results/torznab"),
                         "http://h:9117/api/v2.0/indexers/all/results/torznab")
        self.assertEqual(SD._normalize_torznab_url("http://h:9117/custom/torznab"),
                         "http://h:9117/custom/torznab")

    def test_search_parses_and_sorts_magnet_first(self):
        self.http.add("torznab", 200, TORZNAB)
        out = SD.do_search({"query": "ABC-123", "jackettUrl": "http://h:9117",
                            "jackettApiKey": "k"})
        self.assertEqual(out["count"], 3)
        self.assertEqual([row["title"] for row in out["results"]],
                         ["Fast Release", "Slow Release", "No Magnet"])
        self.assertEqual(out["results"][0]["seeders"], 50)
        self.assertEqual(out["results"][0]["size_human"], "2.0 KB")
        self.assertIn("apikey=k", self.http.calls[0]["url"])
        self.assertIn("cat=6000", self.http.calls[0]["url"])
        self.assertIn("q=ABC-123", self.http.calls[0]["url"])

    def test_search_error_xml_is_reported(self):
        self.http.add("torznab", 200,
                      '<rss><channel><error code="100" description="bad api key"/></channel></rss>')
        with self.assertRaises(ValueError) as ctx:
            SD.do_search({"query": "x", "jackettUrl": "http://h:9117", "jackettApiKey": "k"})
        self.assertIn("bad api key", str(ctx.exception))

    def test_unconfigured_search(self):
        with self.assertRaises(ValueError):
            SD.do_search({"query": "x", "jackettUrl": "", "jackettApiKey": ""})

    def test_search_uses_merged_indexer_fields(self):
        self.http.add("torznab", 200, TORZNAB)
        out = SD.do_search({"query": "ABC-123", "indexerUrl": "http://h:9117",
                            "indexerApiKey": "merged-key", "netTimeout": "45"})
        self.assertEqual(out["count"], 3)
        self.assertIn("apikey=merged-key", self.http.calls[0]["url"])


class QbittorrentTest(unittest.TestCase):
    def setUp(self):
        self.http = FakeHTTP()
        self.orig = SD._http_raw
        SD._http_raw = self.http
        self.base = {"downloaderType": "qbittorrent", "downloaderUrl": "http://qb:8080",
                     "downloaderUsername": "u", "downloaderPassword": "p",
                     "magnet": "magnet:?xt=urn:1"}

    def tearDown(self):
        SD._http_raw = self.orig

    def test_login_and_add_with_category(self):
        self.http.add("/auth/login", 200, "Ok.", cookie_headers("SID=abc; path=/"))
        self.http.add("/torrents/add", 200, "Ok.")
        args = dict(self.base, downloaderCategory="movies")
        out = SD.do_push_download(args)
        self.assertTrue(out["ok"])
        self.assertEqual(len(self.http.calls), 2)
        self.assertIn(b"category=movies", self.http.calls[1]["body"])
        self.assertEqual(self.http.calls[1]["headers"].get("Cookie"), "SID=abc")

    def test_api_key_mode_skips_login(self):
        self.http.add("/torrents/add", 200, "Ok.")
        out = SD.do_push_download(dict(self.base, downloaderPassword="qbt_secret"))
        self.assertTrue(out["ok"])
        self.assertEqual(len(self.http.calls), 1)
        self.assertEqual(self.http.calls[0]["headers"].get("Authorization"), "Bearer qbt_secret")

    def test_duplicate_by_fails_body(self):
        self.http.add("/auth/login", 200, "Ok.", cookie_headers("SID=abc"))
        self.http.add("/torrents/add", 200, "Fails.")
        out = SD.do_push_download(self.base)
        self.assertTrue(out["duplicate"])

    def test_test_mode_reports_missing_category(self):
        self.http.add("/auth/login", 200, "Ok.", cookie_headers("SID=abc"))
        self.http.add("/app/version", 200, "v5.0.0")
        self.http.add("/app/preferences", 200, json.dumps({"save_path": "/data/dl"}))
        self.http.add("/torrents/categories", 200, "{}")
        out = SD.do_test({"downloaderUrl": "http://qb:8080",
                          "downloaderUsername": "u", "downloaderPassword": "p",
                          "downloaderCategory": "movies", "lang": "zh"})
        item = [i for i in out["items"] if i["key"] == "qbittorrent"][0]
        # 原版口径：分类不存在不算失败，只落到 hint 里（推送时才静默新建同名分类）
        self.assertTrue(item["ok"])
        self.assertIn("qBittorrent v5.0.0", item["detail"])
        self.assertIn("movies", item["hint"])
        self.assertIn("不存在", item["hint"])
        self.assertIn("/data/dl", item["hint"])

    def test_blank_downloader_type_falls_back_to_qbittorrent(self):
        # 前端把没填的项当空串传上来；原版缺省即 qbittorrent，空串不能变成
        # 「暂不支持 」
        out = SD.do_test({"downloaderType": "", "downloaderUrl": "", "lang": "zh"})
        item = [i for i in out["items"] if i["key"] == "qbittorrent"][0]
        self.assertEqual(item["label"], "qBittorrent")
        self.assertEqual(item["detail"], "URL 未填写")

    def test_test_mode_items_cover_seven_targets(self):
        self.http.add("/auth/login", 200, "Ok.", cookie_headers("SID=abc"))
        self.http.add("/app/version", 200, "v5.0.0")
        self.http.add("/app/preferences", 200, "{}")
        out = SD.do_test({"downloaderUrl": "http://qb:8080",
                          "downloaderUsername": "u", "downloaderPassword": "p"})
        keys = [i["key"] for i in out["items"]]
        self.assertEqual(
            keys,
            ["jackett", "qbittorrent", "savePath", "stashPath", "pathMap", "whisparr", "trailerProxy"],
        )
        jackett = out["items"][0]
        self.assertFalse(jackett["ok"])
        self.assertIn("未填写", jackett["detail"])
        save = out["items"][2]
        self.assertEqual(save["label"], "Downloader Save Path")
        self.assertEqual(save["state"], "unknown")
        self.assertEqual(save["detail"], "/downloads")
        self.assertEqual(out["items"][3]["label"], "Stash-side Download Path")
        self.assertEqual(out["items"][4]["label"], "路径一致性")
        whisper = out["items"][5]
        # 未配置是 skip，不是 ok、也不是 fail
        self.assertEqual(whisper["state"], "skip")
        proxy = out["items"][6]
        self.assertEqual(proxy["state"], "skip")
        self.assertTrue(proxy["ok"])
        self.assertFalse(out["ok"])

    def test_test_mode_path_checks_use_saved_paths_and_library(self):
        import os
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            dl_dir = os.path.join(tmp, "dl")
            os.makedirs(dl_dir)
            gql_calls = []

            def gql(query):
                gql_calls.append(query)
                return {"configuration": {"general": {"stashes": [{"path": tmp}]}}}

            out = SD.do_test(
                {
                    "downloaderType": "qbittorrent",
                    "downloaderUrl": "http://127.0.0.1:8080",
                    "downloaderUsername": "u",
                    "downloaderPassword": "p",
                    "savePath": dl_dir,
                    "stashPath": dl_dir,
                    "lang": "zh",
                },
                gql=gql,
            )
        items = {item["key"]: item for item in out["items"]}
        self.assertTrue(items["savePath"]["ok"])
        self.assertEqual(items["savePath"]["state"] if "state" in items["savePath"] else "ok", "ok")
        self.assertEqual(items["savePath"]["detail"], dl_dir)
        self.assertTrue(items["stashPath"]["ok"])
        self.assertEqual(items["stashPath"]["detail"], dl_dir)
        self.assertIn("库路径", items["stashPath"]["hint"])
        self.assertTrue(items["pathMap"]["ok"])
        self.assertNotIn("state", items["pathMap"])
        self.assertIn("两侧路径相同", items["pathMap"]["detail"])
        self.assertTrue(gql_calls)

        out_diff = SD.do_test(
            {
                "downloaderType": "qbittorrent",
                "downloaderUrl": "http://127.0.0.1:8080",
                "downloaderUsername": "u",
                "downloaderPassword": "p",
                "savePath": "/downloads",
                "stashPath": "/mnt/downloads",
                "lang": "zh",
            },
            gql=lambda _q: {"configuration": {"general": {"stashes": [{"path": "/mnt"}]}}},
        )
        diff_items = {item["key"]: item for item in out_diff["items"]}
        self.assertTrue(diff_items["pathMap"]["ok"])
        self.assertEqual(diff_items["pathMap"]["state"], "unknown")


class WhisparrSettingsTest(unittest.TestCase):
    def setUp(self):
        self.http = FakeHTTP()
        self.orig = SD._http_raw
        SD._http_raw = self.http

    def tearDown(self):
        SD._http_raw = self.orig

    def test_configured_whisparr_reports_version_and_root(self):
        self.http.add("/api/v3/system/status", 200, json.dumps({"version": "5.2.0"}))
        self.http.add("/api/v3/rootfolder", 200, json.dumps([{"path": "/downloads/whisparr"}]))
        out = SD.do_test({
            "downloaderType": "qbittorrent",
            "downloaderUrl": "",
            "whisparrUrl": "http://whisparr:6969",
            "whisparrApiKey": "secret",
            "lang": "zh",
        })
        item = [i for i in out["items"] if i["key"] == "whisparr"][0]
        self.assertTrue(item["ok"])
        self.assertIn("Whisparr 5.2.0", item["detail"])
        self.assertIn("/downloads/whisparr", item["hint"])
        self.assertEqual([c["url"] for c in self.http.calls], [
            "http://whisparr:6969/api/v3/system/status",
            "http://whisparr:6969/api/v3/rootfolder",
        ])


class TrailerProxyTest(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.orig = SD._proxy_reach

        def fake_reach(proxy_url, url=SD.TRAILER_PROXY_PROBE_URL, timeout_ms=8000):
            self.calls.append((proxy_url, url))
            return self.result

        SD._proxy_reach = fake_reach

    def tearDown(self):
        SD._proxy_reach = self.orig

    def test_unconfigured_is_skip(self):
        out = SD._test_trailer_proxy({"lang": "zh"})
        self.assertEqual(out["state"], "skip")
        self.assertTrue(out["ok"])
        self.assertIn("未配置（可选）", out["detail"])
        self.assertEqual(self.calls, [])

    def test_invalid_proxy_rejected_before_probe(self):
        for value in ("socks5://127.0.0.1:1080", "http://127.0.0.1:99999"):
            out = SD._test_trailer_proxy({"trailerProxy": value, "lang": "zh"})
            self.assertEqual(out["state"] if "state" in out else "bad", "bad")
            self.assertFalse(out["ok"])
            self.assertIn("代理地址无效", out["detail"])
        self.assertEqual(self.calls, [])

    def test_valid_proxy_ok_even_when_target_answers_http_error(self):
        self.result = (403, "")
        out = SD._test_trailer_proxy({"trailerProxy": "127.0.0.1:7890", "lang": "zh"})
        self.assertTrue(out["ok"])
        self.assertIn("可达", out["detail"])
        self.assertEqual(self.calls[0][0], "http://127.0.0.1:7890")
        self.assertEqual(self.calls[0][1], SD.TRAILER_PROXY_PROBE_URL)

    def test_unreachable_proxy_reports_failure(self):
        self.result = (0, "timed out")
        out = SD._test_trailer_proxy({"trailerProxy": "http://127.0.0.1:7890", "lang": "zh"})
        self.assertFalse(out["ok"])
        self.assertIn("连不上代理", out["detail"])
        self.assertEqual(out["hint"], "timed out")

    def test_proxy_auth_required_is_failure(self):
        self.result = (407, "")
        out = SD._test_trailer_proxy({"trailerProxy": "http://u:p@127.0.0.1:7890", "lang": "zh"})
        self.assertFalse(out["ok"])
        self.assertIn("407", out["detail"])
        self.assertIn("用户名和密码", out["hint"])


class MotrixTest(unittest.TestCase):
    def setUp(self):
        self.http = FakeHTTP()
        self.orig = SD._http_raw
        SD._http_raw = self.http

    def tearDown(self):
        SD._http_raw = self.orig

    def test_aria2_desktop_push(self):
        self.http.add("/rpc/auth/status", 404, "")
        self.http.add("/jsonrpc", 200, json.dumps({"result": {"version": "1.36"}}))
        out = SD.do_push_download({
            "downloaderType": "motrix", "downloaderUrl": "http://127.0.0.1:16800",
            "downloaderPassword": "secret", "magnet": "magnet:?xt=urn:1",
        })
        self.assertTrue(out["ok"])
        self.assertFalse(out["duplicate"])


class WhisparrTest(unittest.TestCase):
    def setUp(self):
        self.http = FakeHTTP()
        self.orig = SD._http_raw
        SD._http_raw = self.http

    def tearDown(self):
        SD._http_raw = self.orig

    def test_profiles_and_push_with_any_profile(self):
        self.http.add("/api/v3/movie?stashId=", 200, "[]")
        self.http.add("/api/v3/rootfolder", 200, json.dumps([{"path": "/media"}]))
        self.http.add("/api/v3/qualityprofile", 200,
                      json.dumps([{"id": 2, "name": "HD"}, {"id": 1, "name": "Any"}]))
        self.http.add("/api/v3/movie", 201, json.dumps({"id": 9}), method="POST")
        out = SD.do_whisparr_push({
            "whisparrUrl": "http://w:6969", "whisparrApiKey": "k",
            "stashId": "sid-1", "title": "Title", "year": "2026", "profile": "",
        })
        self.assertTrue(out["ok"])
        self.assertEqual(out["profile"]["name"], "Any")
        posted = [call for call in self.http.calls if call["method"] == "POST"][0]
        payload = json.loads(posted["body"])
        self.assertEqual(payload["qualityProfileId"], 1)
        self.assertEqual(payload["rootFolderPath"], "/media")
        self.assertEqual(payload["year"], 2026)
        self.assertTrue(payload["monitored"])
        self.assertEqual(payload["tags"], [])
        self.assertEqual(payload["addOptions"], {"searchForMovie": True})

    def test_whisparr_push_uses_selected_root_monitored_search_and_tags(self):
        self.http.add("/api/v3/movie?stashId=", 200, "[]")
        self.http.add("/api/v3/rootfolder", 200,
                      json.dumps([{"path": "/media/a"}, {"path": "/media/b/"}]))
        self.http.add("/api/v3/qualityprofile", 200, json.dumps([{"id": 1, "name": "Any"}]))
        self.http.add("/api/v3/movie", 201, json.dumps({"id": 9}), method="POST")
        out = SD.do_whisparr_push({
            "whisparrUrl": "http://w:6969", "whisparrApiKey": "k",
            "stashId": "sid-2", "title": "Title", "year": "2026", "profile": "1",
            "rootFolder": "/media/b", "monitored": False, "searchOnAdd": False, "tags": [3, "5", 3],
        })
        self.assertTrue(out["ok"])
        payload = json.loads([call for call in self.http.calls if call["method"] == "POST"][0]["body"])
        self.assertEqual(payload["rootFolderPath"], "/media/b/")
        self.assertFalse(payload["monitored"])
        self.assertFalse(payload["addOptions"]["searchForMovie"])
        self.assertEqual(payload["tags"], [3, 5])

    def test_whisparr_push_rejects_missing_root(self):
        self.http.add("/api/v3/movie?stashId=", 200, "[]")
        self.http.add("/api/v3/rootfolder", 200, json.dumps([{"path": "/media"}]))
        with self.assertRaises(ValueError):
            SD.do_whisparr_push({
                "whisparrUrl": "http://w:6969", "whisparrApiKey": "k",
                "stashId": "sid-3", "rootFolder": "/missing",
            })

    def test_existing_movie_is_not_posted_again(self):
        self.http.add("/api/v3/movie?stashId=", 200, json.dumps([{"id": 9, "hasFile": True}]))
        out = SD.do_whisparr_status({"whisparrUrl": "http://w:6969",
                                     "whisparrApiKey": "k", "stashId": "sid-1"})
        self.assertTrue(out["exists"])
        self.assertTrue(out["has_file"])

    def test_not_configured(self):
        self.assertEqual(SD.do_whisparr_status({"stashId": "sid"}),
                         {"configured": False})


if __name__ == "__main__":
    unittest.main()
