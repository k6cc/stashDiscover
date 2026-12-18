/** 入库 / 订阅按钮：已在本库（或已订阅）时禁用并写状态文案。 */
import { tc } from "../../core/i18n";
import { el } from "../dom";

export interface ImportBtnOptions {
  owned: boolean;
  onImport: () => void;
  /** 额外禁用（例如动作还没接线） */
  disabled?: boolean;
  /** 文案变体：import=入库（发现页关闭），subscribe=订阅（发现页开启，P3） */
  variant?: "import" | "subscribe";
}

export function createImportBtn(options: ImportBtnOptions): HTMLButtonElement {
  const subscribe = options.variant === "subscribe";
  const button = el("button", "ssd-import-btn");
  button.type = "button";
  const idle = subscribe ? tc("订阅", "Subscribe") : tc("入库", "Add to library");
  const done = subscribe ? tc("已订阅", "Subscribed") : tc("在库中", "In Library");
  button.textContent = options.owned ? done : idle;
  button.disabled = options.owned || options.disabled === true;
  button.classList.toggle("is-owned", options.owned);
  button.title = options.owned
    ? subscribe
      ? tc("这条场景已在补档订阅中", "This scene is already in the Backfill queue")
      : tc("这条场景已在你的本地库中", "This scene is already in your library")
    : subscribe
      ? tc("订阅到补档，默认只入补档队列", "Subscribe to Backfill (queue only by default)")
      : tc("把这条场景写入 Stash 库", "Add this scene to your Stash library");
  if (!options.owned && options.disabled !== true) {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      options.onImport();
    });
  }
  return button;
}
