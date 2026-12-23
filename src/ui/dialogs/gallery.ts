/**
 * 场景详情弹窗封面轮播 + DMM 剧照探测（对齐原版 stashDiscover.js 8966-9481）。
 *
 * - 自动路径：从 r18 链接或番号推 contentId，请求 r18.dev combined JSON 一次拿全部剧照；
 * - 手动路径：JSON 没给剧照时封面右下角换成「查找剧照」按钮，用户点击后逐张探测
 *   DMM CDN（真实尺寸过滤 90px 占位图），探测结果按 contentId 缓存在内存；
 * - 封面右下角平时显示页码，探测中显示进度，无剧照短暂显示「暂无剧照」后归位。
 */
import { tc } from "../../core/i18n";
import type { SceneItem } from "../../domain/scene";
import { openImageViewer } from "./image-viewer";

const DMM_GALLERY_BASE = "https://awsimgsrc.dmm.com/dig/digital/video";
const R18_JSON_BASE = "https://r18.dev/videos/vod/movies/detail/-/combined";
const DMM_MAX_IMAGES = 30;
const DMM_PROBE_BATCH = 6;
const DMM_CONFIRM_BATCH = 3;
const DMM_IMG_TIMEOUT = 5000;
const DMM_JSON_TIMEOUT = 3000;
/** 会话内按 contentId 缓存的条目上限；超过后按插入顺序淘汰最旧，避免开多个详情后持续累积 */
const GALLERY_CACHE_CAP = 32;

const SHOT_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3" y="3" width="18" height="18" rx="2"/>' +
  '<circle cx="8.5" cy="8.5" r="1.5"/>' +
  '<path d="M21 15l-5-5L5 21"/></svg>';

interface GalleryCacheEntry {
  json?: Promise<string[] | null>;
  enum?: Promise<string[]>;
  enumUrls?: string[];
  enumDone?: boolean;
}

const galleryCache = new Map<string, GalleryCacheEntry>();

function cacheEntry(contentId: string): GalleryCacheEntry {
  const existing = galleryCache.get(contentId);
  if (existing !== undefined) return existing;
  const entry: GalleryCacheEntry = {};
  galleryCache.set(contentId, entry);
  while (galleryCache.size > GALLERY_CACHE_CAP) {
    const oldest = galleryCache.keys().next().value;
    if (oldest === undefined) break;
    galleryCache.delete(oldest);
  }
  return entry;
}

function dedupe(urls: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const url of urls) {
    if (url === "" || seen.has(url)) continue;
    seen.add(url);
    out.push(url);
  }
  return out;
}

function contentIdFromR18Url(url: string): string | null {
  const match = /r18\.dev\/videos\/vod\/movies\/detail\/-\/id=([A-Za-z0-9]+)/.exec(url);
  return match?.[1] ?? null;
}

function padDmmContentId(id: string): string {
  const match = /^([A-Za-z]+)(\d+)$/.exec(id);
  if (match === null) return id;
  const prefix = match[1] ?? "";
  const digits = match[2] ?? "";
  return prefix.toLowerCase() + digits.padStart(5, "0");
}

function deriveContentId(code: string): string | null {
  if (code === "") return null;
  const match = /^([A-Za-z]{2,10})-(\d{2,6})$/.exec(code.trim());
  if (match === null) return null;
  return padDmmContentId((match[1] ?? "") + (match[2] ?? ""));
}

function dmmGalleryUrl(contentId: string, n: number): string {
  return `${DMM_GALLERY_BASE}/${contentId}/${contentId}jp-${n}.jpg`;
}

/** r18 的 gallery 条目 → 同目录下带零填充的完整尺寸 jpg */
function dmmShotUrl(raw: unknown): string {
  if (typeof raw !== "object" || raw === null) return "";
  const record = raw as { image_full?: unknown; image_thumb?: unknown };
  const url = typeof record.image_full === "string" ? record.image_full : record.image_thumb;
  if (typeof url !== "string") return "";
  const match = /^(.*\/)(.+?)(?:jp)?-(\d+)\.jpg(\?.*)?$/i.exec(url);
  if (match === null) return "";
  return `${match[1]}${match[2]}jp-${match[3]}.jpg${match[4] ?? ""}`;
}

function fetchGalleryJson(contentId: string): Promise<string[] | null> {
  const entry = cacheEntry(contentId);
  if (entry.json === undefined) {
    entry.json = (async () => {
      const controller = typeof AbortController === "undefined" ? null : new AbortController();
      const timer =
        controller === null ? null : window.setTimeout(() => controller.abort(), DMM_JSON_TIMEOUT);
      try {
        const response = await fetch(`${R18_JSON_BASE}=${contentId}/json`, {
          ...(controller === null ? {} : { signal: controller.signal }),
        });
        if (!response.ok) return null;
        const data: unknown = await response.json();
        const gallery =
          typeof data === "object" && data !== null
            ? (data as { gallery?: unknown }).gallery
            : undefined;
        if (!Array.isArray(gallery)) return null;
        const urls = gallery.map((shot) => dmmShotUrl(shot)).filter((url) => url !== "");
        const unique = dedupe(urls);
        return unique.length > 0 ? unique : null;
      } catch {
        return null;
      } finally {
        if (timer !== null) window.clearTimeout(timer);
      }
    })();
  }
  return entry.json;
}

