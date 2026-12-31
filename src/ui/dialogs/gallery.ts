/**
 * 场景详情弹窗轮播：纯封面 → 预告位（封面占位）→ 剧照。
 *
 * - 第 1 张固定是纯封面（点击打开图片查看器）。
 * - 第 2 张是预告位（查询预告片开启时保留封面做背景占位）；打开弹窗即探测，
 *   右翻到预告位自动播放；没有预告/失败时在预告位提示原因。
 * - 第 3 张起是剧照（查询剧照开启时）；点击剧照仍打开图片查看器。
 * - 右下角「圆形预告状态徽章 + 页码」：探测/下载中旋转圆圈、可用主题色
 *   播放三角、无预告置灰三角、失败为中性三角 + 淡红 X；预告位有预告时隐藏，
 *   避免遮挡视频原生控件与进度条。
 * - 页码主题色：只要场景存在已落库剧照，所有页码（封面 / 预告位 / 剧照）都生效。
 * - 发现 Tab（surface=tab）复用同一组件与 yml 开关，但 persist=false：允许命中已有缓存/24h 短缓存，
 *   不写入持久缓存。
 */
import {
  type MediaProbeResult,
  mediaProbe,
  mediaTrailerEnsure,
  startTrailerTask,
  type TrailerEnsureResult,
} from "../../api/media";
import { readSettings } from "../../api/settings";
import { tc } from "../../core/i18n";
import { DEFAULT_SETTINGS, type Settings } from "../../core/settings";
import type { SceneItem } from "../../domain/scene";
import {
  clearCoverFailed,
  initialCoverUrl,
  markCoverFailed,
  probeCoverUrl,
  riskyCoverUrl,
} from "../components/cover";
import { openImageViewer, type ImageViewerHandle, type ImageViewerImage } from "./image-viewer";

const POLL_MS = 900;
const PROBE_DELAY_MS = 250;

const PLAY_TRIANGLE_SVG =
  '<svg class="ssd-carousel-trailer-play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>';
const CROSS_SVG =
  '<svg class="ssd-carousel-trailer-x" viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 7.5l9 9M16.5 7.5l-9 9" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/></svg>';

type Slide =
  | { kind: "cover"; url: string }
  | { kind: "trailer" }
  | { kind: "shot"; url: string; local: boolean; pending: boolean };

interface GalleryOptions {
  surface?: "page" | "tab";
}

function cssUrl(url: string): string {
  return `url('${url.replace(/'/g, "\\'")}')`;
}

