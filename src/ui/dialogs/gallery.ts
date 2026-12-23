/**
 * 场景详情弹窗轮播：预告位 + 剧照（参考 stashDiscoverLite 的 SceneCarousel / TrailerSlide）。
 *
 * - 查询预告片（yml 开关）：第 1 张预告位，封面做背景占位；打开自动探测，有预告自动加载播放，
 *   没有预告显示「没有预告」；查询预告片关闭时预告位整张隐藏。
 * - 查询剧照（yml 开关）：第 2 张起剧照；关闭后不探测剧照。
 * - 两个都关：只有第 1 张静态封面，不发起媒体探测。
 * - 发现 Tab（surface=tab）复用同一组件与 yml 开关，但 persist=false：允许命中已有缓存/24h 短缓存，
 *   不写入 30 天持久缓存。
 */
import {
  mediaProbe,
  mediaTrailerEnsure,
  startTrailerTask,
  type MediaProbeResult,
  type TrailerEnsureResult,
} from "../../api/media";
import { readSettings } from "../../api/settings";
import { DEFAULT_SETTINGS, type Settings } from "../../core/settings";
import { tc } from "../../core/i18n";
import type { SceneItem } from "../../domain/scene";
import { openImageViewer } from "./image-viewer";

const POLL_MS = 900;
const VIDEO_ERROR_TEXT = "预告加载失败，点击重试";

type Slide = { kind: "trailer" } | { kind: "image"; url: string; source: "cover" | "shot" };

