/**
 * 弹窗返回键栈：插件弹窗（场景详情、图片查看器、入库预览、设置弹窗等）共用一条
 * history 哨兵记录，手机 / 浏览器返回键一次只关最上面那层弹窗，不退出当前页面。
 */
interface BackEntry {
  close: () => void;
  released: boolean;
}

interface BackState {
  __ssdBack?: unknown;
}

const SENTINEL = "ssd-dialog";

const stack: BackEntry[] = [];
let listening = false;
let pendingBack: number | null = null;
let pendingRestore: { x: number; y: number } | null = null;

function currentToken(): unknown {
  const state = window.history.state as BackState | null;
  return state !== null && typeof state === "object" ? state.__ssdBack : undefined;
}

function pushSentinel(): void {
  if (currentToken() === SENTINEL) return;
  try {
    const prev = window.history.state;
    const base: Record<string, unknown> =
      prev !== null && typeof prev === "object" ? { ...(prev as Record<string, unknown>) } : {};
    base.__ssdBack = SENTINEL;
    window.history.pushState(base, "");
  } catch {
    // history 不可用（极端环境）时退回普通 Esc / 按钮关闭
  }
}

function listen(): void {
  if (!listening) {
    window.addEventListener("popstate", onPop);
    listening = true;
  }
}

function unlisten(): void {
  if (listening) {
    window.removeEventListener("popstate", onPop);
    listening = false;
  }
}

function onPop(): void {
  if (currentToken() === SENTINEL) return;
  const restore = pendingRestore;
  pendingRestore = null;
  if (restore !== null) {
    // 浏览器在 popstate 之后才恢复上一条历史的滚动位置，下一帧再压回去
    window.requestAnimationFrame(() => {
      window.scrollTo(restore.x, restore.y);
    });
  }
  const top = stack[stack.length - 1];
  if (top === undefined) {
    unlisten();
    return;
  }
  top.released = true;
  stack.pop();
  top.close();
  if (stack.length > 0) {
    pushSentinel();
  } else {
    unlisten();
  }
}

function scheduleConsumeSentinel(): void {
  if (pendingBack !== null) window.clearTimeout(pendingBack);
  pendingBack = window.setTimeout(() => {
    pendingBack = null;
    if (stack.length === 0 && currentToken() === SENTINEL) {
      pendingRestore = { x: window.scrollX, y: window.scrollY };
      try {
        window.history.back();
      } catch {
        pendingRestore = null;
      }
    }
  }, 0);
}

function release(entry: BackEntry, fromPop: boolean): void {
  if (entry.released) return;
  entry.released = true;
  const index = stack.indexOf(entry);
  if (index >= 0) stack.splice(index, 1);
  if (fromPop) return;
  if (stack.length === 0) {
    scheduleConsumeSentinel();
  }
}

/** 打开弹窗时调用；返回关闭弹窗时要调用的释放函数 */
export function bindBackClose(close: () => void): () => void {
  if (pendingBack !== null) {
    window.clearTimeout(pendingBack);
    pendingBack = null;
  }
  pushSentinel();
  const entry: BackEntry = { close, released: false };
  stack.push(entry);
  listen();
  return () => release(entry, false);
}
