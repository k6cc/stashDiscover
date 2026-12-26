/**
 * 设置页「补档」配置弹窗：四个模块
 * （自动化 / 筛选规则 / 推送 / 关联后保存）。数据走 backend/backfill 的 backfill_* ops。
 */
import {
  type BackfillControlResult,
  type BackfillDaemonInfo,
  type BackfillPushSettings,
  type BackfillPushValues,
  type BackfillRuleError,
  type BackfillRules,
  type BackfillRulesResult,
  createBackfillQbTag,
  fetchBackfillControl,
  fetchBackfillQbTags,
  fetchBackfillRules,
  fetchBackfillSettings,
  saveBackfillControl,
  saveBackfillRules,
  saveBackfillSettings,
} from "../../api/backfill";
import { describeError } from "../../core/errors";
import { tc } from "../../core/i18n";
import {
  type BackfillControl,
  formatSize,
  linkGalleryAllowed,
  normalizeLinkShotDir,
  normalizeLinkShotLimit,
} from "../../domain/backfill";
import { openDialog } from "../dialogs/base";
import { el } from "../dom";
import { ICONS } from "../icons";
import { showToast } from "../toast";

// ─── 规则表单（与原版 SceneBackfill 同口径的 DSL <-> 表单转换） ─────────────

const RES_CHOICES = ["4320p", "2160p", "1080p", "720p", "vr"];
const FORMAT_CHOICES = ["mp4", "mkv", "wmv", "avi", "ts", "m2ts", "mov", "m4v", "iso"];
const FILE_SCOPE = [
  { id: "video", re: "\\.(mp4|mkv|wmv|ts|m2ts|avi|mov|m4v)$" },
  { id: "videoSub", re: "\\.(mp4|mkv|wmv|ts|m2ts|avi|mov|m4v|srt|ass|ssa|sub|idx)$" },
  { id: "all", re: "" },
];
const EXCLUDE_SCOPE = [
  { id: "samples", re: "(^|/)samples?/" },
  { id: "none", re: "" },
];
const SHARE_CHOICES = [
  { v: 0, zh: "不过滤", en: "Off" },
  { v: 0.1, zh: "≥ 10%", en: "≥ 10%" },
  { v: 0.3, zh: "≥ 30%（默认）", en: "≥ 30% (default)" },
  { v: 0.6, zh: "≥ 60%", en: "≥ 60%" },
];
const PREFETCH_LEVELS = [
  { id: "light", zh: "轻 · 12 颗 / 90 秒", en: "Light · 12 / 90s" },
  { id: "normal", zh: "标准 · 24 颗 / 3 分钟", en: "Standard · 24 / 3min" },
  { id: "deep", zh: "深 · 40 颗 / 4 分钟（更慢）", en: "Deep · 40 / 4min (slower)" },
];
const UNKNOWN_POLICY: Record<string, string> = {
  ask: "需人工确认",
  allow: "放行",
  reject: "淘汰",
};
const UNKNOWN_POLICY_EN: Record<string, string> = {
  ask: "Ask me",
  allow: "Allow",
  reject: "Reject",
};
function unknownPolicyLabel(k: string): string {
  const key = k in UNKNOWN_POLICY ? k : "ask";
  return tc(UNKNOWN_POLICY[key] ?? "需人工确认", UNKNOWN_POLICY_EN[key] ?? "Ask me");
}

const PREF_SPLIT = /[,，、;；|\s/]+/;
const PREF_MAX = 20;
const PREF_LEN = 40;
const PREF_CJK1 = /^[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff]$/;

function mergeCjk(tokens: string[]): string[] {
  const out: string[] = [];
  let run = "";
  for (const t of tokens) {
    if (PREF_CJK1.test(t)) {
      run += t;
      continue;
    }
    if (run !== "") {
      out.push(run);
      run = "";
    }
    out.push(t);
  }
  if (run !== "") out.push(run);
  return out;
}

function prefTokens(v: string | readonly string[] | undefined | null): string[] {
  const raw = Array.isArray(v) ? [...v] : String(v ?? "").split(PREF_SPLIT);
  const merged = mergeCjk(raw.map((x) => String(x ?? "").trim()));
  const out: string[] = [];
  const seen: Record<string, boolean> = {};
  for (const item of merged) {
    const s = String(item ?? "")
      .trim()
      .slice(0, PREF_LEN);
    if (s === "") continue;
    const k = s.toLowerCase();
    if (seen[k] === true) continue;
    seen[k] = true;
    out.push(s);
    if (out.length >= PREF_MAX) break;
  }
  return out;
}

function prefText(r: Pick<BackfillRules, "suffixList" | "adFileList"> | null | undefined): {
  suffix: string;
  adFile: string;
} {
  const src = r ?? {};
  return {
    suffix: prefTokens(src.suffixList ?? []).join(", "),
    adFile: prefTokens(src.adFileList ?? []).join(", "),
  };
}

function prefKey(v: string | readonly string[] | undefined | null): string {
  return prefTokens(v)
    .map((x) => x.toLowerCase())
    .sort()
    .join(",");
}

function prefLabel(tokens: readonly string[], dash: boolean): string {
  const t = tokens.filter(Boolean);
  if (t.length === 0) return "";
  const head = t
    .slice(0, 3)
    .map((x) => (dash ? "-" : "") + x)
    .join(" / ");
  return t.length > 3 ? head + " …" : head;
}

function wordsOf(s: string): string[] {
  return mergeCjk(
    String(s || "")
      .split(/[\s,，、]+/)
      .filter((w) => w !== ""),
  );
}

function escRe(s: string): string {
  return String(s).replace(/[.*+?^${}()|[\]\\|/]/g, "\\$&");
}

function mbLine(mb: number): string {
  const n = Number(mb) || 0;
  if (n >= 1024) return "video_bytes >= " + Math.round(n / 102.4) / 10 + "G";
  return "video_bytes >= " + Math.round(n) + "M";
}

function mbFromRaw(raw: string): string {
  const m = /^([\d.]+)\s*([KMGTPkmgtp])?/.exec(String(raw).trim());
  if (!m) return "";
  const n = Number.parseFloat(m[1] ?? "");
  const u = (m[2] || "").toUpperCase();
  const f: Record<string, number> = {
    K: 1 / 1024,
    M: 1,
    G: 1024,
    T: 1024 * 1024,
    P: 1024 * 1024 * 1024,
  };
  const factor = f[u];
  if (factor === undefined) return String(Math.round(n / 1024 / 1024));
  return String(Math.round(n * factor));
}

interface RuleForm {
  minSeed: string;
  res: string[];
  minMB: string;
  maxFiles: string;
  must: string;
  ban: string;
  banPack: string;
  fmt: string[];
  extra: string;
}

function emptyForm(): RuleForm {
  return {
    minSeed: "",
    res: [],
    minMB: "",
    maxFiles: "",
    must: "",
    ban: "",
    banPack: "",
    fmt: [],
    extra: "",
  };
}

