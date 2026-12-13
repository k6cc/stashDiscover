/**
 * 回看窗口弹窗：数字框 + 「最远查询到」实时预览。
 *
 * 窗口是「重取级」设置（调大要回源站取更早的历史），所以行内只显示只读值，
 * 点开弹窗、确认后才写入。滚轮 / ↑↓ / 上下箭头都按 1 天调整。
 */
import { tc } from "../../core/i18n";
import { lookbackStart } from "../../domain/settings-prefs";
import { el } from "../dom";
import { openDialog, type DialogHandle } from "../dialogs/base";

export interface LookbackDialogOptions {
  days: number;
  today: string;
  onConfirm: (days: number) => void;
}

const MAX_DAYS = 3650;
const DEFAULT_DAYS = 30;

function parseDays(raw: string): number | null {
  const text = raw.trim();
  if (text === "") return DEFAULT_DAYS;
  const value = Number(text);
  if (!Number.isFinite(value)) return null;
  if (value <= 0) return 0;
  return Math.min(MAX_DAYS, Math.trunc(value));
}

function rangeText(days: number | null, today: string): string {
  if (days === null) return tc("请输入 0–3650 的数字", "Enter a number from 0 to 3650");
  const start = lookbackStart(days, today);
  return start === null
    ? tc("不限（全部历史）", "Unlimited (all history)")
    : tc("最远查询到 " + start, "Queries back to " + start);
}

export function openLookbackDialog(options: LookbackDialogOptions): DialogHandle {
  const body = el("div", "ssd-lookback");

  const title = el("h3", "ssd-modal-title");
  title.textContent = tc("回看窗口（天）", "Lookback window (days)");
  const sub = el("p", "ssd-set-hint");
  sub.textContent = tc(
    "只影响发现页。0 = 不限；演员 / 工作室「发现」tab 用设置里的 Recent Window。调大会让服务端回源站取更早的历史。",
    "Discover page only. 0 = unlimited; performer/studio Discover tabs use Recent Window in settings. Increasing it makes the server fetch older history.",
  );

  const line = el("div", "ssd-lookback-line");
  const input = document.createElement("input");
  input.type = "number";
  input.className = "ssd-lookback-input";
  input.min = "0";
  input.max = String(MAX_DAYS);
  input.step = "1";
  input.value = String(options.days);
  input.setAttribute("aria-label", tc("回看窗口天数", "Lookback window days"));

  const preview = el("div", "ssd-lookback-range");
  line.append(input, preview);
  body.append(title, sub, line);

  let parsed = parseDays(input.value);
  const paint = (): void => {
    parsed = parseDays(input.value);
    preview.textContent = rangeText(parsed, options.today);
    preview.classList.toggle("is-error", parsed === null);
    ok.disabled = parsed === null;
  };

  const setDays = (next: number): void => {
    input.value = String(Math.min(MAX_DAYS, Math.max(0, Math.trunc(next))));
    paint();
  };

  input.addEventListener("input", paint);
  input.addEventListener(
    "wheel",
    (event) => {
      event.preventDefault();
      const current = parseDays(input.value) ?? 0;
      setDays(current + (event.deltaY < 0 ? 1 : -1));
    },
    { passive: false },
  );
  input.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const current = parseDays(input.value) ?? 0;
    setDays(current + (event.key === "ArrowUp" ? 1 : -1));
  });

  const acts = el("div", "ssd-set-acts");
  const cancel = el("button", "ssd-set-btn");
  cancel.type = "button";
  cancel.textContent = tc("取消", "Cancel");
  const ok = el("button", "ssd-set-btn is-primary");
  ok.type = "button";
  ok.textContent = tc("确认", "Confirm");
  acts.append(cancel, ok);
  body.appendChild(acts);

  const dialog = openDialog({
    label: tc("回看窗口", "Lookback window"),
    body,
    className: "ssd-lookback-dialog",
  });

  cancel.addEventListener("click", () => dialog.close());
  ok.addEventListener("click", () => {
    const days = parseDays(input.value);
    if (days === null) return;
    dialog.close();
    options.onConfirm(days);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      ok.click();
    }
  });

  paint();
  window.setTimeout(() => {
    input.focus();
    input.select();
  }, 0);
  return dialog;
}
