/**
 * 按标题认领本地场景：
 * 源场景的编号（stash_ids / 番号）对不上时，在实体自己的本地场景集里按标题找副本。
 * 规则：去掉演员名 → 归一化 → 完全相同；或「几乎相同」且时长差 ≤90s 或日期差 ≤14 天。
 */
export interface LocalSceneTitleRow {
  id: string;
  title: string;
  /** YYYY-MM-DD（或更长的 ISO 日期串，只比较前 10 位） */
  date: string;
  /** 秒 */
  duration: number;
}

export interface TitleMatchScene {
  title: string;
  releaseDate: string;
  duration: number;
  performers: readonly { name: string }[];
}

export type TitleMatchHow = "exact" | "near" | "weak";

const DAY_MS = 86400000;

function normTitle(value: string): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function noNames(value: string, names: readonly string[]): string {
  let text = ` ${value} `;
  for (const raw of names) {
    const name = normTitle(raw);
    if (name !== "") text = text.split(` ${name} `).join(" ");
  }
  return text.replace(/ +/g, " ").trim();
}

export function titleMatchHow(a: string, b: string, names: readonly string[]): TitleMatchHow | "" {
  const x0 = normTitle(a);
  const y0 = normTitle(b);
  if (x0 === "" || y0 === "") return "";
  const x = noNames(x0, names);
  const y = noNames(y0, names);
  if (x === "" || y === "") return x === "" && y === "" && x0 === y0 ? "weak" : "";
  if (x === y) return "exact";
  const wx = x.split(" ");
  const wy = y.split(" ");
  const inX = new Set(wx);
  const inY = new Set(wy);
  const differ: string[] = [];
  for (const word of inX) if (!inY.has(word)) differ.push(word);
  for (const word of inY) if (!inX.has(word)) differ.push(word);
  if (differ.some((word) => /\d/.test(word))) return "";
  if (
    Math.min(x.length, y.length) >= 8 &&
    (` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `))
  ) {
    return "near";
  }
  const all = new Set([...inX, ...inY]).size;
  let both = 0;
  for (const word of inX) if (inY.has(word)) both += 1;
  return all >= 3 && both / all >= 0.6 ? "near" : "";
}

function dayGap(a: string, b: string): number {
  const x = Date.parse(String(a ?? "").slice(0, 10));
  const y = Date.parse(String(b ?? "").slice(0, 10));
  return Number.isNaN(x) || Number.isNaN(y) ? Infinity : Math.abs(x - y) / DAY_MS;
}

/** 在本地场景集里找最匹配的一条（找不到返回 null） */
export function matchLocalSceneByTitle(
  scene: TitleMatchScene,
  local: readonly LocalSceneTitleRow[],
): { id: string; how: TitleMatchHow } | null {
  if (scene.title === "" || local.length === 0) return null;
  const names = scene.performers.map((performer) => performer.name).filter((name) => name !== "");
  let near: { id: string; how: TitleMatchHow } | null = null;
  for (const row of local) {
    const how = titleMatchHow(scene.title, row.title, names);
    if (how === "") continue;
    const durOk =
      scene.duration > 0 && row.duration > 0 && Math.abs(scene.duration - row.duration) <= 90;
    const dayOk = dayGap(scene.releaseDate, row.date) <= 14;
    if (how === "exact") return { id: row.id, how };
    if (near !== null) continue;
    if (how === "near" && (durOk || dayOk)) near = { id: row.id, how };
    else if (how === "weak" && durOk && dayOk) near = { id: row.id, how };
  }
  return near;
}