function probeDmmImage(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    let done = false;
    const finish = (ok: boolean): void => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(ok);
    };
    const timer = window.setTimeout(() => finish(false), DMM_IMG_TIMEOUT);
    img.onload = () => finish(img.naturalWidth >= 300 && img.naturalHeight >= 200);
    img.onerror = () => finish(false);
    img.src = url;
  });
}

function probeDmmByEnumeration(
  contentId: string,
  onImage?: (url: string) => void,
): Promise<string[]> {
  const found: string[] = [];
  let n = 1;
  let batch = DMM_PROBE_BATCH;
  const step = async (): Promise<string[]> => {
    if (n > DMM_MAX_IMAGES) return found;
    const nums: number[] = [];
    for (let k = 0; k < batch && n + k <= DMM_MAX_IMAGES; k++) nums.push(n + k);
    const results = await Promise.all(
      nums.map(async (num) => ({ num, ok: await probeDmmImage(dmmGalleryUrl(contentId, num)) })),
    );
    let anyOk = false;
    let anyMiss = false;
    for (const result of results) {
      if (result.ok) {
        anyOk = true;
        const url = dmmGalleryUrl(contentId, result.num);
        found.push(url);
        onImage?.(url);
      } else {
        anyMiss = true;
      }
    }
    if (!anyOk) return found;
    batch = anyMiss ? DMM_CONFIRM_BATCH : DMM_PROBE_BATCH;
    n += nums.length;
    return step();
  };
  return step();
}

function readEnumeration(contentId: string, onImage?: (url: string) => void): Promise<string[]> {
  const entry = cacheEntry(contentId);
  if (entry.enum === undefined) {
    const dmmId = padDmmContentId(contentId);
    entry.enum = probeDmmByEnumeration(dmmId, onImage).then((found) => {
      entry.enumDone = true;
      entry.enumUrls = found;
      return found;
    });
  }
  return entry.enum;
}

