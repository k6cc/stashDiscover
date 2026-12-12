/** 入库按钮：已在本库时禁用并写「在库中」。 */
import { tc } from "../../core/i18n";
import { el } from "../dom";

export interface ImportBtnOptions {
  owned: boolean;
  onImport: () => void;
  /** 额外禁用（例如动作还没接线） */
  disabled?: boolean;
}

export function createImportBtn(options: ImportBtnOptions): HTMLButtonElement {
  const button = el("button", "ssd-import-btn");
  button.type = "button";
  button.textContent = options.owned ? tc("在库中", "In Library") : tc("入库", "Add to library");
  button.disabled = options.owned || options.disabled === true;
  button.classList.toggle("is-owned", options.owned);
  button.title = options.owned
    ? tc("这条场景已在你的本地库中", "This scene is already in your library")
    : tc("把这条场景写入 Stash 库", "Add this scene to your Stash library");
  if (!options.owned && options.disabled !== true) {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      options.onImport();
    });
  }
  return button;
}
