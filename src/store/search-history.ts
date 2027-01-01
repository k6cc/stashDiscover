/**
 * 搜索历史本地存储：发现页与补档页各一份，仅当前设备。
 *
 * 键名沿用 `SSD:` 前缀，初始化清理时随所有本机偏好一起清空。
 */
import {
  addSearchHistoryTerm,
  normalizeSearchHistory,
  removeSearchHistoryTerm,
} from "../domain/search-history";
import { readJson, writeJson } from "./prefs-local";

export type SearchHistoryScope = "discover" | "backfill";

function searchHistoryKey(scope: SearchHistoryScope): string {
  return "SSD:dp:searchHistory:" + scope;
}

export function readSearchHistory(scope: SearchHistoryScope): string[] {
  return normalizeSearchHistory(readJson<unknown>(searchHistoryKey(scope), []));
}

export function saveSearchHistoryTerm(scope: SearchHistoryScope, term: string): string[] {
  const current = readSearchHistory(scope);
  const next = addSearchHistoryTerm(current, term);
  if (JSON.stringify(next) !== JSON.stringify(current)) {
    writeJson(searchHistoryKey(scope), next);
  }
  return next;
}

export function deleteSearchHistoryTerm(scope: SearchHistoryScope, term: string): string[] {
  const current = readSearchHistory(scope);
  const next = removeSearchHistoryTerm(current, term);
  if (JSON.stringify(next) !== JSON.stringify(current)) {
    writeJson(searchHistoryKey(scope), next);
  }
  return next;
}
