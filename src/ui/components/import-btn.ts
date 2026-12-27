/** 入库 / 订阅按钮：已在本库（或已订阅）时禁用并写状态文案。 */
import { tc } from "../../core/i18n";
import { el } from "../dom";

/** 订阅按钮的悬停提示：同时保存无文件场景元数据时预告会先建库场景。 */
export function subscribeBtnTitle(preCreate: boolean): string {
  return preCreate
    ? tc("订阅到补档，同时创建库场景", "Subscribe to Backfill and create a library scene")
    : tc("订阅到补档，默认只入补档队列", "Subscribe to Backfill (queue only by default)");
}

export interface ImportBtnOptions {
  owned: boolean;
  onImport: () => void;
  /** 额外禁用（例如动作还没接线） */
  disabled?: boolean;
  /** 文案变体：import=加入库（发现页关闭或补档关闭），subscribe=订阅（发现页和补档都开启） */
  variant?: "import" | "subscribe";
  /** 订阅时是否同时预创建无文件库场景（Backfill: Pre-create Scene） */
  preCreate?: boolean;
}

export function createImportBtn(options: ImportBtnOptions): HTMLButtonElement {
  const subscribe = options.variant === "subscribe";
  const button = el("button", "ssd-import-btn");
  button.type = "button";
  const idle = subscribe ? tc("订阅", "Subscribe") : tc("加入库", "Add to library");
  const done = subscribe ? tc("已订阅", "Subscribed") : tc("在库中", "In Library");
  button.textContent = options.owned ? done : idle;
  button.disabled = options.owned || options.disabled === true;
  button.classList.toggle("is-owned", options.owned);
  button.title = options.owned
    ? subscribe
      ? tc("这条场景已在补档订阅中", "This scene is already in the Backfill queue")
      : tc("这条场景已在你的本地库中", "This scene is already in your library")
    : subscribe
      ? subscribeBtnTitle(options.preCreate === true)
      : tc("把这条场景写入 Stash 库", "Add this scene to your Stash library");
  if (!options.owned && options.disabled !== true) {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      options.onImport();
    });
  }
  return button;
}
