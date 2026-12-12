/**
 * 源身份与首选源解析（纯逻辑）。
 *
 * 一律按 endpoint 比，**不看 box 名** —— 名字只用于下拉展示。
 * 解析顺序沿用旧实现：已选源 → yml `preferredBox`（endpoint 子串）→ 第一个源。
 */
import { hostOf } from "../core/endpoints";

export interface SourceBox {
  name: string;
  endpoint: string;
  apiKey: string;
  host?: string;
}

export function sourceWithHost(box: SourceBox): SourceBox & { host: string } {
  return { ...box, host: box.host ?? hostOf(box.endpoint) };
}

/** 是不是同一个源：只比 endpoint（大小写无关） */
export function sameSource(a: string, b: string): boolean {
  return String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();
}

export interface SourcePreference {
  /** 用户上次选的源（endpoint 全等） */
  preferredEndpoint?: string;
  /** yml `preferredBox`：endpoint 子串，大小写无关 */
  preferredBox?: string;
}

export function resolveSource(
  boxes: readonly SourceBox[],
  preference: SourcePreference = {},
): SourceBox | null {
  const usable = boxes.filter((box) => box && box.endpoint);

  const wanted = String(preference.preferredEndpoint ?? "").trim();
  if (wanted !== "") {
    const exact = usable.find((box) => sameSource(box.endpoint, wanted));
    if (exact) return sourceWithHost(exact);
  }

  const fragment = String(preference.preferredBox ?? "")
    .trim()
    .toLowerCase();
  if (fragment !== "") {
    const matched = usable.find((box) => box.endpoint.toLowerCase().includes(fragment));
    if (matched) return sourceWithHost(matched);
  }

  const first = usable[0];
  return first ? sourceWithHost(first) : null;
}