export function buildGalleryCover(
  item: SceneItem,
  options: GalleryOptions = {},
): HTMLElement | null {
  let coverImage = initialCoverUrl(item.images);
  const riskyCover = riskyCoverUrl(item.images);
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

  const trailerBackdrop = document.createElement("div");
  trailerBackdrop.className = "ssd-carousel-trailer-backdrop";
  trailerBackdrop.hidden = true;

  hero.append(trailerBackdrop, video, overlay, prev, next, badgeBox);
  carousel.appendChild(hero);
  cover.appendChild(carousel);

  let settings: Settings = { ...DEFAULT_SETTINGS };
  let configured = false;
  let valid = true;
  let shotUrls: string[] = [];
  let shotLocals: boolean[] = [];
  let shotPending: boolean[] = [];
  let slides: Slide[] = [];
  let index = 0;
  let probe: MediaProbeResult | null = null;
  let probeState: "idle" | "loading" | "done" | "error" = "idle";
  let shotsProbeState: "idle" | "loading" | "done" | "error" = "idle";
  let trailerUrl = "";
  let trailerState: "idle" | "probing" | "downloading" | "ready" | "none" | "error" = "idle";
  let trailerError = "";
  let trailerBytes = 0;
  let trailerTotal = 0;
  let trailerTaskStarted = false;
  let waitingTaskPolls = 0;
  let pollTimer = 0;
  let shotPollTimer = 0;
  let shotPollFails = 0;
  let shotRequestSeq = 0;
  let probeTimer = 0;
  let suppressHeroClick = false;
  let disposed = false;
  let viewerHandle: ImageViewerHandle | null = null;
  let viewerToken = 0;
  const probeAbort = new AbortController();
  let observer: MutationObserver | null = null;

  const alive = (): boolean => valid && !disposed && cover.isConnected;

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    valid = false;
    if (probeTimer !== 0) {
      window.clearTimeout(probeTimer);
      probeTimer = 0;
    }
    stopPolling();
    stopShotPolling();
    probeAbort.abort();
    observer?.disconnect();
    if (viewerHandle !== null) {
      const handle = viewerHandle;
      viewerHandle = null;
      handle.close();
    }
  }

  function scheduleProbe(): void {
    if (probeTimer !== 0) window.clearTimeout(probeTimer);
    probeTimer = window.setTimeout(() => {
      probeTimer = 0;
      if (!alive()) return;
      void runProbe();
    }, PROBE_DELAY_MS);
  }

  function rebuildSlides(): void {
    const nextSlides: Slide[] = [];
    if (coverImage !== "") nextSlides.push({ kind: "cover", url: coverImage });
    if (settings.sceneTrailerEnabled) nextSlides.push({ kind: "trailer" });
    if (settings.sceneShotsEnabled) {
      shotUrls.forEach((url, i) => {
        nextSlides.push({
          kind: "shot",
          url,
          local: shotLocals[i] === true,
          pending: shotPending[i] === true,
        });
      });
    }
    slides = nextSlides;
    if (index >= slides.length) index = Math.max(0, slides.length - 1);
  }

  function paintOverlay(): void {
    overlay.replaceChildren();
    overlay.removeAttribute("role");
    overlay.removeAttribute("aria-label");
    const currentSlide = slides[index];
    if (currentSlide?.kind === "shot" && currentSlide.pending) {
      overlay.hidden = false;
      overlay.setAttribute("role", "status");
      overlay.setAttribute("aria-label", tc("正在下载剧照", "Downloading screenshot"));
      const spinner = document.createElement("span");
      spinner.className = "ssd-carousel-spinner";
      spinner.setAttribute("aria-hidden", "true");
      overlay.appendChild(spinner);
      return;
    }
    if (currentSlide?.kind !== "trailer") {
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
      text.textContent = tc("没有预告片", "No trailer");
      overlay.appendChild(text);
      return;
    }
    if (trailerState === "error") {
      overlay.hidden = false;
      const reason = trailerError !== "" ? trailerError : tc("未知原因", "Unknown error");
      const text = document.createElement("span");
      text.className = "ssd-carousel-overlay-text";
      text.textContent = tc(`预告加载失败：${reason}`, `Trailer failed to load: ${reason}`);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "ssd-carousel-retry";
      btn.textContent = tc("重试", "Retry");
      btn.addEventListener("click", (event) => {
        event.stopPropagation();
        void retryTrailer();
      });
      overlay.append(text, btn);
      return;
    }
    overlay.hidden = true;
  }

  function trailerBadgeKind(): "loading" | "ready" | "none" | "error" {
    if (trailerState === "ready" && trailerUrl !== "") return "ready";
    if (trailerState === "error") return "error";
    if (trailerState === "none") return "none";
    return "loading";
  }

  function paintBadge(): void {
    badgeBox.replaceChildren();
    const currentSlide = slides[index];
    // 有预告的预告位页隐藏右下角「徽章 + 页码」，避免遮住视频原生控件与进度条
    badgeBox.hidden =
      currentSlide?.kind === "trailer" && trailerState === "ready" && trailerUrl !== "";
    if (slides.length === 0) return;
    if (settings.sceneTrailerEnabled) {
      const kind = trailerBadgeKind();
      const badge = document.createElement("span");
      badge.className = `ssd-carousel-trailer is-${kind}`;
      badge.dataset.ssdTrailerBadge = "";
      badge.setAttribute("role", "img");
      let label = tc("正在探测预告片", "Checking for a trailer");
      if (kind === "ready") {
        label = tc("预告片", "Trailer");
        badge.innerHTML = PLAY_TRIANGLE_SVG;
      } else if (kind === "none") {
        label = tc("没有预告片", "No trailer");
        badge.innerHTML = PLAY_TRIANGLE_SVG;
      } else if (kind === "error") {
        label =
          trailerError !== ""
            ? tc(`预告加载失败：${trailerError}`, `Trailer failed to load: ${trailerError}`)
            : tc("预告加载失败", "Trailer failed to load");
        badge.innerHTML = PLAY_TRIANGLE_SVG + CROSS_SVG;
      } else {
        if (trailerState === "downloading") {
          label = tc("正在下载预告片", "Downloading trailer");
        }
        badge.innerHTML = '<span class="ssd-carousel-trailer-spin"></span>';
      }
      badge.title = label;
      badge.setAttribute("aria-label", label);
      badgeBox.appendChild(badge);
    }
    const counter = document.createElement("span");
    counter.className = "ssd-carousel-counter";
    const hasLocalShot = slides.some((slide) => slide.kind === "shot" && slide.local);
    if (hasLocalShot) {
      counter.classList.add("is-cached");
    }
    counter.dataset.ssdCounter = "";
    if (settings.sceneShotsEnabled && shotsProbeState === "loading") {
      counter.classList.add("is-loading");
      const spin = document.createElement("span");
      spin.className = "ssd-carousel-trailer-spin";
      counter.appendChild(spin);
      const label = tc("正在查询剧照", "Finding screenshots");
      counter.title = label;
      counter.setAttribute("aria-label", label);
    } else {
      counter.textContent = `${index + 1} / ${Math.max(1, slides.length)}`;
    }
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
    paintBadge();
    paintNav();
    paintOverlay();
    if (slide === undefined) {
      hero.style.backgroundImage = "";
      hero.style.backgroundColor = "#000";
      trailerBackdrop.hidden = true;
      video.hidden = true;
      video.pause();
      cover.hidden = configured;
      return;
    }
    cover.hidden = false;
    if (slide.kind === "cover" || slide.kind === "shot") {
      if (!video.hidden) video.pause();
      video.hidden = true;
      trailerBackdrop.hidden = true;
      if (slide.kind === "shot" && slide.pending) {
        hero.style.backgroundImage = "";
        hero.style.backgroundColor = "#000";
        hero.style.cursor = "default";
        return;
      }
      hero.style.backgroundImage = cssUrl(slide.url);
      hero.style.backgroundColor = "#000";
      hero.style.cursor = "zoom-in";
      return;
    }
    // trailer slide：轻微高斯模糊的封面做背景占位（独立占位层，不模糊视频与控件）
    hero.style.backgroundImage = "";
    hero.style.backgroundColor = "#000";
    trailerBackdrop.style.backgroundImage = coverImage !== "" ? cssUrl(coverImage) : "";
    trailerBackdrop.hidden = coverImage === "";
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

  type ViewerEntry = {
    slideIndex: number;
    entry: Extract<Slide, { kind: "cover" | "shot" }>;
  };

  function viewerEntries(): ViewerEntry[] {
    const list: ViewerEntry[] = [];
    slides.forEach((entry, slideIndex) => {
      if (entry.kind === "cover" || entry.kind === "shot") list.push({ entry, slideIndex });
    });
    return list;
  }

  function viewerImages(entries: ViewerEntry[]): ImageViewerImage[] {
    return entries.map(({ entry }) =>
      entry.kind === "shot" ? { url: entry.url, pending: entry.pending } : { url: entry.url },
    );
  }

  function syncViewer(): void {
    if (viewerHandle === null) return;
    viewerHandle.update(viewerImages(viewerEntries()));
  }

  function openViewerForCurrent(): void {
    const slide = slides[index];
    if (slide === undefined || (slide.kind !== "cover" && slide.kind !== "shot")) return;
    const entries = viewerEntries();
    if (entries.length === 0) return;
    const start = Math.max(
      entries.findIndex((item) => item.slideIndex === index),
      0,
    );
    const token = ++viewerToken;
    viewerHandle = openImageViewer({
      images: viewerImages(entries),
      startIndex: start,
      onClose: (viewerIndex) => {
        if (token === viewerToken) viewerHandle = null;
        if (!alive()) return;
        const target = viewerEntries()[viewerIndex]?.slideIndex;
        if (target === undefined || target === index) return;
        const old = slides[index];
        if (old?.kind === "trailer" && !video.hidden) video.pause();
        index = target;
        applySlide();
      },
    });
  }

  function stopPolling(): void {
    if (pollTimer !== 0) {
      window.clearTimeout(pollTimer);
      pollTimer = 0;
    }
  }

  function stopShotPolling(): void {
    if (shotPollTimer !== 0) {
      window.clearTimeout(shotPollTimer);
      shotPollTimer = 0;
    }
  }

  function hasPendingShots(): boolean {
    return shotPending.some((pending) => pending);
  }

  function trailerErrorText(error?: string): string {
    const text = error?.trim() ?? "";
    if (/^HTTP\s*403\b/i.test(text)) {
      return tc(
        "HTTP 403（源站地区限制，请使用日本节点）",
        "HTTP 403 (source region restriction — use a Japan node)",
      );
    }
    return text !== "" ? text : tc("未知原因", "Unknown error");
  }

  function showTrailerError(error?: string): void {
    trailerState = "error";
    trailerError = trailerErrorText(error);
    stopPolling();
    trailerUrl = "";
    video.hidden = true;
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
      trailerError = "";
      applySlide();
      return;
    }
    const sourceUrl = probe.trailerUrl;
    if (force) {
      trailerTaskStarted = false;
      waitingTaskPolls = 0;
      trailerState = "probing";
      trailerError = "";
      applySlide();
    } else if (trailerState === "idle") {
      trailerState = "probing";
      trailerError = "";
      applySlide();
    }
    let result: TrailerEnsureResult;
    try {
      result = await mediaTrailerEnsure(
        {
          source: item.host,
          scene_id: item.id,
          trailer_url: sourceUrl,
          persist,
          ...(force ? { force: true } : {}),
        },
        { signal: probeAbort.signal },
      );
    } catch (error) {
      if (!alive()) return;
      showTrailerError(error instanceof Error ? error.message : undefined);
      return;
    }
    if (!alive() || probe?.trailerUrl !== sourceUrl) return;
    if (result.status === "ok" && result.url !== "") {
      trailerUrl = result.url;
      trailerState = "ready";
      trailerError = "";
      applySlide();
      return;
    }
    if (result.status === "none") {
      trailerState = "none";
      trailerError = "";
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
      if (waitingTaskPolls >= 10) {
        showTrailerError(tc("下载任务未启动", "Download task did not start"));
      } else {
        startPolling();
      }
      return;
    }
    waitingTaskPolls = 0;
    if (!trailerTaskStarted) {
      trailerTaskStarted = true;
      try {
        await startTrailerTask(
          {
            source: item.host,
            scene_id: item.id,
            trailer_url: sourceUrl,
            persist,
            proxy: settings.trailerProxy.trim(),
            ...(force ? { force: true } : {}),
          },
          { signal: probeAbort.signal },
        );
      } catch (error) {
        if (!alive()) return;
        showTrailerError(error instanceof Error ? error.message : undefined);
        return;
      }
    }
    startPolling();
  }

  function retryTrailer(): void {
    if (probe === null || probe.trailerStatus !== "ok" || probe.trailerUrl === "") {
      probe = null;
      probeState = "idle";
      trailerState = "probing";
      trailerError = "";
      applySlide();
      void runProbe(true);
      return;
    }
    void ensureTrailer(true);
  }

  function applyShotResult(result: MediaProbeResult): void {
    shotUrls = [];
    shotLocals = [];
    shotPending = [];
    const seenShots = new Set<string>();
    result.shots.forEach((url, i) => {
      if (url === "" || seenShots.has(url)) return;
      seenShots.add(url);
      const local = Boolean(result.shotsLocal?.[i]) || url.startsWith("/plugin/");
      shotUrls.push(url);
      shotLocals.push(local);
      shotPending.push(!local && Boolean(result.shotsPending?.[i]));
    });
    rebuildSlides();
    // 剧照结果独立到达后立即刷新页码/上色/翻页，不等待预告片探测或其余剧照下载。
    applySlide();
    syncViewer();
  }

  function startShotPolling(): void {
    stopShotPolling();
    if (!alive() || !settings.sceneShotsEnabled || !hasPendingShots()) return;
    shotPollTimer = window.setTimeout(() => {
      shotPollTimer = 0;
      void pollShotsStatus();
    }, POLL_MS);
  }

  async function pollShotsStatus(): Promise<void> {
    if (!alive() || !settings.sceneShotsEnabled) return;
    const seq = ++shotRequestSeq;
    const links = item.urls.map((entry) => entry.url).filter((url) => url !== "");
    try {
      const result = await mediaProbe(
        {
          source: item.host,
          scene_id: item.id,
          links,
          enable_trailer: false,
          enable_shots: true,
          persist,
          poll: true,
          proxy: "",
        },
        { signal: probeAbort.signal },
      );
      if (!alive() || seq !== shotRequestSeq) return;
      shotPollFails = 0;
      applyShotResult(result);
      if (hasPendingShots()) startShotPolling();
    } catch {
      if (!alive() || seq !== shotRequestSeq) return;
      shotPollFails += 1;
      if (shotPollFails >= 8) {
        // 连续轮询失败：停止转圈，未完成的剧照退回源 URL。
        shotPending = shotPending.map(() => false);
        rebuildSlides();
        applySlide();
        return;
      }
      startShotPolling();
    }
  }

  async function probeShots(force: boolean): Promise<void> {
    if (!alive() || !settings.sceneShotsEnabled) return;
    stopShotPolling();
    shotPollFails = 0;
    const seq = ++shotRequestSeq;
    shotsProbeState = "loading";
    applySlide();
    const links = item.urls.map((entry) => entry.url).filter((url) => url !== "");
    try {
      const result = await mediaProbe(
        {
          source: item.host,
          scene_id: item.id,
          links,
          enable_trailer: false,
          enable_shots: true,
          persist,
          proxy: "",
          ...(force ? { force: true } : {}),
        },
        { signal: probeAbort.signal },
      );
      if (!alive() || seq !== shotRequestSeq) return;
      shotsProbeState = "done";
      applyShotResult(result);
      if (hasPendingShots()) startShotPolling();
    } catch {
      if (!alive() || seq !== shotRequestSeq) return;
      shotsProbeState = "error";
      applySlide();
    }
  }

  async function probeTrailer(force: boolean): Promise<void> {
    if (!alive() || !settings.sceneTrailerEnabled) return;
    probeState = "loading";
    trailerState = "probing";
    trailerError = "";
    applySlide();
    const links = item.urls.map((entry) => entry.url).filter((url) => url !== "");
    try {
      const result = await mediaProbe(
        {
          source: item.host,
          scene_id: item.id,
          links,
          enable_trailer: true,
          enable_shots: false,
          persist,
          proxy: settings.trailerProxy.trim(),
          ...(force ? { force: true } : {}),
        },
        { signal: probeAbort.signal },
      );
      if (!alive()) return;
      probe = result;
      probeState = "done";
      if (result.trailerStatus === "ok" && result.trailerUrl !== "") {
        await ensureTrailer(false);
      } else if (result.trailerStatus === "error") {
        trailerState = "error";
        trailerError = tc("探测失败", "Probe failed");
        applySlide();
      } else {
        trailerState = "none";
        trailerError = "";
        applySlide();
      }
    } catch {
      if (!alive()) return;
      probeState = "error";
      trailerState = "error";
      trailerError = tc("探测失败", "Probe failed");
      applySlide();
    }
  }

  async function runProbe(force = false): Promise<void> {
    if (!alive()) return;
    if (!settings.sceneTrailerEnabled && !settings.sceneShotsEnabled) return;
    const runShots = settings.sceneShotsEnabled && (force || shotsProbeState === "idle");
    const runTrailer = settings.sceneTrailerEnabled && (force || probeState === "idle");
    if (!runShots && !runTrailer) return;
    if (runShots) void probeShots(force);
    if (runTrailer) void probeTrailer(force);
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
    const slide = slides[index];
    if (slide === undefined || slide.kind === "trailer") return;
    if (slide.kind === "shot" && slide.pending) return;
    event.stopPropagation();
    openViewerForCurrent();
  });

  video.addEventListener("error", () => {
    if (slides[index]?.kind === "trailer") {
      showTrailerError(tc("视频播放失败", "Video playback failed"));
    }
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
      scheduleProbe();
    });

  // 多图源站（TPDB）：风险首图后台探测成功后再替换首帧后备图
  if (riskyCover !== "" && riskyCover !== coverImage && !disposed) {
    void probeCoverUrl(riskyCover).then((status) => {
      if (!valid || disposed) return;
      if (status === "ok") {
        clearCoverFailed(riskyCover);
        coverImage = riskyCover;
        rebuildSlides();
        applySlide();
        syncViewer();
      } else if (status === "error") {
        markCoverFailed(riskyCover);
      }
    });
  }

  let mountedPainted = false;
  observer =
    typeof MutationObserver === "undefined"
      ? null
      : new MutationObserver(() => {
          if (!cover.isConnected) {
            dispose();
            return;
          }
          if (!mountedPainted) {
            mountedPainted = true;
            // 挂载后立即画基础轮播 UI，不等 readSettings 查询返回。
            applySlide();
          }
        });
  observer?.observe(document.body, { childList: true, subtree: true });
  if (cover.isConnected) {
    mountedPainted = true;
    applySlide();
  }

  return cover;
}
