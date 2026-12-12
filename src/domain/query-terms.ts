/**
 * 搜索词推断（纯逻辑）：番号 / 片商+演员 / 日期+演员 / 标题。
 *
 * 顺序与旧实现一致：番号最稳（JAV 的唯一稳定键）→ 片商+演员（欧美种子文件名常见）
 * → 日期+演员（`Site YY MM DD Performer`）→ 标题兜底。演员名不是拉丁文时不拼
 * 日期词 —— `26 11 05 北岡果林` 这种词只会白跑一次请求。
 */
import type { SceneItem } from "./scene";

export type QueryKind = "code" | "studio" | "date" | "title";

export interface QueryTerm {
  q: string;
  kind: QueryKind;
}

export function looksLikeCode(value: string): boolean {
  const text = String(value ?? "").trim();
  if (text === "" || text.length > 24) return false;
  if (/[\s.]/.test(text)) return false;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(text)) return false;
  if (/^\d{6}[-_]\d{2,4}$/.test(text)) return true;
  if (!/\d/.test(text)) return false;
  return /^[A-Za-z0-9]{2,12}[-_](?:\d{2,7}|[A-Za-z]{2,4}[-_]\d{1,7})$/.test(text);
}

export function queryPerformer(scene: SceneItem): { name: string; gender: string } | null {
  const list = scene.performers.filter((performer) => performer.name !== "");
  if (list.length === 0) return null;
  const wanted = list.find((performer) => {
    const gender = performer.gender.toUpperCase();
    return gender === "FEMALE" || gender === "TRANSGENDER_FEMALE";
  });
  const picked = wanted ?? list[0];
  return picked === undefined ? null : { name: picked.name, gender: picked.gender };
}

/** `2026-11-04` → `26 11 04` */
export function queryDate(scene: SceneItem): string | null {
  const raw = String(scene.releaseDate || scene.productionDate || "").trim();
  const matched = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
  return matched === null ? null : `${matched[1]?.slice(2)} ${matched[2]} ${matched[3]}`;
}

export function queryStudioPerformer(scene: SceneItem): string | null {
  const studio = String(scene.studio ?? "").replace(/[^A-Za-z0-9]/g, "");
  const performer = queryPerformer(scene);
  if (studio !== "" && performer !== null && /[A-Za-z]/.test(performer.name)) {
    return `${studio} ${performer.name}`;
  }
  return null;
}

export function searchQueryFor(scene: SceneItem): QueryTerm | null {
  const code = String(scene.code ?? "").trim();
  const title = String(scene.title ?? "").trim();
  if (code !== "" && looksLikeCode(code)) return { q: code, kind: "code" };
  const studioPerformer = queryStudioPerformer(scene);
  if (studioPerformer !== null) return { q: studioPerformer, kind: "studio" };
  const date = queryDate(scene);
  const performer = queryPerformer(scene);
  if (date !== null && performer !== null && /[A-Za-z]/.test(performer.name)) {
    return { q: `${date} ${performer.name}`, kind: "date" };
  }
  if (title !== "") return { q: title, kind: "title" };
  return code !== "" ? { q: code, kind: "code" } : null;
}

export function searchQueryAlts(scene: SceneItem): QueryTerm[] {
  const primary = searchQueryFor(scene);
  if (primary === null) return [];
  const alts: QueryTerm[] = [];
  const date = queryDate(scene);
  const performer = queryPerformer(scene);
  if (date !== null && performer !== null && /[A-Za-z]/.test(performer.name)) {
    alts.push({ q: `${date} ${performer.name}`, kind: "date" });
  }
  const title = String(scene.title ?? "").trim();
  if (title !== "") alts.push({ q: title, kind: "title" });
  return alts.filter((alt) => alt.q !== primary.q);
}
