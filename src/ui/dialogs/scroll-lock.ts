/**
 * 全屏弹窗背景滚动锁：多个弹窗嵌套时按 token 计数，最后一个关闭才解除 `ssd-modal-open`。
 */
const modalLocks = new Set<symbol>();

export function acquireModalScrollLock(): () => void {
  const token = Symbol("modal-scroll-lock");
  modalLocks.add(token);
  document.documentElement.classList.add("ssd-modal-open");
  return () => {
    if (!modalLocks.delete(token)) return;
    if (modalLocks.size === 0) document.documentElement.classList.remove("ssd-modal-open");
  };
}
