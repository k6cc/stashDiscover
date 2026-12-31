/**
 * 全屏图片查看器（参考 binge ImageLightbox）：场景详情里点击封面 / 剧照打开。
 *
 * 横向 scroll-snap 轨道：鼠标 / 触屏 pointer 拖动由本模块换算 scrollLeft；
 * 箭头 / 键盘平滑翻页；底部页码 + 右上角关闭；点击图片外空白关闭。
 * 键盘监听挂在 window capture，先于场景弹窗的 Esc / ←/→ 生效，避免误关或误翻下层场景。
 */
import { tc } from "../../core/i18n";
import { el } from "../dom";
import { MODAL_X_ICON } from "../icons";
import { bindBackClose } from "./back-stack";

const PREV_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
  'stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M15 18l-6-6 6-6"/></svg>';
const NEXT_ICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
  'stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M9 6l6 6-6 6"/></svg>';
const DRAG_RESUME_MS = 700;

export interface ImageViewerImage {
  url: string;
  /** 后台仍在下载的剧照：显示加载圈占位，可先翻页，完成后通过 update() 原地替换 */
  pending?: boolean;
}

export interface ImageViewerOptions {
  images: readonly (string | ImageViewerImage)[];
  startIndex?: number;
  /** 关闭时回传最后停留的图片下标（0 基；调用方据此同步当前选用图） */
  onClose?: (index: number) => void;
}

export interface ImageViewerHandle {
  close(): void;
  /** 原地更新图片列表（数量可增长 / URL 可从 pending 变为就绪），保持当前页与滚动位置 */
  update(images: readonly (string | ImageViewerImage)[]): void;
}

function normalizeImages(images: readonly (string | ImageViewerImage)[]): ImageViewerImage[] {
  const out: ImageViewerImage[] = [];
  for (const entry of images) {
    const item = typeof entry === "string" ? { url: entry } : entry;
    if (item.url === "") continue;
    out.push({ url: item.url, pending: item.pending === true });
  }
  return out;
}

let activeClose: (() => void) | null = null;

/** 关闭当前打开的查看器（场景弹窗销毁时兜底） */
export function closeImageViewer(): void {
  activeClose?.();
}