export function buildGalleryCover(item: SceneItem): HTMLElement | null {
  const initial = dedupe(item.images.filter((url) => url !== ""));
  if (initial.length === 0) return null;

  const cover = document.createElement("div");
  cover.className = "ssd-modal-cover";
  const carousel = document.createElement("div");
  carousel.className = "ssd-carousel";
  const hero = document.createElement("div");
  hero.className = "ssd-carousel-hero";
  hero.dataset.ssdCarouselHero = "";
  hero.setAttribute("role", "img");
  hero.setAttribute("aria-label", item.title || item.code || "");

  const prev = document.createElement("button");
  prev.type = "button";
  prev.className = "ssd-carousel-nav ssd-carousel-prev";
  prev.innerHTML = "&#10094;";
  prev.setAttribute("aria-label", tc("上一张图片", "Previous image"));
  const next = document.createElement("button");
  next.type = "button";
  next.className = "ssd-carousel-nav ssd-carousel-next";
  next.innerHTML = "&#10095;";
  next.setAttribute("aria-label", tc("下一张图片", "Next image"));

  const badgeBox = document.createElement("div");
  badgeBox.className = "ssd-carousel-badge";
  badgeBox.dataset.ssdBadge = "";

  hero.append(prev, next, badgeBox);
  carousel.appendChild(hero);
  cover.appendChild(carousel);

  const state = {
    cid: null as string | null,
    loading: false,
    tried: false,
    empty: false,
    found: 0,
    images: initial.slice(),
    idx: 0,
  };

  const alive = (): boolean => cover.isConnected;
  const applyImage = (): void => {
    const url = state.images[state.idx];
    if (url !== undefined) {
      hero.style.backgroundImage = `url('${url.replace(/'/g, "\\'")}')`;
    }
    const multiple = state.images.length > 1;
    prev.disabled = !multiple;
    next.disabled = !multiple;
  };

  const startProbe = (): void => {
    const cid = state.cid;
    if (cid === null || state.loading || state.tried) return;
    state.loading = true;
    state.found = 0;
    paintBadge();
    let jumped = false;
    const onImage = (url: string): void => {
      if (!alive()) return;
      state.found++;
      if (!state.images.includes(url)) {
        state.images.push(url);
        if (!jumped) {
          jumped = true;
          state.idx = state.images.indexOf(url);
        }
      }
      applyImage();
      paintBadge();
    };
    void readEnumeration(cid, onImage)
      .then((all) => {
        if (!alive()) return;
        state.loading = false;
        state.tried = true;
        state.found = all.length;
        for (const url of all) {
          if (!state.images.includes(url)) state.images.push(url);
        }
        if (!jumped && all.length > 0) {
          const firstShot = state.images.findIndex((url) => url.includes("awsimgsrc.dmm.com"));
          if (firstShot >= 0) state.idx = firstShot;
        }
        applyImage();
        if (all.length === 0) {
          state.empty = true;
          paintBadge();
          window.setTimeout(() => {
            if (!alive()) return;
            state.empty = false;
            paintBadge();
          }, 2500);
          return;
        }
        paintBadge();
      })
      .catch((error: unknown) => {
        console.warn("[SSD] gallery enumeration failed:", error);
        if (!alive()) return;
        state.loading = false;
        state.tried = true;
        state.empty = true;
        paintBadge();
        window.setTimeout(() => {
          if (!alive()) return;
          state.empty = false;
          paintBadge();
        }, 2500);
      });
  };

  function paintBadge(): void {
    badgeBox.replaceChildren();
    const withButton = (state.cid !== null && !state.tried) || state.empty;
    if (withButton) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ssd-carousel-shots";
      const label = state.empty
        ? tc("暂无剧照", "No screenshots")
        : state.loading
          ? tc(
              `查找中 ${state.found}/${DMM_MAX_IMAGES}`,
              `Finding ${state.found}/${DMM_MAX_IMAGES}`,
            )
          : tc("查找剧照", "Find screenshots");
      button.innerHTML = `${SHOT_ICON}<span></span>`;
      const text = button.querySelector("span");
      if (text !== null) text.textContent = label;
      button.disabled = state.empty || state.loading;
      button.setAttribute("aria-label", label);
      if (state.empty) {
        button.title = tc("这部片在 DMM 上没有剧照", "No screenshots for this title on DMM");
      } else {
        button.title = tc("向 DMM 逐张查找这部片的剧照", "Probe DMM for this title's screenshots");
        button.addEventListener("click", (event) => {
          event.stopPropagation();
          startProbe();
        });
      }
      badgeBox.appendChild(button);
      return;
    }
    const counter = document.createElement("span");
    counter.className = "ssd-carousel-counter";
    counter.dataset.ssdCounter = "";
    counter.textContent = `${state.idx + 1} / ${Math.max(1, state.images.length)}`;
    badgeBox.appendChild(counter);
  }

  const stepImage = (delta: number): void => {
    if (state.images.length <= 1) return;
    state.idx = (state.idx + delta + state.images.length) % state.images.length;
    applyImage();
    paintBadge();
  };
  prev.addEventListener("click", (event) => {
    event.stopPropagation();
    stepImage(-1);
  });
  next.addEventListener("click", (event) => {
    event.stopPropagation();
    stepImage(1);
  });

  let tsx = 0;
  let tsy = 0;
  let tracking = false;
  let suppressHeroClick = false;
  hero.addEventListener(
    "touchstart",
    (event) => {
      suppressHeroClick = false;
      if (event.touches.length !== 1) {
        tracking = false;
        return;
      }
      const touch = event.touches[0];
      if (touch === undefined) {
        tracking = false;
        return;
      }
      tsx = touch.clientX;
      tsy = touch.clientY;
      tracking = true;
    },
    { passive: true },
  );
  hero.addEventListener("touchcancel", () => {
    tracking = false;
  });
  hero.addEventListener(
    "touchend",
    (event) => {
      if (!tracking) return;
      tracking = false;
      const touch = event.changedTouches[0];
      if (touch === undefined) return;
      const dx = touch.clientX - tsx;
      const dy = touch.clientY - tsy;
      if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
      stepImage(dx < 0 ? 1 : -1);
      // 触屏横滑切图后紧跟的合成 click 不打开查看器
      suppressHeroClick = true;
      window.setTimeout(() => {
        suppressHeroClick = false;
      }, 400);
    },
    { passive: true },
  );
  hero.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target !== null && target.closest("button") !== null) return;
    if (suppressHeroClick) {
      suppressHeroClick = false;
      return;
    }
    event.stopPropagation();
    openImageViewer({ images: state.images.slice(), startIndex: state.idx });
  });

  applyImage();
  paintBadge();

  // 自动路径：从 r18 链接或番号推 contentId
  let contentId: string | null = null;
  for (const link of item.urls) {
    const cid = contentIdFromR18Url(link.url);
    if (cid !== null) {
      contentId = cid;
      break;
    }
  }
  if (contentId === null) contentId = deriveContentId(item.code);
  if (contentId !== null) {
    const cid = contentId;
    const entry = cacheEntry(cid);
    state.cid = cid;
    if (entry.enumDone === true) {
      state.tried = true;
      state.found = (entry.enumUrls ?? []).length;
      for (const url of entry.enumUrls ?? []) {
        if (!state.images.includes(url)) state.images.push(url);
      }
      applyImage();
      paintBadge();
    } else {
      paintBadge();
      void fetchGalleryJson(cid).then((galleryUrls) => {
        if (!alive() || state.cid !== cid) return;
        if (galleryUrls !== null && galleryUrls.length > 0) {
          state.tried = true;
          state.found = galleryUrls.length;
          for (const url of galleryUrls) {
            if (!state.images.includes(url)) state.images.push(url);
          }
          applyImage();
          paintBadge();
        } else {
          paintBadge();
        }
      });
    }
  }

  return cover;
}