function parseForm(text: string | undefined): RuleForm {
  const f = emptyForm();
  const extra: string[] = [];
  String(text || "")
    .split("\n")
    .forEach((line) => {
      const s = line.trim();
      if (s === "") return;
      const m = /^([a-z_]+)\s*(!?in|!?has|>=|<=|==|>|<)\s*(.+)$/i.exec(s);
      const field = m ? (m[1] ?? "").toLowerCase() : "";
      const op = m ? (m[2] ?? "").toLowerCase() : "";
      const raw = m ? (m[3] ?? "").trim() : "";
      if (field === "seeders" && op === ">=") {
        f.minSeed = String(Number.parseFloat(raw) || "");
        return;
      }
      if (field === "filecount" && op === "<=") {
        f.maxFiles = String(Number.parseFloat(raw) || "");
        return;
      }
      if (field === "video_bytes" && op === ">=") {
        f.minMB = mbFromRaw(raw);
        return;
      }
      if (field === "resolution" && op === "in") {
        f.res = raw
          .replace(/^\[|\]$/g, "")
          .split(",")
          .map((x) =>
            x
              .trim()
              .replace(/^["']|["']$/g, "")
              .toLowerCase(),
          )
          .filter(Boolean);
        return;
      }
      if (field === "format" && op === "in") {
        f.fmt = raw
          .replace(/^\[|\]$/g, "")
          .split(",")
          .map((x) =>
            x
              .trim()
              .replace(/^["']|["']$/g, "")
              .toLowerCase(),
          )
          .filter(Boolean);
        return;
      }
      if (field === "title" && (op === "has" || op === "!has")) {
        const body = raw.replace(/^\/|\/[a-z]*$/gi, "");
        const words = body
          .split("|")
          .map((w) => w.replace(/\\(.)/g, "$1").trim())
          .filter(Boolean);
        if (op === "has") f.must = words.join(" ");
        else f.ban = words.join(" ");
        return;
      }
      if (field === "anytext" && op === "!has") {
        const body2 = raw.replace(/^\/|\/[a-z]*$/gi, "");
        f.banPack = body2
          .split("|")
          .map((w) => w.replace(/\\(.)/g, "$1").trim())
          .filter(Boolean)
          .join(" ");
        return;
      }
      extra.push(s);
    });
  f.extra = extra.join("\n");
  return f;
}

function buildText(f: RuleForm): string {
  const lines: string[] = [];
  if (Number(f.minSeed) > 0) lines.push("seeders >= " + Math.round(Number(f.minSeed)));
  if (f.res.length > 0) lines.push("resolution in [" + f.res.join(", ") + "]");
  if (f.fmt.length > 0) lines.push("format in [" + f.fmt.join(", ") + "]");
  if (Number(f.minMB) > 0) lines.push(mbLine(Number(f.minMB)));
  if (Number(f.maxFiles) > 0) lines.push("filecount <= " + Math.round(Number(f.maxFiles)));
  const must = wordsOf(f.must);
  if (must.length > 0) lines.push("title has /" + must.map(escRe).join("|") + "/i");
  const ban = wordsOf(f.ban);
  if (ban.length > 0) lines.push("title !has /" + ban.map(escRe).join("|") + "/i");
  const pack = wordsOf(f.banPack);
  if (pack.length > 0) lines.push("anytext !has /" + pack.map(escRe).join("|") + "/i");
  if (f.extra.trim() !== "") lines.push(f.extra.trim());
  return lines.join("\n");
}

function matchPreset(list: readonly { id: string; re: string }[], re: string | undefined): string {
  const value = re || "";
  for (const item of list) {
    if (item.re === value) return item.id;
  }
  return "";
}

interface RuleDraft {
  text: string;
  fileSelect: string;
  fileExclude: string;
  fileMinShare: number;
  unknown: string;
  preferSuffix: boolean;
  preferAdFile: boolean;
  suffixList: string[];
  adFileList: string[];
  prefetchLevel: string;
  fallbackVerify: boolean;
  fallbackCount: number;
}

function ruleDraftFrom(r: BackfillRules | undefined): RuleDraft {
  return {
    text: r?.text ?? "",
    fileSelect: r?.fileSelect ?? "",
    fileExclude: r?.fileExclude ?? "",
    fileMinShare: Number(r?.fileMinShare) || 0,
    unknown: r?.unknown ?? "ask",
    preferSuffix: r?.preferSuffix === true,
    preferAdFile: r?.preferAdFile === true,
    suffixList: prefTokens(r?.suffixList ?? []),
    adFileList: prefTokens(r?.adFileList ?? []),
    prefetchLevel: r?.prefetchLevel ?? "normal",
    fallbackVerify: r?.fallbackVerify === true,
    fallbackCount: Number(r?.fallbackCount) || 2,
  };
}

function sameForm(a: RuleForm, b: RuleForm): boolean {
  const num = (v: string): number => Number(v) || 0;
  const list = (v: string[]): string =>
    v
      .map((x) => String(x).toLowerCase())
      .sort()
      .join(",");
  const words = (v: string): string =>
    String(v || "")
      .trim()
      .replace(/\s+/g, " ");
  return (
    num(a.minSeed) === num(b.minSeed) &&
    num(a.maxFiles) === num(b.maxFiles) &&
    num(a.minMB) === num(b.minMB) &&
    list(a.res) === list(b.res) &&
    list(a.fmt) === list(b.fmt) &&
    words(a.must) === words(b.must) &&
    words(a.ban) === words(b.ban) &&
    words(a.banPack) === words(b.banPack) &&
    words(a.extra) === words(b.extra)
  );
}

// ─── 自动化面板 ───────────────────────────────────────────────────────────

type CtrlFlag = "autoSearch" | "autoPush" | "autoImport";
type CtrlNum = "maxTotalGB" | "maxPerDay" | "searchGap" | "searchPerHour";

interface AutoDraft {
  autoSearch: boolean;
  autoPush: boolean;
  autoImport: boolean;
  maxTotalGB: number | string;
  maxPerDay: number | string;
  searchGap: number | string;
  searchPerHour: number | string;
}

function autoDraftFrom(c: BackfillControl | undefined): AutoDraft {
  return {
    autoSearch: c?.autoSearch === true,
    autoPush: c?.autoPush === true,
    autoImport: c?.autoImport === true,
    maxTotalGB: c?.maxTotalGB ?? 0,
    maxPerDay: c?.maxPerDay ?? 0,
    searchGap: c?.searchGap ?? 0,
    searchPerHour: c?.searchPerHour ?? 0,
  };
}

interface LinkMediaDraft {
  linkCover: boolean;
  linkShots: boolean;
  linkGallery: boolean;
  linkGroup: boolean;
  linkShotDir: string;
  linkShotLimit: number | string;
}

function linkMediaDraftFrom(c: BackfillControl | undefined): LinkMediaDraft {
  const linkCover = c?.linkCover === true;
  const linkShots = c?.linkShots === true;
  return {
    linkCover,
    linkShots,
    linkGallery: c?.linkGallery === true && linkGalleryAllowed({ linkCover, linkShots }),
    linkGroup: c?.linkGroup === true,
    linkShotDir: normalizeLinkShotDir(c?.linkShotDir),
    linkShotLimit: normalizeLinkShotLimit(c?.linkShotLimit),
  };
}

const ACTION_TEXT: Record<string, [string, string, string, string]> = {
  starting: ["未运行", "not running", "", ""],
  capture: ["捕获到新场景", "captured", "捕获失败", "capture failed"],
  import: ["入库", "import", "入库失败", "import failed"],
  media: ["剧照与合集", "shots & group", "媒体任务失败", "media task failed"],
  screen: ["快照", "screen", "快照失败", "screen failed"],
  push: ["推送", "push", "推送失败", "push failed"],
  search: ["搜索", "search", "搜索失败", "search failed"],
  skip: ["跳过", "skip", "", ""],
  gate: ["推送受限", "push gated", "", ""],
  qb: ["", "", "下载器报错", "downloader error"],
  whisparr: ["", "", "Whisparr 报错", "Whisparr error"],
  "topup:ok": ["补到清单", "list fetched", "", ""],
  "topup:miss": ["补不到清单", "no list", "", ""],
  "topup:hold": ["无清单搁置", "held: no list", "", ""],
  topup: ["", "", "补取清单失败", "top-up failed"],
};

function actionText(code: string): string {
  const s = String(code || "");
  const i = s.indexOf(":");
  let head = i < 0 ? s : s.slice(0, i);
  const rest = i < 0 ? "" : s.slice(i + 1);
  const bad = head.slice(-1) === "!";
  if (bad) head = head.slice(0, -1);
  const def = ACTION_TEXT[head];
  if (!def) return s;
  const label = bad ? tc(def[2], def[3]) : tc(def[0], def[1]);
  if (!label) return s;
  if (head === "gate") return rest ? label + "（" + rest + "）" : label;
  if (head === "search" && rest === "cap") return tc("已达每小时上限", "hourly cap");
  const arg = rest.split(":")[0] ?? "";
  return /^\d+$/.test(arg) ? label + " #" + arg : label;
}

function agoText(ago: number): string {
  const n = Math.max(0, Math.round(Number(ago) || 0));
  if (n < 60) return tc(n + " 秒", n + "s");
  if (n < 3600) return tc(Math.round(n / 60) + " 分钟", Math.round(n / 60) + "m");
  return tc(Math.round(n / 3600) + " 小时", Math.round(n / 3600) + "h");
}

// ─── 通用 DOM 小件 ────────────────────────────────────────────────────────

function panelHead(
  icon: string,
  title: string,
  tag: HTMLElement | string | null = null,
): HTMLElement {
  const head = el("div", "ssd-sb-panel-head");
  const left = el("div", "ssd-sb-panel-title");
  const ico = el("span", "ssd-sb-panel-ico");
  ico.innerHTML = icon;
  const h = el("h3");
  h.textContent = title;
  left.append(ico, h);
  head.append(left);
  if (typeof tag === "string" && tag !== "") {
    const t = el("span", "ssd-sb-panel-tag");
    t.textContent = tag;
    head.append(t);
  } else if (tag instanceof HTMLElement) {
    head.append(tag);
  }
  return head;
}

function fieldBox(label: string, control: HTMLElement, hintText?: string): HTMLElement {
  const f = el("label", "ssd-sb-field");
  const lab = el("span", "ssd-sb-field-label");
  lab.textContent = label;
  f.append(lab, control);
  if (hintText !== undefined && hintText !== "") {
    const hint = el("span", "ssd-sb-field-hint");
    hint.textContent = hintText;
    f.append(hint);
  }
  return f;
}

function inputEl(
  type: string,
  value: string,
  placeholder = "",
  className = "ssd-sb-input",
): HTMLInputElement {
  const input = el("input", className);
  input.type = type;
  input.value = value;
  if (placeholder !== "") input.placeholder = placeholder;
  return input;
}

function textareaEl(value: string, rows = 4): HTMLTextAreaElement {
  const ta = el("textarea", "ssd-sb-textarea");
  ta.rows = rows;
  ta.spellcheck = false;
  ta.value = value;
  return ta;
}

function selectEl(
  choices: readonly { value: string; label: string }[],
  value: string,
): HTMLSelectElement {
  const select = el("select", "ssd-sb-input");
  for (const c of choices) {
    const opt = document.createElement("option");
    opt.value = c.value;
    opt.textContent = c.label;
    select.append(opt);
  }
  select.value = value;
  return select;
}

function btnEl(label: string, ghost = false, className = ""): HTMLButtonElement {
  const b = el(
    "button",
    "ssd-sb-btn ssd-sb-btn-md" +
      (ghost ? " ssd-sb-btn-ghost" : "") +
      (className ? " " + className : ""),
  );
  b.type = "button";
  b.textContent = label;
  return b;
}

function loadingPanel(): HTMLElement {
  return el("div", "ssd-sb-empty", tc("加载中…", "Loading…"));
}

// ─── 自动化 ───────────────────────────────────────────────────────────────

function automationState(settingsPromise: Promise<BackfillPushSettings | null>) {
  let data: BackfillControlResult | null = null;
  let draft: AutoDraft | null = null;
  let pipeline = "";
  let saving = false;

  const dirty = (): boolean => {
    if (draft === null || data === null) return false;
    const base = data.control ?? {};
    for (const k of ["autoSearch", "autoPush", "autoImport"] as const) {
      if (draft[k] !== (base[k] === true)) return true;
    }
    for (const k of ["maxTotalGB", "maxPerDay", "searchGap", "searchPerHour"] as const) {
      if ((Number(draft[k]) || 0) !== (Number(base[k]) || 0)) return true;
    }
    return false;
  };

  let root = el("section", "ssd-sb-panel ssd-sb-panel--auto");
  root.dataset.sbPanel = "automation";

  const renders = (): void => {
    root.replaceChildren();
    root.append(
      panelHead(
        ICONS.latest,
        tc("自动化", "Automation"),
        (() => {
          const d: BackfillDaemonInfo = data?.daemon ?? {};
          const alive = d.alive === true;
          const tag = el("span", "ssd-sb-panel-tag");
          tag.textContent = alive
            ? tc(
                "自动补档中 · " + agoText(Number(d.ago || 0)) + "前",
                "automation running · " + agoText(Number(d.ago || 0)) + " ago",
              )
            : d.stopping === true
              ? tc("正在停止", "stopping")
              : tc("自动补档未运行", "automation stopped");
          return tag;
        })(),
      ),
    );
    if (draft === null) {
      root.append(loadingPanel());
      return;
    }
    const d = draft;
    const isWsp = pipeline === "whisparr";
    const toggles = el("div", "ssd-sb-toggles");
    const switchRows: { key: CtrlFlag; label: string; hint: string }[] = [
      !isWsp
        ? {
            key: "autoSearch" as const,
            label: tc("捕获 → 搜索", "Capture → search"),
            hint: tc(
              "新空场景自动搜，搜不到逐级退避",
              "Searches new empty scenes; misses back off",
            ),
          }
        : null,
      {
        key: "autoPush",
        label: isWsp ? tc("捕获 → 加片", "Capture → add") : tc("筛选 → 推送", "Filter → push"),
        hint: isWsp
          ? tc("新空场景自动交给 Whisparr", "Hands new empty scenes to Whisparr")
          : tc("规则全过才推，无法判定按规则区处置", "Only what passes every rule"),
      },
      {
        key: "autoImport",
        label: tc("下载 → 入库", "Download → import"),
        hint: isWsp
          ? tc(
              "Whisparr 导入后自动扫描、合并，不搬文件",
              "Scans and merges after Whisparr imports; files stay put",
            )
          : tc("下载完自动扫描、关联，不搬文件", "Scans and links on finish; files stay put"),
      },
    ].filter((x): x is { key: CtrlFlag; label: string; hint: string } => x !== null);
    for (const sw of switchRows) {
      const rowLabel = el("label", "ssd-sb-toggle ssd-sb-toggle--row");
      rowLabel.dataset.sbKey = sw.key;
      const textWrap = el("span", "ssd-sb-toggle-text");
      const b = el("b");
      b.textContent = sw.label;
      const meta = el("span", "ssd-sb-meta");
      meta.textContent = sw.hint;
      textWrap.append(b, meta);
      const checkbox = el("input");
      checkbox.type = "checkbox";
      checkbox.checked = d[sw.key];
      checkbox.addEventListener("change", () => {
        d[sw.key] = checkbox.checked;
        sync();
      });
      rowLabel.append(textWrap, checkbox);
      toggles.append(rowLabel);
    }
    root.append(toggles);

    const numRowsAll: { key: CtrlNum; label: string; hint: string }[] = [
      {
        key: "maxTotalGB",
        label: tc("总量上限 GB", "Total limit GB"),
        hint: tc("未入库的下载总量，0 = 不限", "In-flight bytes, 0 = no limit"),
      },
      {
        key: "maxPerDay",
        label: tc("每日条数", "Per day"),
        hint: tc("24 小时内最多推几条，0 = 不限", "Pushes per 24 h, 0 = no limit"),
      },
      {
        key: "searchGap",
        label: tc("搜索间隔 秒", "Search gap s"),
        hint: tc(
          "查完一次要等这么久才查下一次，0 = 不限",
          "Min seconds after one query before the next, 0 = off",
        ),
      },
      {
        key: "searchPerHour",
        label: tc("每小时搜索", "Searches / hour"),
        hint: tc("每小时最多查几次，0 = 不限", "Indexer queries per hour, 0 = no cap"),
      },
    ];
    const numRows = numRowsAll.filter(
      (it) => !isWsp || (it.key !== "searchGap" && it.key !== "searchPerHour"),
    );
    const grid1 = el("div", "ssd-sb-grid2");
    const grid2 = el("div", "ssd-sb-grid2");
    numRows.forEach((it, idx) => {
      const input = inputEl("number", String(d[it.key] ?? ""));
      input.min = "0";
      input.step = "1";
      input.addEventListener("input", () => {
        d[it.key] = input.value;
        sync();
      });
      const f = fieldBox(it.label, input, it.hint);
      (isWsp || idx < 2 ? grid1 : grid2).append(f);
    });
    root.append(grid1);
    if (!isWsp) root.append(grid2);

    const info = el("span", "ssd-sb-meta ssd-sb-auto-status");
    const saveBtn = btnEl(tc("保存", "Save"));
    saveBtn.dataset.sbAction = "save-control";
    saveBtn.addEventListener("click", () => {
      if (saving) return;
      saving = true;
      const payload = {
        autoSearch: d.autoSearch,
        autoPush: d.autoPush,
        autoImport: d.autoImport,
        maxTotalGB: Number(d.maxTotalGB) || 0,
        maxPerDay: Number(d.maxPerDay) || 0,
        searchGap: Number(d.searchGap) || 0,
        searchPerHour: Number(d.searchPerHour) || 0,
      };
      sync();
      void saveBackfillControl(payload)
        .then((res) => {
          saving = false;
          applyResult(res as BackfillControlResult);
          const daemonError = res.daemonError || "";
          showToast({
            text: daemonError
              ? tc(
                  "自动化设置已保存，但自动任务启动失败：",
                  "Automation saved, but the background job failed to start: ",
                ) + daemonError
              : tc("自动化设置已保存", "Automation saved"),
            ...(daemonError ? { duration: 7000 } : {}),
          });
          renders();
        })
        .catch((error: unknown) => {
          saving = false;
          showToast({
            text: tc("保存失败：", "Save failed: ") + describeError(error),
            duration: 7000,
          });
          void reload(true);
        });
    });
    const btns = el("div", "ssd-sb-btn-row");
    btns.append(saveBtn);
    const foot = el("div", "ssd-sb-actions ssd-sb-actions--foot");
    foot.append(info, btns);
    root.append(foot);

    const sync = (): void => {
      const dd = draft;
      if (dd === null) return;
      const gi = data?.gate ?? { used: 0, limit: 0, open: true };
      const sh = data?.search ?? { hour: 0 };
      const hourN = sh.hour || 0;
      const perH = Number(dd.searchPerHour);
      const searchLine = isWsp
        ? ""
        : " · " +
          (perH > 0
            ? tc("本小时搜索 " + hourN + "/" + perH, hourN + "/" + perH + " this hour")
            : tc("本小时搜索 " + hourN, hourN + " this hour"));
      const used = Number(gi.used) || 0;
      const limit = Number(gi.limit) || 0;
      const gateLine =
        limit > 0
          ? tc(
              "占用 " +
                formatSize(used) +
                " / " +
                formatSize(limit) +
                (gi.open === false ? " · 已触顶" : ""),
              formatSize(used) +
                " / " +
                formatSize(limit) +
                (gi.open === false ? " · at limit" : ""),
            )
          : tc("占用 " + formatSize(used), formatSize(used) + " in flight");
      const lastAction = data?.daemon?.lastAction || "";
      info.textContent =
        gateLine +
        searchLine +
        (lastAction ? " · " + tc("最近：", "last: ") + actionText(lastAction) : "");
      saveBtn.disabled = saving || !dirty();
    };
    sync();
  };

  const applyResult = (res: BackfillControlResult): void => {
    data = res;
    if (draft === null) draft = autoDraftFrom(res.control);
    else {
      // 保存后以服务端返回为准；未保存的本地草稿在保存时已被提交
      draft = autoDraftFrom(res.control);
    }
  };

  const reload = async (syncDraft = false): Promise<void> => {
    try {
      const [res, settings] = await Promise.all([fetchBackfillControl(), settingsPromise]);
      pipeline = String(settings?.pipeline || "");
      if (syncDraft || draft === null || data === null) applyResult(res);
      else if (data.control !== undefined) data = { ...res, control: data.control };
      else data = res;
      renders();
    } catch (error) {
      root.replaceChildren(
        panelHead(ICONS.latest, tc("自动化", "Automation")),
        el("div", "ssd-sb-empty is-bad", tc("读取失败：", "Read failed: ") + describeError(error)),
      );
    }
  };

  return { root, reload };
}

// ─── 筛选规则 ─────────────────────────────────────────────────────────────

function rulesState() {
  let saved: RuleDraft | null = null;
  let draft: RuleDraft | null = null;
  let form: RuleForm | null = null;
  let defaults: BackfillRules | null = null;
  let errors: BackfillRuleError[] = [];
  let suffixText = "";
  let adText = "";
  let saving = false;

  let root = el("section", "ssd-sb-panel ssd-sb-panel--rules ssd-sb-panel--wide");
  root.dataset.sbPanel = "rules";

  const dirty = (): boolean => {
    if (draft === null || saved === null || form === null) return false;
    if (!sameForm(form, parseForm(saved.text))) return true;
    if (String(draft.fileSelect || "") !== String(saved.fileSelect || "")) return true;
    if (String(draft.fileExclude || "") !== String(saved.fileExclude || "")) return true;
    if (String(draft.unknown || "ask") !== String(saved.unknown || "ask")) return true;
    if (draft.preferSuffix !== saved.preferSuffix) return true;
    if (draft.preferAdFile !== saved.preferAdFile) return true;
    if (prefKey(suffixText) !== prefKey(saved.suffixList)) return true;
    if (prefKey(adText) !== prefKey(saved.adFileList)) return true;
    if (String(draft.prefetchLevel || "normal") !== String(saved.prefetchLevel || "normal"))
      return true;
    if (draft.fallbackVerify !== saved.fallbackVerify) return true;
    if (Number(draft.fallbackCount || 2) !== Number(saved.fallbackCount || 2)) return true;
    if (Math.abs(Number(draft.fileMinShare) - Number(saved.fileMinShare)) > 1e-6) return true;
    return false;
  };

  const renders = (): void => {
    root.replaceChildren();
    const meta = el("span", "ssd-sb-meta");
    meta.textContent = tc("全部满足才通过", "Every rule must pass");
    root.append(panelHead(ICONS.check, tc("筛选规则", "Rules"), meta));
    if (draft === null || form === null) {
      root.append(loadingPanel());
      return;
    }
    const f = form;
    const d = draft;
    const saveBtn = btnEl(tc("保存规则", "Save rules"));
    saveBtn.dataset.sbAction = "save-rules";
    const defaultsBtn = btnEl(tc("恢复默认", "Defaults"), true);
    defaultsBtn.dataset.sbAction = "default-rules";
    const sync = (): void => {
      saveBtn.disabled = saving || !dirty();
      defaultsBtn.disabled = saving || defaults === null;
    };

    const formWrap = el("div", "ssd-sb-form");

    // 第一行：做种 / 文件数 / 最小体积
    const row1 = el("div", "ssd-sb-form-row");
    const numInput = (key: "minSeed" | "maxFiles" | "minMB", step = "1"): HTMLInputElement => {
      const input = inputEl("number", f[key], tc("不限", "any"));
      input.min = "0";
      input.step = step;
      input.addEventListener("input", () => {
        f[key] = input.value;
        sync();
      });
      return input;
    };
    row1.append(
      fieldBox(
        tc("最低做种", "Min seeders"),
        numInput("minSeed"),
        tc("低于这个数的不要", "Releases below this are dropped"),
      ),
      fieldBox(
        tc("最多文件数", "Max files"),
        numInput("maxFiles"),
        tc("整包塞太多零碎文件的不要", "Keeps out packs of many small files"),
      ),
      fieldBox(
        tc("视频最少体积 MB", "Min video size MB"),
        numInput("minMB", "10"),
        tc(
          "整包视频总量，1000 = 1GB；磁力按整包体积算",
          "Total video bytes; 1000 = 1GB. Magnets use the release size",
        ),
      ),
    );
    formWrap.append(row1);

    // 分辨率 chips
    const resRow = el("div", "ssd-sb-form-row");
    const resField = el("div", "ssd-sb-field ssd-sb-field-wide");
    const resLabel = el("span", "ssd-sb-field-label");
    resLabel.textContent = tc("分辨率", "Resolution");
    const resChips = el("div", "ssd-sb-chips");
    const resHint = el("span", "ssd-sb-field-hint");
    const paintResHint = (): void => {
      resHint.textContent =
        f.res.length > 0
          ? tc("只留选中的", "Only these")
          : tc("不选 = 不限", "None selected = any");
    };
    const chipsRes = RES_CHOICES.slice();
    f.res.forEach((r) => {
      if (!chipsRes.includes(r)) chipsRes.push(r);
    });
    for (const r of chipsRes) {
      const chip = el("button", "ssd-sb-chip" + (f.res.includes(r) ? " is-on" : ""));
      chip.type = "button";
      chip.textContent = r === "vr" ? "VR" : r;
      chip.addEventListener("click", () => {
        const i = f.res.indexOf(r);
        if (i >= 0) f.res.splice(i, 1);
        else f.res.push(r);
        chip.classList.toggle("is-on", f.res.includes(r));
        paintResHint();
        sync();
      });
      resChips.append(chip);
    }
    paintResHint();
    resChips.append(resHint);
    resField.append(resLabel, resChips);
    resRow.append(resField);
    formWrap.append(resRow);

    // 格式 chips
    const fmtRow = el("div", "ssd-sb-form-row");
    const fmtField = el("div", "ssd-sb-field ssd-sb-field-wide");
    const fmtLabel = el("span", "ssd-sb-field-label");
    fmtLabel.textContent = tc("视频格式", "Video format");
    const fmtChips = el("div", "ssd-sb-chips");
    const fmtHint = el("span", "ssd-sb-field-hint");
    const paintFmtHint = (): void => {
      fmtHint.textContent =
        f.fmt.length > 0
          ? tc(
              "只留选中的；取消 ISO 即忽略 ISO 资源",
              "Only these; untick ISO to ignore ISO releases",
            )
          : tc("不选 = 不限", "None selected = any");
    };
    for (const x of FORMAT_CHOICES) {
      const chip = el("button", "ssd-sb-chip" + (f.fmt.includes(x) ? " is-on" : ""));
      chip.type = "button";
      chip.textContent = x.toUpperCase();
      chip.addEventListener("click", () => {
        const i = f.fmt.indexOf(x);
        if (i >= 0) f.fmt.splice(i, 1);
        else f.fmt.push(x);
        chip.classList.toggle("is-on", f.fmt.includes(x));
        paintFmtHint();
        sync();
      });
      fmtChips.append(chip);
    }
    paintFmtHint();
    fmtChips.append(fmtHint);
    fmtField.append(fmtLabel, fmtChips);
    fmtRow.append(fmtField);
    formWrap.append(fmtRow);

    // 标题包含 / 排除
    const titleRow = el("div", "ssd-sb-form-row");
    const mustInput = inputEl("text", f.must, tc("空格分隔，可不填", "Space separated"));
    mustInput.spellcheck = false;
    mustInput.addEventListener("input", () => {
      f.must = mustInput.value;
      sync();
    });
    const banInput = inputEl("text", f.ban, tc("空格分隔，可不填", "Space separated"));
    banInput.spellcheck = false;
    banInput.addEventListener("input", () => {
      f.ban = banInput.value;
      sync();
    });
    titleRow.append(
      fieldBox(tc("标题必须包含", "Title must contain"), mustInput),
      fieldBox(tc("标题排除", "Title must not contain"), banInput),
    );
    formWrap.append(titleRow);

    // 整包拉黑
    const packRow = el("div", "ssd-sb-form-row");
    const packField = el("div", "ssd-sb-field ssd-sb-field-wide");
    const packLabel = el("span", "ssd-sb-field-label");
    packLabel.textContent = tc("整包拉黑关键词", "Reject the whole release");
    const packInput = inputEl(
      "text",
      f.banPack,
      tc("例如：乐鱼 第一会所", "e.g. a watermark or a spam site"),
    );
    packInput.spellcheck = false;
    packInput.addEventListener("input", () => {
      f.banPack = packInput.value;
      sync();
    });
    const packHint = el("span", "ssd-sb-field-hint");
    packHint.textContent = tc(
      "标题或任一文件名命中就不要；空格分隔",
      "Hit in the title or any file name drops it; space separated",
    );
    packField.append(packLabel, packInput, packHint);
    packRow.append(packField);
    formWrap.append(packRow);

    // 下载范围 / 样片 / 小文件门槛 / 无法判定
    const selectRow = el("div", "ssd-sb-form-row");
    const selId = matchPreset(FILE_SCOPE, d.fileSelect);
    const fileChoices = FILE_SCOPE.map((o) => ({
      value: o.id,
      label:
        o.id === "video"
          ? tc("只要视频", "Videos only")
          : o.id === "videoSub"
            ? tc("视频 + 字幕", "Videos + subtitles")
            : tc("全部文件", "Everything"),
    }));
    if (selId === "") fileChoices.push({ value: "custom", label: tc("自定义", "Custom") });
    const fileSelect = selectEl(fileChoices, selId || "custom");
    fileSelect.addEventListener("change", () => {
      const hit = FILE_SCOPE.find((o) => o.id === fileSelect.value);
      if (hit) d.fileSelect = hit.re;
      sync();
    });

    const excId = matchPreset(EXCLUDE_SCOPE, d.fileExclude);
    const excChoices = EXCLUDE_SCOPE.map((o) => ({
      value: o.id,
      label: o.id === "samples" ? tc("跳过", "Skip") : tc("一起下", "Download"),
    }));
    if (excId === "") excChoices.push({ value: "custom", label: tc("自定义", "Custom") });
    const excSelect = selectEl(excChoices, excId || "custom");
    excSelect.addEventListener("change", () => {
      const hit = EXCLUDE_SCOPE.find((o) => o.id === excSelect.value);
      if (hit) d.fileExclude = hit.re;
      sync();
    });

    let shareId = "";
    SHARE_CHOICES.forEach((s) => {
      if (Math.abs(Number(d.fileMinShare) - s.v) < 0.001) shareId = String(s.v);
    });
    const shareChoices = SHARE_CHOICES.map((s) => ({ value: String(s.v), label: tc(s.zh, s.en) }));
    if (shareId === "") shareChoices.push({ value: "custom", label: tc("自定义", "Custom") });
    const shareSelect = selectEl(shareChoices, shareId || "custom");
    shareSelect.addEventListener("change", () => {
      if (shareSelect.value !== "custom") {
        d.fileMinShare = Number(shareSelect.value);
        sync();
      }
    });

    const unknownSelect = selectEl(
      ["ask", "allow", "reject"].map((k) => ({ value: k, label: unknownPolicyLabel(k) })),
      d.unknown || "ask",
    );
    unknownSelect.addEventListener("change", () => {
      d.unknown = unknownSelect.value;
      sync();
    });

    selectRow.append(
      fieldBox(tc("下载哪些文件", "Which files"), fileSelect),
      fieldBox(
        tc("样片目录", "Sample clips"),
        excSelect,
        tc("种子里的 Sample 短片", "The Sample clip some releases carry"),
      ),
      fieldBox(
        tc("小文件门槛", "Small files"),
        shareSelect,
        tc(
          "低于正片这个体积比例的附带文件不下",
          "Attached files below this share of the main video",
        ),
      ),
      fieldBox(
        tc("规则无法判定时", "When undecidable"),
        unknownSelect,
        tc(
          "只对非文件类的未知字段生效；磁力缺清单时先补取",
          "Only for non-file unknowns; magnets are checked after push",
        ),
      ),
    );
    formWrap.append(selectRow);

    // 高级规则折叠
    const details = el("details", "ssd-sb-adv");
    const summary = el("summary");
    summary.textContent = tc("其他规则（高级）", "Other rules (advanced)");
    details.append(summary);

    const sufLabelNow = (): string => prefLabel(prefTokens(suffixText), true);
    const adLabelNow = (): string => prefLabel(prefTokens(adText), false);
    const rankSuffixText = (): string => {
      const label = sufLabelNow();
      return label
        ? tc(
            "带 " + label + " 后缀（需勾选，靠前加分多）",
            "Tagged " + label + " (if ticked, earlier scores higher)",
          )
        : tc("补档后缀（需勾选）", "Re-upload suffix (if ticked)");
    };
    const rankAdText = (): string => {
      const label = adLabelNow();
      return label
        ? tc("包内有 " + label + " 文件（需勾选）", "Ships a " + label + " note (if ticked)")
        : tc("含站址文件（需勾选）", "Ships an address note (if ticked)");
    };

    const rank = el("div", "ssd-sb-rank");
    const rankHead = el("div", "ssd-sb-rank-head");
    rankHead.textContent = tc("怎么选出「最佳」", "How the best release is picked");
    rank.append(rankHead);
    const rankRows: [() => string, string][] = [
      [() => tc("番号出现在标题里", "Code in the release name"), "+0.6"],
      [() => tc("发布日期出现在标题里", "Release date in the name"), "+0.2"],
      [() => tc("搜索词其余部分的重合度", "Rest of the query, by overlap"), "≤ +0.2"],
      [rankSuffixText, "≤ +0.25"],
      [rankAdText, "+0.30"],
    ];
    const rankSpans: HTMLElement[] = [];
    const paintRank = (): void => {
      rankRows.forEach(([text], i) => {
        const span = rankSpans[i];
        if (span) span.textContent = text();
      });
    };
    for (const [text, score] of rankRows) {
      const row = el("div", "ssd-sb-rank-row");
      const span = el("span");
      span.textContent = text();
      rankSpans.push(span);
      const code = el("code");
      code.textContent = score;
      row.append(span, code);
      rank.append(row);
    }
    const rankHint = el("span", "ssd-sb-field-hint");
    rankHint.textContent = tc(
      "只在推送前算一次、只在已通过的候选里比，同分取做种多的；分数不参与淘汰，也不参与推后复核",
      "Scored once, before push, only among candidates that already passed; ties go to more seeders. The score never rejects anything and is not recalculated after push",
    );
    rank.append(rankHint);
    details.append(rank);

    const prefMany = (obj: Partial<RuleDraft>): void => {
      Object.assign(d, obj);
      sync();
    };

    const mkPrefBlock = (
      onKey: "preferSuffix" | "preferAdFile",
      listKey: "suffixList" | "adFileList",
      getLabel: () => string,
      hintText: string,
      placeholder: string,
      getText: () => string,
      setText: (v: string) => void,
    ): { wrap: HTMLElement; input: HTMLInputElement; checkbox: HTMLInputElement } => {
      const block = el("div", "ssd-sb-pref");
      const checkLabel = el("label", "ssd-sb-check-inline");
      const checkbox = el("input");
      checkbox.type = "checkbox";
      checkbox.checked = d[onKey];
      const span = el("span");
      const paintLabel = (): void => {
        span.textContent = getLabel();
      };
      paintLabel();
      checkLabel.append(checkbox, span);
      const input = inputEl("text", getText(), placeholder);
      input.spellcheck = false;
      input.classList.add("ssd-sb-pref-input");
      input.disabled = !d[onKey];
      const hint = el("span", "ssd-sb-field-hint");
      hint.textContent = hintText;
      checkbox.addEventListener("change", () => {
        if (!checkbox.checked) {
          prefMany({ [onKey]: false } as Partial<RuleDraft>);
          input.disabled = true;
          paintLabel();
          paintRank();
          return;
        }
        let list = prefTokens(getText());
        if (list.length === 0) {
          list = prefTokens(defaults ? defaults[listKey] : []);
          const text = list.join(", ");
          setText(text);
          input.value = text;
          prefMany({ [onKey]: true, [listKey]: list } as Partial<RuleDraft>);
        } else {
          prefMany({ [onKey]: true, [listKey]: list } as Partial<RuleDraft>);
        }
        input.disabled = false;
        paintLabel();
        paintRank();
      });
      input.addEventListener("input", () => {
        setText(input.value);
        paintLabel();
        paintRank();
        prefMany({ [listKey]: prefTokens(input.value) } as Partial<RuleDraft>);
      });
      input.addEventListener("blur", () => {
        if (prefTokens(getText()).length === 0) {
          checkbox.checked = false;
          input.disabled = true;
          prefMany({ [onKey]: false } as Partial<RuleDraft>);
          paintLabel();
          paintRank();
        }
      });
      block.append(checkLabel, input, hint);
      return { wrap: block, input, checkbox };
    };

    const prefs = el("div", "ssd-sb-prefs");
    const sufBlock = mkPrefBlock(
      "preferSuffix",
      "suffixList",
      () => {
        const label = sufLabelNow();
        return label
          ? tc("带 " + label + " 后缀的优先", "Prefer " + label + " re-uploads")
          : tc("带补档后缀的优先", "Prefer re-upload suffixes");
      },
      tc(
        "靠前的加分多；只认番号后的 - / _ / 空格",
        "Earlier scores higher; only after the code, behind - / _ / space",
      ),
      tc("例如 UC, LTX, U, C", "e.g. UC, LTX, U, C"),
      () => suffixText,
      (v) => {
        suffixText = v;
      },
    );
    const adBlock = mkPrefBlock(
      "preferAdFile",
      "adFileList",
      () => {
        const label = adLabelNow();
        return label
          ? tc("含 " + label + " 文件的优先", "Prefer releases with a " + label + " note")
          : tc("含站址文件的优先", "Prefer releases with an address note");
      },
      tc(
        "按文件名包含匹配；只在推送前加分，磁力的清单要到预取/补取后才有，排序不等它（复核不改排序）",
        "Substring match on file names; pre-push only -- a magnet's file list arrives later, and the post-push check never re-ranks",
      ),
      tc("例如 最新位址獲取, 社區最新情報", "e.g. 最新位址獲取, 社區最新情報"),
      () => adText,
      (v) => {
        adText = v;
      },
    );
    prefs.append(sufBlock.wrap, adBlock.wrap);
    details.append(prefs);

    const prefetchId = PREFETCH_LEVELS.some((o) => o.id === d.prefetchLevel)
      ? d.prefetchLevel
      : "normal";
    const prefetchSelect = selectEl(
      PREFETCH_LEVELS.map((o) => ({ value: o.id, label: tc(o.zh, o.en) })),
      prefetchId,
    );
    prefetchSelect.addEventListener("change", () => {
      d.prefetchLevel = prefetchSelect.value;
      sync();
    });
    const prefetchBlock = el("div", "ssd-sb-pref");
    const pfLabel = el("label", "ssd-sb-field-label");
    pfLabel.textContent = tc("取清单强度", "File-list effort");
    const pfHint = el("span", "ssd-sb-field-hint");
    pfHint.textContent = tc(
      "搜索后后台补清单的数量与时长；改动从下一次搜索起生效",
      "How many file lists are fetched in the background; applies from the next search",
    );
    prefetchBlock.append(pfLabel, prefetchSelect, pfHint);

    const fbBlock = el("div", "ssd-sb-pref");
    const fbHead = el("div", "ssd-sb-fb-head");
    const fbCheckLabel = el("label", "ssd-sb-check-inline");
    const fbCheck = el("input");
    fbCheck.type = "checkbox";
    fbCheck.checked = d.fallbackVerify;
    const fbSpan = el("span");
    fbSpan.textContent = tc("磁力补取", "Top-up lists");
    fbCheckLabel.append(fbCheck, fbSpan);
    const fbCountWrap = el("span", "ssd-sb-fb-count" + (d.fallbackVerify ? "" : " is-off"));
    const fbCountText = document.createElement("span");
    fbCountText.textContent = tc("每轮", "per round");
    const fbNum = inputEl("number", String(d.fallbackCount ?? 2));
    fbNum.min = "1";
    fbNum.max = "5";
    fbNum.classList.add("ssd-sb-fb-num");
    fbNum.disabled = !d.fallbackVerify;
    const fbUnit = document.createElement("span");
    fbUnit.textContent = tc("颗", "lists");
    fbCountWrap.append(fbCountText, fbNum, fbUnit);
    fbHead.append(fbCheckLabel, fbCountWrap);
    const fbHint = el("span", "ssd-sb-field-hint");
    fbHint.textContent = tc(
      "推前再取一轮；两轮都没有就留手动",
      "One more round before pushing; left to you after two empty rounds",
    );
    fbBlock.append(fbHead, fbHint);
    fbCheck.addEventListener("change", () => {
      d.fallbackVerify = fbCheck.checked;
      fbNum.disabled = !fbCheck.checked;
      fbCountWrap.classList.toggle("is-off", !fbCheck.checked);
      sync();
    });
    fbNum.addEventListener("input", () => {
      d.fallbackCount = Number(fbNum.value) || 2;
      sync();
    });

    const prefsEven = el("div", "ssd-sb-prefs ssd-sb-prefs--even");
    prefsEven.append(prefetchBlock, fbBlock);
    details.append(prefsEven);

    const extra = el("div", "ssd-sb-extra");
    const extraLabel = el("span", "ssd-sb-field-label");
    extraLabel.textContent = tc("规则原文（逐行）", "Rule text, one per line");
    const extraTa = textareaEl(f.extra, 4);
    extraTa.placeholder = "largest_video_share >= 0.2";
    extraTa.addEventListener("input", () => {
      f.extra = extraTa.value;
      sync();
    });
    const extraHint = el("span", "ssd-sb-field-hint");
    extraHint.textContent = tc(
      "一行一条条件，原样生效。上面选的分辨率 / 格式 / 标题会拼成这些行；两条排序偏好只存进规则，不写这里",
      "One condition per line, applied verbatim. The resolution / format / title picked above become these lines; the two ranking preferences are stored separately",
    );
    extra.append(extraLabel, extraTa, extraHint);
    details.append(extra);

    formWrap.append(details);
    root.append(formWrap);

    if (errors.length > 0) {
      const errs = el("div", "ssd-sb-errors");
      errors.forEach((e) => {
        const row = el("div", "ssd-sb-err");
        row.textContent =
          tc("第 " + e.line + " 行", "Line " + e.line) + " · " + e.text + " — " + e.error;
        errs.append(row);
      });
      root.append(errs);
    }

    const actions = el("div", "ssd-sb-actions");
    actions.append(saveBtn, defaultsBtn);
    root.append(actions);

    saveBtn.addEventListener("click", () => {
      if (saving || draft === null || form === null) return;
      saving = true;
      sync();
      const payload: BackfillRules = {
        text: buildText(form),
        fileSelect: draft.fileSelect || "",
        fileExclude: draft.fileExclude || "",
        fileMinShare: Number(draft.fileMinShare) || 0,
        unknown: draft.unknown || "ask",
        preferSuffix: draft.preferSuffix,
        preferAdFile: draft.preferAdFile,
        suffixList: prefTokens(suffixText),
        adFileList: prefTokens(adText),
        prefetchLevel: draft.prefetchLevel || "normal",
        fallbackVerify: draft.fallbackVerify,
        fallbackCount: Number(draft.fallbackCount) || 2,
      };
      void saveBackfillRules(payload)
        .then((res) => {
          saving = false;
          applyRulesResult(res);
          const bad = res.errors?.length ?? 0;
          showToast({
            text:
              bad > 0
                ? tc("已保存，" + bad + " 行有误", "Saved, " + bad + " bad lines")
                : tc("规则已保存", "Rules saved"),
            duration: bad > 0 ? 7000 : 4200,
          });
          renders();
        })
        .catch((error: unknown) => {
          saving = false;
          showToast({
            text: tc("保存失败：", "Save failed: ") + describeError(error),
            duration: 7000,
          });
          sync();
        });
    });
    defaultsBtn.addEventListener("click", () => {
      if (defaults === null) return;
      const next = ruleDraftFrom(defaults);
      draft = next;
      saved = saved ?? ruleDraftFrom(defaults);
      form = parseForm(next.text);
      const txt = prefText(next);
      suffixText = txt.suffix;
      adText = txt.adFile;
      renders();
    });
    sync();
  };

  const applyRulesResult = (res: BackfillRulesResult): void => {
    const rules = res.rules ?? {};
    saved = ruleDraftFrom(rules);
    draft = ruleDraftFrom(rules);
    form = parseForm(rules.text ?? "");
    defaults = res.defaults ?? defaults;
    errors = res.errors ?? [];
    const txt = prefText(rules);
    suffixText = txt.suffix;
    adText = txt.adFile;
  };

  const reload = async (): Promise<void> => {
    try {
      const res = await fetchBackfillRules();
      applyRulesResult(res);
      renders();
    } catch (error) {
      root.replaceChildren(
        panelHead(ICONS.check, tc("筛选规则", "Rules")),
        el("div", "ssd-sb-empty is-bad", tc("读取失败：", "Read failed: ") + describeError(error)),
      );
    }
  };

  return { root, reload };
}

// ─── 推送 ─────────────────────────────────────────────────────────────────

interface PushDraft {
  whisparrProfile: string;
  pushCategory: string;
  pushTagsOn: boolean;
  pushTags: string[];
}

function pushState(settingsPromise: Promise<BackfillPushSettings | null>) {
  let cfg: BackfillPushSettings | null = null;
  let draft: PushDraft | null = null;
  let saving = false;
  let tagPool: string[] | null = null;
  let tagPoolErr = "";
  let tagQ = "";
  let tagOpen = false;
  let tagAct: number | null = null;
  let tagPop: HTMLElement | null = null;
  let placeTags: () => void = () => {};
  let cleanupDom: (() => void) | null = null;

  let root = el("section", "ssd-sb-panel ssd-sb-panel--push ssd-sb-panel--wide");
  root.dataset.sbPanel = "push";

  const pushDraftFrom = (st: BackfillPushSettings | null): PushDraft | null => {
    if (!st || st.error) return null;
    return {
      whisparrProfile: String(st.whisparrProfile || ""),
      pushCategory: String(st.pushCategory || ""),
      pushTagsOn: st.pushTagsOn === true,
      pushTags: String(st.pushTags || "")
        .split(",")
        .map((x) => x.trim())
        .filter((x) => x !== ""),
    };
  };

  const isDirty = (): boolean => {
    const base = pushDraftFrom(cfg);
    if (!draft || !base) return false;
    return (
      draft.whisparrProfile !== base.whisparrProfile ||
      draft.pushCategory !== base.pushCategory ||
      draft.pushTagsOn !== base.pushTagsOn ||
      draft.pushTags.join("\u0000") !== base.pushTags.join("\u0000")
    );
  };

  const closePop = (): void => {
    tagOpen = false;
    tagAct = null;
    if (tagPop) {
      tagPop.remove();
      tagPop = null;
    }
  };

  const place = (input: HTMLInputElement): void => {
    if (!tagOpen || tagPop === null) return;
    const r = input.getBoundingClientRect();
    const vw = Math.round(window.innerWidth);
    const vh = Math.round(window.innerHeight);
    if (r.bottom < 4 || r.top > vh - 4) {
      closePop();
      return;
    }
    const gutter = 8;
    const width = Math.max(240, Math.min(560, r.width, vw - gutter * 2));
    const left = Math.min(Math.max(gutter, r.left), vw - gutter - width);
    const below = vh - gutter - (r.bottom + 6);
    const above = r.top - 6 - gutter;
    const flip = below < 200 && above > below;
    tagPop.style.left = left + "px";
    tagPop.style.width = width + "px";
    tagPop.style.top = flip ? "auto" : Math.round(r.bottom + 6) + "px";
    tagPop.style.bottom = flip ? Math.round(vh - r.top + 6) + "px" : "auto";
    tagPop.style.maxHeight = Math.round(Math.max(120, Math.min(300, flip ? above : below))) + "px";
  };

  let rebuildPop: () => void = () => {};

  const renders = (): void => {
    if (cleanupDom) {
      cleanupDom();
      cleanupDom = null;
    }
    closePop();
    root.replaceChildren();
    root.append(panelHead(ICONS.backfill, tc("推送", "Pushes")));
    if (cfg === null) {
      root.append(loadingPanel());
      return;
    }
    if (cfg.error) {
      const f = el("div", "ssd-sb-field");
      const lab = el("span", "ssd-sb-field-label");
      lab.textContent = tc("读不到设置", "Could not read the settings");
      const hintEl = el("span", "ssd-sb-field-hint");
      hintEl.textContent = cfg.error;
      f.append(lab, hintEl);
      root.append(f);
      return;
    }
    if (draft === null) draft = pushDraftFrom(cfg);
    const d = draft;
    if (d === null) return;
    const pipeline = String(cfg.pipeline || "");
    const downloader = String(cfg.downloader || "");
    const motrix = pipeline !== "whisparr" && downloader === "motrix";

    const saveBtn = btnEl(tc("保存", "Save"));
    saveBtn.dataset.sbAction = "save-push";
    const status = el("span", "ssd-sb-meta");
    const sync = (): void => {
      const dirtyNow = isDirty();
      saveBtn.disabled = saving || !dirtyNow;
      status.textContent = saving
        ? tc("保存中…", "Saving…")
        : dirtyNow
          ? tc("有改动未保存", "Unsaved changes")
          : tc("随插件设置保存", "Saved with the plugin settings");
    };

    const grid = el("div", "ssd-sb-push-grid");
    if (pipeline === "whisparr") {
      const profiles = cfg.profiles ?? [];
      const cur = String(d.whisparrProfile || "");
      const known = profiles.some((p) => String(p.id) === cur);
      const choices: { value: string; label: string }[] = [
        { value: "", label: tc("自动（Any）", "Automatic (Any)") },
        ...profiles.map((p) => ({ value: String(p.id), label: p.name || "#" + String(p.id) })),
      ];
      if (cur !== "" && !known) {
        choices.push({ value: cur, label: tc("已保存的档案 #" + cur, "Saved profile #" + cur) });
      }
      const select = selectEl(choices, cur);
      select.addEventListener("change", () => {
        d.whisparrProfile = select.value;
        sync();
      });
      const hintText = cfg.profilesError
        ? tc(
            "档案列表读不到：" + cfg.profilesError,
            "Could not read Whisparr profiles: " + cfg.profilesError,
          )
        : tc(
            "仅对 stashdb.org 源的场景生效，清晰度由 Whisparr 的档案决定。列表里没有想要的，先去 Whisparr 建。",
            "Only for stashdb.org scenes; quality comes from the Whisparr profile. Create a missing one in Whisparr first.",
          );
      grid.append(fieldBox(tc("推送质量档案", "Quality profile for pushes"), select, hintText));
    } else if (motrix) {
      const unsupported = el("div", "ssd-sb-unsupported");
      unsupported.textContent = tc("下载器不支持", "Not supported by this downloader");
      grid.append(
        fieldBox(
          tc("下载器分类", "Downloader category"),
          unsupported,
          tc(
            "Motrix（aria2）只有「写入路径」，任务不分组。换回 qBittorrent 后分类和标签照旧可用。",
            "Motrix (aria2) only has Write Path and does not group torrents. Categories and tags come back with qBittorrent.",
          ),
        ),
      );
    } else {
      const catInput = inputEl("text", d.pushCategory || "", "SceneBackfill");
      catInput.addEventListener("input", () => {
        d.pushCategory = catInput.value;
        sync();
      });
      grid.append(
        fieldBox(
          tc("下载器分类", "Downloader category"),
          catInput,
          tc(
            "留空 = SceneBackfill，不存在会自动建。分类里若绑了保存路径，以分类的为准。",
            "Empty = SceneBackfill, created if missing. A category save path wins if set.",
          ),
        ),
      );

      // 推送标签：开关 + 搜索框 + 悬浮多选
      const tagsField = el("div", "ssd-sb-field ssd-sb-push-tags");
      const headLabel = el("label", "ssd-sb-tagpick-head");
      headLabel.title = tc("勾上后每次推送都带上选中的标签", "Tags ride along on every push");
      const box = inputEl("checkbox", "", "", "ssd-sb-box");
      box.checked = d.pushTagsOn;
      box.disabled = saving;
      box.setAttribute("aria-label", tc("推送时带上选中的标签", "Apply picked tags on push"));
      const headText = el("span", "ssd-sb-field-label");
      headText.textContent = tc("推送标签", "Tags on pushes");
      headLabel.append(box, headText);

      const bar = el("div", "ssd-sb-tagpick-bar");
      const qwrap = el("div", "ssd-sb-tagpick-qwrap" + (d.pushTagsOn ? "" : " is-off"));
      const qInput = inputEl(
        "text",
        tagQ,
        d.pushTagsOn
          ? tc("点这里选标签，或输入名称新建", "Click to pick a tag, or type a new name")
          : tc("勾上左边的勾选框才能选标签", "Tick the box to pick tags"),
      );
      qInput.disabled = saving || !d.pushTagsOn;
      const clearBtn = el("button", "ssd-sb-tagpick-clear", "×");
      clearBtn.type = "button";
      clearBtn.tabIndex = -1;
      clearBtn.title = tc("清空", "Clear");
      clearBtn.setAttribute("aria-label", tc("清空", "Clear"));
      clearBtn.style.display = tagQ !== "" && d.pushTagsOn ? "" : "none";
      qwrap.append(qInput, clearBtn);
      bar.append(qwrap);

      const picked = el(
        "div",
        "ssd-sb-chips ssd-sb-tagpick-picked" + (d.pushTagsOn ? "" : " is-off"),
      );
      const hintEl = el("span", "ssd-sb-field-hint");

      const isSel = (name: string): boolean => d.pushTags.includes(name);
      const setTags = (list: string[]): void => {
        d.pushTags = list;
        paintPicked();
        rebuildPop();
        sync();
      };
      const toggleTag = (name: string): void => {
        const next = d.pushTags.slice();
        const i = next.indexOf(name);
        if (i >= 0) next.splice(i, 1);
        else next.push(name);
        setTags(next);
      };
      const paintPicked = (): void => {
        picked.replaceChildren();
        for (const t of d.pushTags) {
          const chip = el("button", "ssd-sb-chip is-on");
          chip.type = "button";
          chip.textContent = t + " ×";
          chip.title = tc("点击取消", "Click to remove");
          chip.addEventListener("click", () => toggleTag(t));
          picked.append(chip);
        }
      };
      const paintHint = (): void => {
        if (tagPoolErr !== "") {
          hintEl.textContent = tc(
            "读不到 qBittorrent 的标签列表：" + tagPoolErr + "（不影响已经保存的选择）",
            "Could not read tags from qBittorrent: " + tagPoolErr,
          );
        } else if (d.pushTagsOn) {
          hintEl.textContent =
            d.pushTags.length > 0
              ? tc(
                  "选中的标签每次推送都会带上；没有的名字回车新建，区分大小写。",
                  "Picked tags ride along on every push; a missing name is created on Enter. Case sensitive.",
                )
              : tc(
                  "勾着但还没选标签，推送时不会额外打标签。",
                  "Tick is on but nothing is picked — pushes get no extra tags.",
                );
        } else {
          hintEl.textContent = tc(
            "选好的标签会留着，勾上后才随推送打上。",
            "Picks are kept; they apply once the box is ticked.",
          );
        }
      };

      interface TagRow {
        key: string;
        label: string;
        on?: boolean;
        isNew?: boolean;
        empty?: boolean;
        run?: () => void;
      }
      const rowsNow = (): TagRow[] => {
        const rows: TagRow[] = [];
        const pool = tagPool ?? [];
        const q = tagQ.trim();
        const lower = q.toLowerCase();
        const shown = q !== "" ? pool.filter((t) => t.toLowerCase().includes(lower)) : pool;
        const exact = pool.includes(q);
        if (q !== "" && !exact) {
          rows.push({
            key: "__new",
            isNew: true,
            label: tc("＋ 新建 “" + q + "”", "+ Create “" + q + "”"),
            run: () => createTag(),
          });
        }
        for (const t of shown) {
          rows.push({ key: t, on: isSel(t), label: t, run: () => toggleTag(t) });
        }
        if (rows.length === 0) {
          rows.push({
            key: "__empty",
            empty: true,
            label:
              tagPool === null
                ? tc("读取 qBittorrent 标签…", "Loading qBittorrent tags…")
                : tc(
                    "这里还没有标签，输入名称回车即可新建。",
                    "No tags yet — type a name and press Enter.",
                  ),
          });
        }
        return rows;
      };

      const createTag = (): void => {
        const name = tagQ.trim();
        if (name === "") return;
        tagQ = "";
        qInput.value = "";
        clearBtn.style.display = "none";
        void createBackfillQbTag(name)
          .then((r) => {
            if (r.tags) tagPool = r.tags;
            tagPoolErr = "";
            if (!isSel(name)) setTags(d.pushTags.concat([name]));
            else rebuildPop();
            paintHint();
          })
          .catch((error: unknown) => {
            showToast({ text: describeError(error), duration: 7000 });
          });
      };

      rebuildPop = (): void => {
        if (tagPop) {
          tagPop.remove();
          tagPop = null;
        }
        if (!d.pushTagsOn || !tagOpen) return;
        const rows = rowsNow();
        const pop = el("div", "ssd-sb-tagpop");
        if (!rows.some((r) => !r.empty)) {
          // still show empty row
        }
        rows.forEach((r, i) => {
          if (r.empty) {
            const e = el("div", "ssd-sb-tagpick-empty");
            e.textContent = r.label;
            pop.append(e);
            return;
          }
          const b = el(
            "button",
            "ssd-sb-tagpick-row" +
              (r.on ? " is-on" : "") +
              (r.isNew ? " is-new" : "") +
              (i === tagAct ? " is-act" : ""),
          );
          b.type = "button";
          const tick = el("span", "ssd-sb-tagpick-tick");
          tick.setAttribute("aria-hidden", "true");
          tick.textContent = r.on ? "✓" : "";
          const nm = el("span", "ssd-sb-tagpick-name");
          nm.textContent = r.label;
          b.append(tick, nm);
          b.addEventListener("mouseenter", () => {
            tagAct = i;
            rebuildPop();
          });
          b.addEventListener("mousedown", (ev) => ev.preventDefault());
          b.addEventListener("click", () => {
            tagAct = null;
            r.run?.();
          });
          pop.append(b);
        });
        tagPop = pop;
        document.body.append(pop);
        place(qInput);
      };

      const openTags = (): void => {
        if (!d.pushTagsOn || saving) return;
        tagOpen = true;
        rebuildPop();
      };

      qInput.addEventListener("focus", openTags);
      qInput.addEventListener("click", openTags);
      qInput.addEventListener("input", () => {
        if (!d.pushTagsOn) return;
        tagQ = qInput.value;
        clearBtn.style.display = tagQ !== "" ? "" : "none";
        if (!tagOpen) openTags();
        else rebuildPop();
      });
      qInput.addEventListener("keydown", (e) => {
        const rows = rowsNow();
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          if (!tagOpen) {
            openTags();
            return;
          }
          const n = rows.length;
          if (n === 0) return;
          const step = e.key === "ArrowDown" ? 1 : -1;
          const cur = tagAct === null ? (step > 0 ? 0 : n - 1) : (tagAct + step + n) % n;
          tagAct = cur;
          rebuildPop();
          return;
        }
        if (e.key === "Escape" || e.key === "Esc") {
          e.stopPropagation();
          closePop();
          return;
        }
        if (e.key !== "Enter") return;
        e.preventDefault();
        const hit = tagAct !== null ? rows[tagAct] : null;
        if (hit && !hit.empty) {
          hit.run?.();
          tagAct = null;
          return;
        }
        const q = tagQ.trim();
        if (q === "") return;
        if ((tagPool ?? []).includes(q)) {
          toggleTag(q);
          tagQ = "";
          qInput.value = "";
          clearBtn.style.display = "none";
        } else {
          createTag();
        }
      });
      clearBtn.addEventListener("click", () => {
        tagQ = "";
        qInput.value = "";
        clearBtn.style.display = "none";
        rebuildPop();
        qInput.focus();
      });
      box.addEventListener("change", () => {
        d.pushTagsOn = box.checked;
        qwrap.classList.toggle("is-off", !box.checked);
        qInput.disabled = saving || !box.checked;
        qInput.placeholder = box.checked
          ? tc("点这里选标签，或输入名称新建", "Click to pick a tag, or type a new name")
          : tc("勾上左边的勾选框才能选标签", "Tick the box to pick tags");
        picked.classList.toggle("is-off", !box.checked);
        if (!box.checked) closePop();
        paintHint();
        sync();
      });

      paintPicked();
      paintHint();
      tagsField.append(headLabel, bar, picked, hintEl);
      grid.append(tagsField);

      placeTags = () => place(qInput);

      // 点击外部 / Esc 关闭浮层
      const onDocDown = (ev: PointerEvent): void => {
        const target = ev.target;
        if (!(target instanceof Element)) {
          closePop();
          return;
        }
        if (target.closest(".ssd-sb-tagpop") || target.closest(".ssd-sb-tagpick-qwrap")) return;
        closePop();
      };
      // 标签浮层开着时，Esc 只关浮层；用 window 捕获阶段拦下，避免被外层弹窗
      // 的 Esc 关闭逻辑抢先处理（document 捕获阶段比输入框上的冒泡更早）。
      const onWinKey = (ev: KeyboardEvent): void => {
        if (ev.key !== "Escape" && ev.key !== "Esc") return;
        if (!tagOpen && ev.target !== qInput) return;
        ev.preventDefault();
        ev.stopImmediatePropagation();
        closePop();
      };
      const onPlace = (): void => placeTags();
      window.addEventListener("keydown", onWinKey, true);
      document.addEventListener("pointerdown", onDocDown, true);
      window.addEventListener("resize", onPlace);
      window.addEventListener("scroll", onPlace, true);
      const cleanup = (): void => {
        window.removeEventListener("keydown", onWinKey, true);
        document.removeEventListener("pointerdown", onDocDown, true);
        window.removeEventListener("resize", onPlace);
        window.removeEventListener("scroll", onPlace, true);
      };
      cleanupDom = cleanup;
      // 对话框被关闭（根节点移出文档）时清理全局监听与浮层
      let observer: MutationObserver | null = null;
      const stopObserver = (): void => {
        cleanup();
        closePop();
        observer?.disconnect();
        observer = null;
        cleanupDom = null;
      };
      const obs = new MutationObserver(() => {
        if (!document.body.contains(root)) stopObserver();
      });
      observer = obs;
      obs.observe(document.body, { childList: true, subtree: true });
    }

    const footWrap = motrix ? null : el("div", "ssd-sb-actions ssd-sb-actions--foot");
    if (footWrap) {
      footWrap.append(status, saveBtn);
      root.append(grid, footWrap);
    } else {
      root.append(grid);
    }

    saveBtn.addEventListener("click", () => {
      if (saving || draft === null) return;
      saving = true;
      sync();
      const values: BackfillPushValues = {
        pushCategory: draft.pushCategory,
        pushTags: draft.pushTags.join(", "),
        pushTagsOn: draft.pushTagsOn,
        whisparrProfile: draft.whisparrProfile,
      };
      void saveBackfillSettings(values)
        .then((res) => {
          saving = false;
          if (cfg === null) cfg = {};
          const st = res.settings ?? {};
          cfg = {
            ...cfg,
            whisparrProfile: st.whisparrProfile ?? "",
            pushTags: st.pushTags ?? "",
            pushCategory: st.pushCategory ?? "",
            pushTagsOn: st.pushTagsOn === true,
          };
          draft = pushDraftFrom(cfg);
          showToast({ text: tc("推送设置已保存", "Push settings saved") });
          renders();
        })
        .catch((error: unknown) => {
          saving = false;
          showToast({
            text: tc("保存失败：", "Save failed: ") + describeError(error),
            duration: 7000,
          });
          sync();
        });
    });
    sync();
  };

  const reload = async (): Promise<void> => {
    try {
      const st = await settingsPromise;
      if (st === null)
        throw new Error(tc("服务端没有返回补档设置", "No backfill settings returned"));
      cfg = st;
      draft = pushDraftFrom(st);
      if (String(st.pipeline || "") !== "whisparr" && String(st.downloader || "") === "qb") {
        void fetchBackfillQbTags()
          .then((r) => {
            if (r.supported === false) {
              tagPool = [];
              tagPoolErr = "";
            } else {
              tagPool = r.tags ?? [];
              tagPoolErr = r.error || "";
            }
            if (root.isConnected) renders();
          })
          .catch((error: unknown) => {
            tagPool = [];
            tagPoolErr = describeError(error);
            if (root.isConnected) renders();
          });
      }
      renders();
    } catch (error) {
      root.replaceChildren(
        panelHead(ICONS.backfill, tc("推送", "Pushes")),
        el("div", "ssd-sb-empty is-bad", tc("读取失败：", "Read failed: ") + describeError(error)),
      );
    }
  };

  return { root, reload };
}

// ─── 关联后保存 ───────────────────────────────────────────────────────────

function linkMediaState() {
  let data: BackfillControlResult | null = null;
  let draft: LinkMediaDraft | null = null;
  let saving = false;

  const dirty = (): boolean => {
    if (draft === null || data === null) return false;
    const base = data.control ?? {};
    if (draft.linkCover !== (base.linkCover === true)) return true;
    if (draft.linkShots !== (base.linkShots === true)) return true;
    if (draft.linkGroup !== (base.linkGroup === true)) return true;
    const baseGallery = base.linkGallery === true && linkGalleryAllowed(base);
    if (draft.linkGallery !== baseGallery) return true;
    if (normalizeLinkShotDir(draft.linkShotDir) !== normalizeLinkShotDir(base.linkShotDir))
      return true;
    return (
      normalizeLinkShotLimit(draft.linkShotLimit) !== normalizeLinkShotLimit(base.linkShotLimit)
    );
  };

  const applyResult = (res: BackfillControlResult): void => {
    data = res;
    draft = linkMediaDraftFrom(res.control);
  };

  const root = el("section", "ssd-sb-panel ssd-sb-panel--linkmedia ssd-sb-panel--wide");
  root.dataset.sbPanel = "linkmedia";

  const renders = (): void => {
    root.replaceChildren();
    root.append(panelHead(ICONS.download, tc("关联后保存", "Save after linking")));
    if (draft === null) {
      root.append(loadingPanel());
      return;
    }
    const d = draft;

    const linkToggles = el("div", "ssd-sb-link-grid");
    const linkRows: {
      key: "linkCover" | "linkShots" | "linkGallery" | "linkGroup";
      label: string;
      hint: string;
    }[] = [
      {
        key: "linkCover",
        label: tc("海报", "Cover"),
        hint: tc("保存 -poster.jpg 与 -fanart.jpg", "Saves -poster.jpg and -fanart.jpg"),
      },
      {
        key: "linkShots",
        label: tc("剧照", "Shots"),
        hint: tc("保存剧照到剧照文件夹", "Saves shots to the shot folder"),
      },
      {
        key: "linkGallery",
        label: tc("图库", "Gallery"),
        hint: tc("需先开启海报或剧照", "Requires cover or shots"),
      },
      {
        key: "linkGroup",
        label: tc("合集", "Group"),
        hint: tc("按站点系列创建或复用合集", "Creates or reuses a group from the series"),
      },
    ];
    const linkChecks: Partial<Record<(typeof linkRows)[number]["key"], HTMLInputElement>> = {};
    const linkRowEls: Partial<Record<(typeof linkRows)[number]["key"], HTMLElement>> = {};
    const syncLinkage = (): void => {
      const allowed = linkGalleryAllowed(d);
      if (!allowed) d.linkGallery = false;
      const gallery = linkChecks.linkGallery;
      if (!gallery) return;
      gallery.checked = d.linkGallery;
      gallery.disabled = !allowed;
      linkRowEls.linkGallery?.classList.toggle("is-disabled", !allowed);
    };
    for (const sw of linkRows) {
      const rowLabel = el("label", "ssd-sb-toggle ssd-sb-toggle--row ssd-sb-toggle--link");
      rowLabel.dataset.sbKey = sw.key;
      const textWrap = el("span", "ssd-sb-toggle-text");
      const b = el("b");
      b.textContent = sw.label;
      const meta = el("span", "ssd-sb-meta");
      meta.textContent = sw.hint;
      textWrap.append(b, meta);
      const checkbox = el("input");
      checkbox.type = "checkbox";
      checkbox.checked = d[sw.key];
      checkbox.addEventListener("change", () => {
        d[sw.key] = checkbox.checked;
        syncLinkage();
        sync();
      });
      linkChecks[sw.key] = checkbox;
      linkRowEls[sw.key] = rowLabel;
      rowLabel.append(textWrap, checkbox);
      linkToggles.append(rowLabel);
    }
    syncLinkage();
    root.append(linkToggles);

    const linkGrid = el("div", "ssd-sb-grid2");
    const dirInput = inputEl("text", String(d.linkShotDir ?? ""), "extrafanart");
    dirInput.addEventListener("input", () => {
      d.linkShotDir = dirInput.value;
      sync();
    });
    const limitInput = inputEl("number", String(d.linkShotLimit ?? ""), "30");
    limitInput.min = "1";
    limitInput.max = "100";
    limitInput.step = "1";
    limitInput.addEventListener("input", () => {
      d.linkShotLimit = limitInput.value;
      sync();
    });
    linkGrid.append(
      fieldBox(
        tc("剧照文件夹", "Shot folder"),
        dirInput,
        tc(
          "场景目录下的单层文件夹，留空或非法回退 extrafanart",
          "Single folder under the scene; blank or invalid falls back to extrafanart",
        ),
      ),
      fieldBox(
        tc("最大剧照数", "Max shots"),
        limitInput,
        tc("1–100，仅新下载时生效", "1–100; applies to new downloads only"),
      ),
    );
    root.append(linkGrid);

    const saveBtn = btnEl(tc("保存", "Save"));
    saveBtn.dataset.sbAction = "save-link-media";
    saveBtn.addEventListener("click", () => {
      if (saving) return;
      saving = true;
      sync();
      const payload = {
        linkCover: d.linkCover,
        linkShots: d.linkShots,
        linkGallery: d.linkGallery && linkGalleryAllowed(d),
        linkGroup: d.linkGroup,
        linkShotDir: normalizeLinkShotDir(d.linkShotDir),
        linkShotLimit: normalizeLinkShotLimit(d.linkShotLimit),
      };
      void saveBackfillControl(payload)
        .then((res) => {
          saving = false;
          applyResult(res as BackfillControlResult);
          showToast({ text: tc("关联后保存设置已保存", "Save-after-linking settings saved") });
          renders();
        })
        .catch((error: unknown) => {
          saving = false;
          showToast({
            text: tc("保存失败：", "Save failed: ") + describeError(error),
            duration: 7000,
          });
          sync();
        });
    });
    const actions = el("div", "ssd-sb-actions ssd-sb-actions--foot");
    actions.append(saveBtn);
    root.append(actions);

    const sync = (): void => {
      saveBtn.disabled = saving || !dirty();
    };
    sync();
  };

  const reload = async (): Promise<void> => {
    try {
      applyResult(await fetchBackfillControl());
      renders();
    } catch (error) {
      root.replaceChildren(
        panelHead(ICONS.download, tc("关联后保存", "Save after linking")),
        el("div", "ssd-sb-empty is-bad", tc("读取失败：", "Read failed: ") + describeError(error)),
      );
    }
  };

  return { root, reload };
}

/** 补档配置弹窗（设置页与补档页共用）：无底部完成栏，关闭走右上角或遮罩。 */
export function openBackfillConfigDialog(onClose?: () => void): void {
  const body = el("div", "ssd-set-panel");
  const heading = el("h3", "ssd-set-fields-h");
  heading.textContent = tc("补档", "Backfill");
  const sub = el("div", "ssd-set-fields-sub");
  sub.textContent = tc(
    "配置自动化、筛选规则与推送。",
    "Configure automation, selection rules and pushes.",
  );
  const content = el("div", "ssd-set-panel-body");
  mountBackfillPanels(content);
  body.append(heading, sub, content);
  openDialog({
    label: tc("补档", "Backfill"),
    body,
    className: "ssd-set-panel-modal ssd-sb-modal",
    ...(onClose ? { onClose } : {}),
  });
}

/** 挂载 SceneBackfill 四模块面板到设置弹窗内容区。 */
export function mountBackfillPanels(content: HTMLElement): void {
  const wrap = el("div", "ssd-sb-settings");
  const settingsPromise = fetchBackfillSettings().catch(() => null);
  const auto = automationState(settingsPromise);
  const rules = rulesState();
  const push = pushState(settingsPromise);
  const linkMedia = linkMediaState();
  wrap.append(auto.root, rules.root, push.root, linkMedia.root);
  content.append(wrap);
  void auto.reload();
  void rules.reload();
  void push.reload();
  void linkMedia.reload();
}