export function openImageViewer(options: ImageViewerOptions): ImageViewerHandle | null {
  const items = normalizeImages(options.images);
  if (items.length === 0) return null;
  activeClose?.();

  const startIndex = Math.min(Math.max(options.startIndex ?? 0, 0), items.length - 1);
  const previousFocus =
    document.activeElement instanceof HTMLElement ? document.activeElement : null;

  const root = el("div", "ssd-viewer");
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-label", tc("图片查看器", "Image viewer"));

  const track = el("div", "ssd-viewer-track");
  const slides: HTMLDivElement[] = [];
  const imgs: HTMLImageElement[] = [];
  const slideStates: Array<"idle" | "loading" | "loaded" | "error"> = [];
  function appendSlide(): void {
    const slide = el("div", "ssd-viewer-slide");
    const spinner = el("div", "ssd-viewer-spinner");
    spinner.setAttribute("aria-hidden", "true");
    const img = document.createElement("img");
    img.className = "ssd-viewer-image";
    img.alt = "";
    img.draggable = false;
    img.decoding = "async";
    const error = el("div", "ssd-viewer-error", tc("图片加载失败", "Failed to load image"));
    slide.append(spinner, img, error);
    track.appendChild(slide);
    slides.push(slide);
    imgs.push(img);
    slideStates.push("idle");
  }
  for (let i = 0; i < items.length; i++) appendSlide();

  const closeBtn = el("button", "ssd-viewer-close", MODAL_X_ICON);
  closeBtn.type = "button";
  closeBtn.title = tc("关闭", "Close");
  closeBtn.setAttribute("aria-label", tc("关闭", "Close"));

  const prev = el("button", "ssd-viewer-nav ssd-viewer-prev", PREV_ICON);
  prev.type = "button";
  prev.title = tc("上一张图片", "Previous image");
  prev.setAttribute("aria-label", tc("上一张图片", "Previous image"));

  const next = el("button", "ssd-viewer-nav ssd-viewer-next", NEXT_ICON);
  next.type = "button";
  next.title = tc("下一张图片", "Next image");
  next.setAttribute("aria-label", tc("下一张图片", "Next image"));

  const counter = el("div", "ssd-viewer-counter");
  counter.setAttribute("aria-hidden", "true");

  root.append(track, prev, next, counter, closeBtn);

  let closed = false;
  let releaseHistory: (() => void) | null = null;
  let index = startIndex;
  let raf = 0;
  let suppressClick = false;
  let dragState: {
    startX: number;
    startScroll: number;
    pointerId: number;
    didDrag: boolean;
  } | null = null;
  let cancelSnapRestore: (() => void) | null = null;

  const paint = (): void => {
    counter.textContent = `${index + 1} / ${items.length}`;
    prev.hidden = index <= 0;
    next.hidden = index >= items.length - 1;
  };

  function ensureLoaded(i: number): void {
    if (closed || i < 0 || i >= items.length) return;
    const item = items[i];
    if (item === undefined || item.pending) return;
    if (slideStates[i] !== "idle") return;
    const img = imgs[i];
    const slide = slides[i];
    if (img === undefined || slide === undefined) return;
    slideStates[i] = "loading";
    slide.classList.add("is-loading");
    const onLoad = (): void => {
      img.onload = null;
      img.onerror = null;
      if (closed || slideStates[i] !== "loading") return;
      slideStates[i] = "loaded";
      slide.classList.remove("is-loading");
      slide.classList.add("is-loaded");
      if (index === i) prefetchNext(i);
    };
    const onError = (): void => {
      img.onload = null;
      img.onerror = null;
      if (closed || slideStates[i] !== "loading") return;
      slideStates[i] = "error";
      slide.classList.remove("is-loading");
      slide.classList.add("is-error");
      if (index === i) prefetchNext(i);
    };
    img.onload = onLoad;
    img.onerror = onError;
    img.src = item.url;
    if (img.complete) {
      if (img.naturalWidth > 0) onLoad();
      else onError();
    }
  }

  function resetSlide(i: number): void {
    const img = imgs[i];
    const slide = slides[i];
    if (img === undefined || slide === undefined) return;
    img.onload = null;
    img.onerror = null;
    img.removeAttribute("src");
    slide.classList.remove("is-loading", "is-loaded", "is-error");
    slideStates[i] = "idle";
  }

  function updateImages(nextImages: readonly (string | ImageViewerImage)[]): void {
    if (closed) return;
    const nextItems = normalizeImages(nextImages);
    if (nextItems.length === 0) return;
    const oldLength = items.length;
    const sharedLength = Math.min(oldLength, nextItems.length);
    for (let i = 0; i < sharedLength; i++) {
      const previous = items[i];
      const next = nextItems[i];
      if (previous === undefined || next === undefined) continue;
      if (next.pending) {
        if (!previous.pending || previous.url !== next.url) resetSlide(i);
      } else if (previous.pending || previous.url !== next.url) {
        resetSlide(i);
      }
      items[i] = next;
    }
    if (nextItems.length > oldLength) {
      for (let i = oldLength; i < nextItems.length; i++) {
        const next = nextItems[i];
        if (next === undefined) continue;
        items.push(next);
        appendSlide();
      }
    } else if (nextItems.length < oldLength) {
      for (let i = oldLength - 1; i >= nextItems.length; i--) {
        slides[i]?.remove();
      }
      items.length = nextItems.length;
      slides.length = nextItems.length;
      imgs.length = nextItems.length;
      slideStates.length = nextItems.length;
      if (index >= items.length) {
        index = items.length - 1;
        const width = track.clientWidth;
        if (width > 0) track.scrollLeft = index * width;
      }
    }
    paint();
    activateCurrent();
  }

  /** 只预取当前页的下一张；当前页未落定、拖动中或已切换时不加载 */
  function prefetchNext(from: number): void {
    if (closed || index !== from) return;
    if (track.classList.contains("is-dragging")) return;
    if (from + 1 >= items.length) return;
    ensureLoaded(from + 1);
  }

  function activateCurrent(): void {
    if (closed) return;
    const current = index;
    ensureLoaded(current);
    if (slideStates[current] === "loaded" || slideStates[current] === "error") {
      prefetchNext(current);
    }
  }

  const syncIndex = (): void => {
    if (closed) return;
    const width = track.clientWidth;
    if (width <= 0) return;
    const nextIndex = Math.min(Math.max(Math.round(track.scrollLeft / width), 0), items.length - 1);
    if (nextIndex === index) return;
    index = nextIndex;
    paint();
    activateCurrent();
  };

  const onScroll = (): void => {
    if (raf !== 0) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      syncIndex();
    });
  };

  const step = (delta: number): void => {
    if (closed) return;
    const width = track.clientWidth;
    if (width <= 0) return;
    const current = Math.min(Math.max(Math.round(track.scrollLeft / width), 0), items.length - 1);
    const target = Math.min(Math.max(current + delta, 0), items.length - 1);
    if (target === current) return;
    track.scrollTo({ left: target * width, behavior: "smooth" });
  };

  const scheduleSnapRestore = (): void => {
    let done = false;
    const restore = (): void => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      track.removeEventListener("scrollend", restore);
      if (cancelSnapRestore === cancel) cancelSnapRestore = null;
      track.classList.remove("is-dragging");
      activateCurrent();
    };
    const cancel = (): void => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      track.removeEventListener("scrollend", restore);
      if (cancelSnapRestore === cancel) cancelSnapRestore = null;
    };
    // Safari 无 scrollend：700ms 覆盖一屏 smooth 滚动时长
    const timer = window.setTimeout(restore, DRAG_RESUME_MS);
    track.addEventListener("scrollend", restore);
    cancelSnapRestore = cancel;
  };

  const endDrag = (endX: number): void => {
    const drag = dragState;
    dragState = null;
    if (drag === null) return;
    if (drag.didDrag) suppressClick = true;
    try {
      if (track.hasPointerCapture(drag.pointerId)) track.releasePointerCapture(drag.pointerId);
    } catch {
      // 老浏览器没有 pointer capture
    }
    const width = track.clientWidth;
    if (width <= 0) {
      track.classList.remove("is-dragging");
      return;
    }
    const startPage = Math.round(drag.startScroll / width);
    const displacement = drag.startX - endX;
    const threshold = Math.min(width * 0.2, 200);
    let target = startPage;
    if (displacement > threshold) target = startPage + 1;
    else if (displacement < -threshold) target = startPage - 1;
    target = Math.min(Math.max(target, 0), items.length - 1);
    track.scrollTo({ left: target * width, behavior: "smooth" });
    scheduleSnapRestore();
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (closed || !event.isPrimary) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    // 先取消挂起的 snap 恢复，再中止平滑滚动，避免拖拽期间被吸附回吸
    if (cancelSnapRestore !== null) {
      cancelSnapRestore();
      cancelSnapRestore = null;
    }
    track.scrollTo({ left: track.scrollLeft, behavior: "auto" });
    dragState = {
      startX: event.clientX,
      startScroll: track.scrollLeft,
      pointerId: event.pointerId,
      didDrag: false,
    };
    suppressClick = false;
    track.classList.add("is-dragging");
  };

  const onPointerMove = (event: PointerEvent): void => {
    const drag = dragState;
    if (drag === null || event.pointerId !== drag.pointerId) return;
    if (event.pointerType === "mouse" && event.buttons === 0) {
      endDrag(event.clientX);
      return;
    }
    const dx = event.clientX - drag.startX;
    if (!drag.didDrag && Math.abs(dx) > 6) {
      drag.didDrag = true;
      try {
        track.setPointerCapture(drag.pointerId);
      } catch {
        // 老浏览器忽略，document 监听兜底
      }
    }
    if (drag.didDrag) track.scrollLeft = drag.startScroll - dx;
  };

  const onPointerUp = (event: PointerEvent): void => {
    const drag = dragState;
    if (drag === null || event.pointerId !== drag.pointerId) return;
    endDrag(event.clientX);
  };

  const onPointerCancel = (event: PointerEvent): void => {
    const drag = dragState;
    if (drag === null || event.pointerId !== drag.pointerId) return;
    endDrag(drag.startX);
  };

  const onKey = (event: KeyboardEvent): void => {
    if (closed) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopImmediatePropagation();
      step(-1);
      return;
    }
    if (event.key === "ArrowRight") {
      event.preventDefault();
      event.stopImmediatePropagation();
      step(1);
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeBtn.focus({ preventScroll: true });
    }
  };

  function close(): void {
    if (closed) return;
    closed = true;
    releaseHistory?.();
    releaseHistory = null;
    const width = track.clientWidth;
    const finalIndex =
      width > 0
        ? Math.min(Math.max(Math.round(track.scrollLeft / width), 0), items.length - 1)
        : index;
    if (cancelSnapRestore !== null) {
      cancelSnapRestore();
      cancelSnapRestore = null;
    }
    if (raf !== 0) cancelAnimationFrame(raf);
    window.removeEventListener("keydown", onKey, true);
    document.removeEventListener("pointermove", onPointerMove);
    document.removeEventListener("pointerup", onPointerUp);
    document.removeEventListener("pointercancel", onPointerCancel);
    track.removeEventListener("scroll", onScroll);
    root.remove();
    document.body.classList.remove("ssd-viewer-open");
    if (activeClose === close) activeClose = null;
    if (previousFocus !== null && previousFocus.isConnected) {
      previousFocus.focus({ preventScroll: true });
    }
    options.onClose?.(finalIndex);
  }

  activeClose = close;
  prev.addEventListener("click", (event) => {
    event.stopPropagation();
    step(-1);
  });
  next.addEventListener("click", (event) => {
    event.stopPropagation();
    step(1);
  });
  closeBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    close();
  });
  root.addEventListener("click", (event) => {
    if (closed) return;
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest(".ssd-viewer-image") !== null) return;
    if (target.closest(".ssd-viewer-close, .ssd-viewer-nav") !== null) return;
    if (target === track || target.closest(".ssd-viewer-slide") !== null) close();
  });
  track.addEventListener("scroll", onScroll, { passive: true });
  track.addEventListener("pointerdown", onPointerDown);
  document.addEventListener("pointermove", onPointerMove);
  document.addEventListener("pointerup", onPointerUp);
  document.addEventListener("pointercancel", onPointerCancel);
  window.addEventListener("keydown", onKey, true);

  paint();
  document.body.appendChild(root);
  releaseHistory = bindBackClose(close);
  document.body.classList.add("ssd-viewer-open");
  const initialWidth = track.clientWidth;
  if (initialWidth > 0) track.scrollLeft = startIndex * initialWidth;
  requestAnimationFrame(() => {
    if (closed) return;
    const width = track.clientWidth;
    if (width > 0) track.scrollLeft = startIndex * width;
    syncIndex();
  });
  activateCurrent();
  closeBtn.focus({ preventScroll: true });

  return { close, update: updateImages };
}
