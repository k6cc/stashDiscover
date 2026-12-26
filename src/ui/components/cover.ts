/**
 * 封面挂载：复用 V2 的多候选回退 + 会话级失败负缓存。
 * 卡片、列表、详情弹窗都走这里；单图源站（StashDB / JAVStash）行为保持直出。
 */
import { tc } from "../../core/i18n";
import {
  COVER_FAIL_KEY,
  COVER_PROBE_TIMEOUT_MS,
  type CoverFailMap,
  coverCandidates,
  normalizeCoverFailMap,
  planCover,
  recentlyCoverFailed,
  withCoverFailure,
  withoutCoverFailure,
} from "../../domain/cover";
import { ICONS } from "../icons";

function session(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

function readFailMapRaw(): unknown {
  const storage = session();
  if (storage === null) return {};
  try {
    const raw = storage.getItem(COVER_FAIL_KEY);
    return raw === null ? {} : JSON.parse(raw);
  } catch {
    return {};
  }
}

function writeFailMap(next: CoverFailMap): void {
  const storage = session();
  if (storage === null) return;
  try {
    storage.setItem(COVER_FAIL_KEY, JSON.stringify(next));
  } catch {
    // 会话存储写不进去就只失去本次负缓存，不影响显示
  }
}

function failMap(now: number): CoverFailMap {
  return normalizeCoverFailMap(readFailMapRaw(), now);
}

export function markCoverFailed(url: string, now = Date.now()): void {
  if (url === "") return;
  writeFailMap(withCoverFailure(readFailMapRaw(), url, now));
}

export function clearCoverFailed(url: string, now = Date.now()): void {
  writeFailMap(withoutCoverFailure(readFailMapRaw(), url, now));
}

export function clearAllCoverFailures(): void {
  const storage = session();
  if (storage === null) return;
  try {
    storage.removeItem(COVER_FAIL_KEY);
  } catch {
    // ignore
  }
}

export type CoverProbeResult = "ok" | "error" | "timeout";

export function probeCoverUrl(
  url: string,
  timeoutMs = COVER_PROBE_TIMEOUT_MS,
): Promise<CoverProbeResult> {
  return new Promise((resolve) => {
    if (url === "") {
      resolve("error");
      return;
    }
    const image = new Image();
    let done = false;
    const timer = window.setTimeout(() => {
      if (done) return;
      done = true;
      image.onload = null;
      image.onerror = null;
      resolve("timeout");
    }, timeoutMs);
    image.onload = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      resolve("ok");
    };
    image.onerror = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      resolve("error");
    };
    image.src = url;
  });
}

/** 详情弹窗用：按负缓存挑一个当前能显示的封面 URL；不改动调用方结构 */
export function initialCoverUrl(images: readonly string[], now = Date.now()): string {
  return planCover(images, failMap(now), now).initial;
}

/** 详情弹窗用：返回可后台探测的风险首图；最近失败过的返回空串 */
export function riskyCoverUrl(images: readonly string[], now = Date.now()): string {
  return planCover(images, failMap(now), now).risky;
}

export interface MountCoverOptions {
  className: string;
  alt: string;
  placeholderClass?: string;
}

/**
 * 在容器内挂载封面图；无图/全部候选失败时追加占位图标。
 * 返回已创建的 img（无候选时 null）。
 */
export function mountCover(
  container: HTMLElement,
  images: readonly string[],
  options: MountCoverOptions,
): HTMLImageElement | null {
  const list = coverCandidates(images);
  const placeholderClass = options.placeholderClass ?? "ssd-card-cover-empty";
  if (list.length === 0) {
    const empty = document.createElement("div");
    empty.className = placeholderClass;
    empty.innerHTML = ICONS.satellite;
    empty.title = tc("源站没有给封面", "No cover on the source");
    container.appendChild(empty);
    return null;
  }

  const img = document.createElement("img");
  img.className = options.className;
  img.loading = "lazy";
  img.alt = options.alt;
  container.appendChild(img);

  let placeholder: HTMLElement | null = null;
  const showPlaceholder = (title: string): void => {
    img.style.display = "none";
    if (placeholder === null) {
      placeholder = document.createElement("div");
      placeholder.className = placeholderClass;
      placeholder.innerHTML = ICONS.satellite;
      container.appendChild(placeholder);
    }
    placeholder.title = title;
  };
  const clearPlaceholder = (): void => {
    placeholder?.remove();
    placeholder = null;
    img.style.display = "";
  };

  const now = Date.now();
  const currentFails = failMap(now);
  const plan = planCover(list, currentFails, now);
  const risky = plan.risky;
  const rest = plan.rest.slice();
  let idx = 0;
  let curSrc = "";
  let fallbackSrc = "";

  const next = (): void => {
    while (idx < rest.length) {
      const candidate = rest[idx] ?? "";
      if (recentlyCoverFailed(candidate, currentFails, now)) {
        idx += 1;
        continue;
      }
      break;
    }
    if (idx >= rest.length) {
      showPlaceholder(tc("封面加载失败", "Cover failed to load"));
      return;
    }
    curSrc = rest[idx] ?? "";
    idx += 1;
    fallbackSrc = curSrc;
    clearPlaceholder();
    img.onerror = () => {
      markCoverFailed(curSrc, now);
      currentFails[curSrc] = now;
      next();
    };
    img.src = curSrc;
  };

  next();

  if (risky !== "") {
    const probeUrl = risky;
    void probeCoverUrl(probeUrl).then((status) => {
      if (status === "error") {
        markCoverFailed(probeUrl);
        return;
      }
      if (status !== "ok") return;
      clearCoverFailed(probeUrl);
      clearPlaceholder();
      img.onerror = () => {
        markCoverFailed(probeUrl);
        if (fallbackSrc !== "") {
          img.onerror = () => {
            showPlaceholder(tc("封面加载失败", "Cover failed to load"));
          };
          img.src = fallbackSrc;
        } else {
          showPlaceholder(tc("封面加载失败", "Cover failed to load"));
        }
      };
      img.src = probeUrl;
    });
  }

  return img;
}