interface GalleryOptions {
  surface?: "page" | "tab";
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

function coverUrl(item: SceneItem): string {
  return dedupe(item.images.filter((url) => url !== ""))[0] ?? "";
}

function cssUrl(url: string): string {
  return `url('${url.replace(/'/g, "\\'")}')`;
}

export function buildGalleryCover(
  item: SceneItem,
  options: GalleryOptions = {},
): HTMLElement | null {
  const coverImage = coverUrl(item);
  const surface = options.surface === "tab" ? "tab" : "page";
  const persist = surface !== "tab";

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

  const video = document.createElement("video");
  video.className = "ssd-carousel-video";
  video.controls = true;
  video.muted = true;
  video.playsInline = true;
  video.preload = "metadata";
  video.hidden = true;

  const overlay = document.createElement("div");
  overlay.className = "ssd-carousel-overlay";
  overlay.hidden = true;

  hero.append(video, overlay, prev, next, badgeBox);
  carousel.appendChild(hero);
  cover.appendChild(carousel);

  let settings: Settings = { ...DEFAULT_SETTINGS };
  let configured = false;
  let valid = true;
  let shotUrls: string[] = [];
  let slides: Slide[] = [];
  let index = 0;
  let probe: MediaProbeResult | null = null;
  let probeState: "idle" | "loading" | "done" | "error" = "idle";
  let trailerUrl = "";
  let trailerState: "idle" | "probing" | "downloading" | "ready" | "none" | "error" = "idle";
  let trailerBytes = 0;
  let trailerTotal = 0;
  let trailerTaskStarted = false;
  let waitingTaskPolls = 0;
  let pollTimer = 0;
  let suppressHeroClick = false;
  let overlayRetry: HTMLButtonElement | null = null;

  const alive = (): boolean => valid && cover.isConnected;

  function imageSlides(): Array<{ url: string; source: "cover" | "shot" }> {
    const out: Array<{ url: string; source: "cover" | "shot" }> = [];
    if (!settings.sceneTrailerEnabled && coverImage !== "") {
      out.push({ url: coverImage, source: "cover" });
    }
    if (settings.sceneShotsEnabled) {
      for (const url of shotUrls) out.push({ url, source: "shot" });
    }
    return out;
  }

  function rebuildSlides(): void {
    const nextSlides: Slide[] = [];
    if (settings.sceneTrailerEnabled) nextSlides.push({ kind: "trailer" });
    for (const img of imageSlides()) nextSlides.push({ kind: "image", ...img });
    if (nextSlides.length === 0 && coverImage !== "") {
      nextSlides.push({ kind: "image", url: coverImage, source: "cover" });
    }
    slides = nextSlides;
    if (index >= slides.length) index = Math.max(0, slides.length - 1);
  }

  function paintOverlay(): void {
    overlay.replaceChildren();
    overlayRetry = null;
    if (slides[index]?.kind !== "trailer") {
      overlay.hidden = true;
      return;
    }
    if (trailerState === "probing" || probeState === "loading") {
      overlay.hidden = false;
      const spinner = document.createElement("span");
      spinner.className = "ssd-carousel-spinner";
      const text = document.createElement("span");
      text.textContent = tc("正在探测预告片…", "Checking for a trailer…");
      overlay.append(spinner, text);
      return;
    }
    if (trailerState === "downloading") {
      overlay.hidden = false;
      const spinner = document.createElement("span");
      spinner.className = "ssd-carousel-spinner";
      const label =
        trailerTotal > 0 ? `${Math.min(99, Math.round((trailerBytes / trailerTotal) * 100))}%` : "";
      const text = document.createElement("span");
      text.textContent = tc("预告片下载中…", "Downloading trailer…") + (label ? ` ${label}` : "");
      overlay.append(spinner, text);
      return;
    }
    if (trailerState === "none") {
      overlay.hidden = false;
      const text = document.createElement("span");
      text.textContent = tc("没有预告", "No trailer");
      overlay.appendChild(text);
      return;
    }
    if (trailerState === "error") {
      overlay.hidden = false;
      const text = document.createElement("span");
      text.textContent = tc("预告加载失败，点击重试", "Trailer failed to load — click to retry");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ssd-carousel-retry";
      btn.textContent = tc("重试", "Retry");
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        void ensureTrailer(true);
      });
      overlay.append(text, btn);
      overlayRetry = btn;
      return;
    }
    overlay.hidden = true;
  }

  function paintBadge(): void {
    badgeBox.replaceChildren();
    if (slides.length === 0) return;
    const counter = document.createElement("span");
    counter.className = "ssd-carousel-counter";
    counter.dataset.ssdCounter = "";
    counter.textContent = `${index + 1} / ${Math.max(1, slides.length)}`;
    badgeBox.appendChild(counter);
  }

  function paintNav(): void {
    const multiple = slides.length > 1;
    prev.disabled = !multiple;
    next.disabled = !multiple;
  }

  function applySlide(): void {
    if (!alive()) return;
    const slide = slides[index];
    prev.disabled = slides.length <= 1;
    next.disabled = slides.length <= 1;
    paintBadge();
    paintNav();
    paintOverlay();
    if (slide === undefined) {
      hero.style.backgroundImage = "";
      hero.style.backgroundColor = "#000";
      video.hidden = true;
      video.pause();
      cover.hidden = configured;
      return;
    }
    cover.hidden = false;
    if (slide.kind === "image") {
      if (!video.hidden) video.pause();
      video.hidden = true;
      overlay.hidden = true;
      hero.style.backgroundImage = cssUrl(slide.url);
      hero.style.backgroundColor = "#000";
      hero.style.cursor = "zoom-in";
      return;
    }
    // trailer slide：封面做背景占位
    hero.style.backgroundImage = coverImage !== "" ? cssUrl(coverImage) : "";
    hero.style.backgroundColor = "#000";
    hero.style.cursor = "default";
    if (trailerState === "ready" && trailerUrl !== "") {
      video.hidden = false;
      if (!video.src.endsWith(trailerUrl)) video.src = trailerUrl;
      const started = video.play();
      if (started !== undefined) started.catch(() => undefined);
    } else {
      if (!video.hidden) video.pause();
      video.hidden = true;
    }
  }

  function step(delta: number): void {
    if (slides.length <= 1) return;
    const old = slides[index];
    if (old?.kind === "trailer" && !video.hidden) video.pause();
    index = (index + delta + slides.length) % slides.length;
    applySlide();
  }

  function imageList(): string[] {
    return slides
      .filter((slide): slide is Extract<Slide, { kind: "image" }> => slide.kind === "image")
      .map((slide) => slide.url);
  }

  function openViewerForCurrent(): void {
    const slide = slides[index];
    if (slide === undefined || slide.kind !== "image") return;
    const images = imageList();
    const start = images.indexOf(slide.url);
    if (images.length === 0) return;
    openImageViewer({ images, startIndex: Math.max(start, 0) });
  }

  function stopPolling(): void {
    if (pollTimer !== 0) {
      window.clearTimeout(pollTimer);
      pollTimer = 0;
    }
  }

  function trailerErrorText(error?: string): string {
    return error && error !== "" ? error : VIDEO_ERROR_TEXT;
  }

  function showTrailerError(error?: string): void {
    trailerState = "error";
    stopPolling();
    trailerUrl = "";
    video.hidden = true;
    const text = trailerErrorText(error);
    if (overlayRetry !== null) overlayRetry.title = text;
    applySlide();
  }

  function startPolling(): void {
    stopPolling();
    if (!alive()) return;
    pollTimer = window.setTimeout(() => void ensureTrailer(false), POLL_MS);
  }

  async function ensureTrailer(force: boolean): Promise<void> {
    if (!alive() || !settings.sceneTrailerEnabled) return;
    if (probe === null || probe.trailerStatus !== "ok" || probe.trailerUrl === "") {
      trailerState = "none";
      applySlide();
      return;
    }
    const sourceUrl = probe.trailerUrl;
    if (force) {
      trailerTaskStarted = false;
      waitingTaskPolls = 0;
      trailerState = "probing";
      applySlide();
    } else if (trailerState === "idle") {
      trailerState = "probing";
      applySlide();
    }
    let result: TrailerEnsureResult;
    try {
      result = await mediaTrailerEnsure({
        source: item.host,
        scene_id: item.id,
        trailer_url: sourceUrl,
        persist,
        ...(force ? { force: true } : {}),
      });
    } catch (error) {
      showTrailerError(error instanceof Error ? error.message : undefined);
      return;
    }
    if (!alive() || probe?.trailerUrl !== sourceUrl) return;
    if (result.status === "ok" && result.url !== "") {
      trailerUrl = result.url;
      trailerState = "ready";
      applySlide();
      return;
    }
    if (result.status === "none") {
      trailerState = "none";
      applySlide();
      return;
    }
    if (result.status === "error") {
      showTrailerError(result.detail);
      return;
    }
    if (result.status === "downloading") {
      waitingTaskPolls = 0;
      trailerState = "downloading";
      trailerBytes = result.bytes;
      trailerTotal = result.totalBytes;
      applySlide();
      startPolling();
      return;
    }
    // ready：发起 Stash 插件 task（后端下载），随后轮询 ensure
    trailerState = "downloading";
    trailerBytes = result.bytes;
    trailerTotal = result.totalBytes;
    applySlide();
    if (trailerTaskStarted) {
      // 任务刚入队时台账可能还没写入 downloading；多次仍 ready 说明任务没跑起来。
      waitingTaskPolls += 1;
      if (waitingTaskPolls >= 10) showTrailerError();
      else startPolling();
      return;
    }
    waitingTaskPolls = 0;
    if (!trailerTaskStarted) {
      trailerTaskStarted = true;
      try {
        await startTrailerTask({
          source: item.host,
          scene_id: item.id,
          trailer_url: sourceUrl,
          persist,
          ...(force ? { force: true } : {}),
        });
      } catch (error) {
        showTrailerError(error instanceof Error ? error.message : undefined);
        return;
      }
    }
    startPolling();
  }

  async function runProbe(): Promise<void> {
    if (!alive() || probeState !== "idle") return;
    if (!settings.sceneTrailerEnabled && !settings.sceneShotsEnabled) return;
    probeState = "loading";
    if (settings.sceneTrailerEnabled) {
      trailerState = "probing";
      applySlide();
    }
    const links = item.urls.map((entry) => entry.url).filter((url) => url !== "");
    try {
      const result = await mediaProbe({
        source: item.host,
        scene_id: item.id,
        links,
        enable_trailer: settings.sceneTrailerEnabled,
        enable_shots: settings.sceneShotsEnabled,
        persist,
      });
      if (!alive()) return;
      probe = result;
      probeState = "done";
      shotUrls = settings.sceneShotsEnabled ? dedupe(result.shots) : [];
      rebuildSlides();
      if (!settings.sceneTrailerEnabled) {
        trailerState = "none";
        applySlide();
        return;
      }
      if (result.trailerStatus === "ok" && result.trailerUrl !== "") {
        await ensureTrailer(false);
      } else if (result.trailerStatus === "error") {
        trailerState = "error";
        applySlide();
      } else {
        trailerState = "none";
        applySlide();
      }
    } catch {
      if (!alive()) return;
      probeState = "error";
      if (settings.sceneTrailerEnabled) {
        trailerState = "error";
      }
      applySlide();
    }
  }

  prev.addEventListener("click", (event) => {
    event.stopPropagation();
    step(-1);
  });
  next.addEventListener("click", (event) => {
    event.stopPropagation();
    step(1);
  });

  let tsx = 0;
  let tsy = 0;
  let tracking = false;
  hero.addEventListener(
    "touchstart",
    (event) => {
      suppressHeroClick = false;
      if (event.touches.length !== 1) {
        tracking = false;
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (target !== null && target.closest("video,button") !== null) {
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
      step(dx < 0 ? 1 : -1);
      suppressHeroClick = true;
      window.setTimeout(() => {
        suppressHeroClick = false;
      }, 400);
    },
    { passive: true },
  );

  hero.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target !== null && target.closest("button,video") !== null) return;
    if (suppressHeroClick) {
      suppressHeroClick = false;
      return;
    }
    if (slides[index]?.kind !== "image") return;
    event.stopPropagation();
    openViewerForCurrent();
  });

  video.addEventListener("error", () => {
    if (slides[index]?.kind === "trailer") showTrailerError();
  });

  // 初始：未读设置前先不请求；设置到达后决定轮播结构并探测。
  if (coverImage !== "") hero.style.backgroundImage = cssUrl(coverImage);
  rebuildSlides();
  applySlide();

  void readSettings()
    .catch(() => DEFAULT_SETTINGS)
    .then((loaded) => {
      if (!alive()) return;
      settings = loaded;
      configured = true;
      rebuildSlides();
      applySlide();
      void runProbe();
    });

  const observer =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(() => {
          if (!cover.isConnected) {
            valid = false;
            stopPolling();
            observer?.disconnect();
          }
        });
  observer?.observe(document.body, { childList: true, subtree: true });

  if (!configured && coverImage === "") {
    // 仍返回节点：查询预告片开启时即使没有封面也能显示预告位与「没有预告」。
  }
  return cover;
}
