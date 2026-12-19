/**
 * 性别偏好跨设备同步：服务端 `meta-gender.json`，旧实现同款形状 `{ filter: string[] }`。
 *
 * 本地 `SSD:dp:prefs.genderFilter` 只作镜像（首帧过滤 / 离线回退直接读）。
 * 读：服务端有合法项就以服务端为准并回写本地；服务端为空才把本地当前值上传做一次性迁移。
 * 写：先服务端成功、再由调用方落本地；stale（别的设备先改）返回服务端最新值让调用方采用。
 */
import { bootstrapMetaGet } from "../api/bootstrap";
import { metaGet, metaPut } from "../api/meta";
import { isGender, normalizeGenders } from "../domain/gender";
import { readPagePrefs, writePagePrefs } from "./page-prefs";

export interface GenderSaveResult {
  ok: boolean;
  stale?: boolean;
  error?: string;
  /** stale 时服务端当前（或本地兜底）的性别偏好 */
  genders?: string[];
}

let rev = 0;
let ready: Promise<boolean> | null = null;

export function resetGenderForTest(): void {
  rev = 0;
  ready = null;
}

function validGenders(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    const gender = String(entry ?? "")
      .trim()
      .toUpperCase();
    if (isGender(gender) && !out.includes(gender)) out.push(gender);
  }
  return out;
}

function serverFilter(data: unknown): string[] {
  if (typeof data !== "object" || data === null) return [];
  return validGenders((data as { filter?: unknown }).filter);
}

function localGenders(): string[] {
  return normalizeGenders(readPagePrefs().genderFilter);
}

function adoptLocal(next: string[]): boolean {
  const before = localGenders().join(",");
  writePagePrefs({ genderFilter: next }, { silent: true });
  return before !== next.join(",");
}

async function pullServer(fresh = false): Promise<string[] | null> {
  const server = await (fresh
    ? metaGet<{ filter?: unknown }>("gender")
    : bootstrapMetaGet<{ filter?: unknown }>("gender"));
  rev = Number(server.rev ?? 0);
  const next = serverFilter(server.data);
  return next.length > 0 ? next : null;
}

/**
 * 启动同步：服务端优先；服务端为空时上传本地当前值（默认也算）做一次性迁移。
 * 返回本地镜像是否被服务端值改过；网络失败返回 false，不阻塞页面。
 */
export function syncGender(force = false): Promise<boolean> {
  if (ready !== null && !force) return ready;
  const request = (async (): Promise<boolean> => {
    const next = await pullServer(force);
    if (next !== null) return adoptLocal(next);
    const write = await metaPut("gender", rev, { filter: localGenders() });
    if (write.ok) {
      rev = Number(write.rev ?? rev);
      return false;
    }
    if (write.stale === true) {
      const fresh = await pullServer(true);
      return fresh !== null ? adoptLocal(fresh) : false;
    }
    return false;
  })();
  ready = request.catch(() => false);
  return ready;
}

/** 设置页改性别：先写服务端；成功只返回 ok，由调用方落本地并应用。 */
export async function saveGenders(next: readonly string[]): Promise<GenderSaveResult> {
  const filter = normalizeGenders([...next]);
  try {
    const write = await metaPut("gender", rev, { filter });
    if (write.ok) {
      rev = Number(write.rev ?? rev);
      return { ok: true };
    }
    if (write.stale === true) {
      try {
        const fresh = await pullServer(true);
        return { ok: false, stale: true, genders: fresh ?? localGenders() };
      } catch (error) {
        return {
          ok: false,
          stale: true,
          error: String((error as Error)?.message ?? error),
          genders: localGenders(),
        };
      }
    }
    return { ok: false, error: write.error ?? "" };
  } catch (error) {
    return { ok: false, error: String((error as Error)?.message ?? error) };
  }
}
