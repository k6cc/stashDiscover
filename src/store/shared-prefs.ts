/**
 * 发现页设置的跨设备同步（`plugin-data/stashDiscover/meta-prefs.json`，原版同口径）。
 *
 * 合成一份文档 `{ prefs, import, notify }`：关注 / 忽略 / 性别 / 已读各有自己的
 * 文件（体积与写入频率差太多），这里只管设置。口径与那几份一致：服务器为准，
 * 本地只当镜像（列表过滤每帧都要同步读）。写 = 本地先落（即时反馈）+ 服务器整份写；
 * rev 落后说明别的设备先改过 → 拉最新、把这次改的字段盖回去再写一次。仍失败就
 * 通过 `onSharedPrefsWarn` 交给外壳 toast，不静默。
 *
 * 只同步这几项（原版白名单，一个不多）；文档里的键名一律用原版那套，
 * 本地字段名与文档不同的一律在 `PREFS_DOC_KEYS` 里映射：
 *   · 通用 → 查询源 / 回看窗口（本地 `lookbackDays` ↔ 文档 `recentDays`）
 *            / 通知总闸 / 预告计入提醒
 *   · 筛选 → 标签按钮 / 「必须带的标签问源站」
 *   · Whisparr → 推送质量档案
 *   · 入库默认字段（场景 + 演员，`{scene, performer}` 原版结构）
 * 角标位置、总览与列表上限、总览模块、每页 / 排序 / 视图模式都是「这台设备的看法」，
 * 搬过去只会打乱另一端的布局；性别偏好归 meta-gender.json，两头写必然打架。
 */
import { bootstrapMetaGet } from "../api/bootstrap";
import { metaGet, metaPut, type MetaWriteResult } from "../api/meta";
import { tc } from "../core/i18n";
import { notifyMuted, setNotifyMuted } from "../ui/nav-badge";
import { type ImportDoc, normalizeImportDoc, readImportDoc, writeImportDoc } from "./import-prefs";
import { type PagePrefs, readPagePrefs, writePagePrefs } from "./page-prefs";

/** 服务器文档里的偏好键（原版 `SHARED_PREF_KEYS`，键名不改） */
export const SHARED_PREF_KEYS = [
  "source",
  "recentDays",
  "notifyPreviewScenes",
  "whisparrProfile",
  "tagButton",
  "askTags",
] as const;

/** 服务器文档的 `prefs` 段 */
export interface SharedPrefsFields {
  source?: string;
  recentDays?: number;
  notifyPreviewScenes?: boolean;
  whisparrProfile?: string;
  tagButton?: boolean;
  askTags?: boolean;
}

/** 本地字段 ↔ 文档字段（只有回看窗口名字不一样） */
const PREFS_DOC_KEYS: ReadonlyArray<readonly [keyof PagePrefs, keyof SharedPrefsFields]> = [
  ["source", "source"],
  ["lookbackDays", "recentDays"],
  ["notifyPreviewScenes", "notifyPreviewScenes"],
  ["whisparrProfile", "whisparrProfile"],
  ["tagButton", "tagButton"],
  ["askTags", "askTags"],
];

/** 服务器文档形状 */
export interface SharedPrefsDoc {
  prefs: SharedPrefsFields;
  import: ImportDoc;
  notify: boolean;
}

interface PendingPatch {
  /** 本地字段名（`lookbackDays`），上传时才转成文档键名 */
  prefs: Partial<PagePrefs>;
  import: ImportDoc;
  /** null = 这一批没改通知总闸 */
  notify: boolean | null;
}

export const SHARED_PREFS_EVENT = "ssd:prefs-changed";

let rev = 0;
let pending: PendingPatch | null = null;
let busy = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let warned = false;
let ready: Promise<boolean> | null = null;
let warnSink: ((message: string) => void) | null = null;

/** 失败提示交给外壳（store 层不认识 toast） */
export function onSharedPrefsWarn(fn: (message: string) => void): void {
  warnSink = fn;
}

function notifyOn(): boolean {
  return !notifyMuted();
}

/** 本地偏好 → 文档 `prefs` 段（白名单裁剪 + 键名映射） */
function prefsToDoc(source: Record<string, unknown>): SharedPrefsFields {
  const out: Record<string, unknown> = {};
  for (const [local, doc] of PREFS_DOC_KEYS) {
    const value = source[local] ?? (doc === "recentDays" ? source.recentDays : undefined);
    if (value !== undefined) out[doc] = value;
  }
  return out as SharedPrefsFields;
}

/** 文档 `prefs` 段 → 本地偏好补丁（老文档只写 `lookbackDays` 的也认） */
function prefsFromDoc(source: Record<string, unknown>): Partial<PagePrefs> {
  const out: Record<string, unknown> = {};
  for (const [local, doc] of PREFS_DOC_KEYS) {
    const value = source[doc] ?? (doc === "recentDays" ? source.lookbackDays : undefined);
    if (value !== undefined) out[local] = value;
  }
  return out as Partial<PagePrefs>;
}

/** 本地补丁按白名单裁剪（只改了本机看法的那批 → 空对象，不上传） */
function pickLocal(source: Record<string, unknown>): Partial<PagePrefs> {
  const out: Record<string, unknown> = {};
  for (const [local] of PREFS_DOC_KEYS) {
    if (source[local] !== undefined) out[local] = source[local];
  }
  return out as Partial<PagePrefs>;
}

/** 本机当前值拼成的完整文档（白名单裁剪；镜像里白名单外的键不上传） */
export function sharedDocNow(): SharedPrefsDoc {
  return {
    prefs: prefsToDoc(readPagePrefs() as Record<string, unknown>),
    import: readImportDoc(),
    notify: notifyOn(),
  };
}

/**
 * 服务器 → 本地镜像。字段级合并：服务器有值的覆盖本地，本地独有的键保留
 * （新版客户端多出来的键不会被一次同步抹掉）。
 */
export function adoptSharedPrefs(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null) return false;
  const doc = raw as { prefs?: unknown; import?: unknown; notify?: unknown };
  let changed = false;

  if (typeof doc.prefs === "object" && doc.prefs !== null) {
    const patch = prefsFromDoc(doc.prefs as Record<string, unknown>);
    if (Object.keys(patch).length > 0) {
      const before = JSON.stringify(readPagePrefs());
      writePagePrefs(patch, { silent: true });
      if (JSON.stringify(readPagePrefs()) !== before) changed = true;
    }
  }

  if (typeof doc.import === "object" && doc.import !== null) {
    const next = normalizeImportDoc(doc.import);
    if (JSON.stringify(next) !== JSON.stringify(readImportDoc())) {
      writeImportDoc(next, { silent: true });
      changed = true;
    }
  }

  if (typeof doc.notify === "boolean" && doc.notify !== notifyOn()) {
    // setNotifyMuted 自己会广播 ssd:notify-changed，角标与轮询跟着变
    setNotifyMuted(!doc.notify);
    changed = true;
  }

  return changed;
}

function mergeInto(target: PendingPatch, extra: PendingPatch): void {
  Object.assign(target.prefs, extra.prefs);
  Object.assign(target.import.scene, extra.import.scene);
  Object.assign(target.import.performer, extra.import.performer);
  if (extra.notify !== null) target.notify = extra.notify;
}

/**
 * 连点几个开关 = 一次上传。200ms 足够把一轮点击并成一份。
 * 白名单把这一批全滤掉了（只改了角标 / 上限 / 模块 / 视图状态）→ 根本不用上传，
 * 否则 rev 会为一次「本机看法」白白 +1。
 */
export function queueSharedPrefs(patch: {
  prefs?: Record<string, unknown>;
  import?: ImportDoc;
  notify?: boolean;
}): void {
  const prefs = patch.prefs === undefined ? {} : pickLocal(patch.prefs);
  const imp: ImportDoc = patch.import ?? { scene: {}, performer: {} };
  const notify = typeof patch.notify === "boolean" ? patch.notify : null;
  if (
    Object.keys(prefs).length === 0 &&
    Object.keys(imp.scene).length === 0 &&
    Object.keys(imp.performer).length === 0 &&
    notify === null
  ) {
    return;
  }
  const merged = pending ?? { prefs: {}, import: { scene: {}, performer: {} }, notify: null };
  mergeInto(merged, { prefs, import: imp, notify });
  pending = merged;
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    void flush(0);
  }, 200);
}

function warn(message: string): void {
  if (warned) return;
  warned = true;
  warnSink?.(message);
}

function broadcast(): void {
  if (typeof window === "undefined") return;
  try {
    window.dispatchEvent(new CustomEvent(SHARED_PREFS_EVENT));
  } catch {
    // 老浏览器：下次打开会按服务器那份重建
  }
}

async function flush(attempt: number): Promise<void> {
  if (busy) return;
  const patch = pending;
  if (patch === null) return;
  pending = null;
  busy = true;

  // 以本机镜像为底，再把这次改动盖上去：调用方一般已经先写了本地，
  // 但 notify 这类单独 key 的也允许只传 patch
  const doc = sharedDocNow();
  Object.assign(doc.prefs, prefsToDoc(patch.prefs as Record<string, unknown>));
  Object.assign(doc.import.scene, patch.import.scene);
  Object.assign(doc.import.performer, patch.import.performer);
  if (patch.notify !== null) doc.notify = patch.notify;

  const result: MetaWriteResult = await metaPut("prefs", rev, doc).catch(
    (error: unknown): MetaWriteResult => ({
      ok: false,
      error: String((error as Error)?.message ?? error),
    }),
  );

  if (result.ok) {
    rev = Number(result.rev ?? rev);
    busy = false;
    warned = false;
    // 回写一次镜像：只传 patch、没先写本地的调用方（notify）也能对齐。
    // 但飞行中又有新改动时不回写 —— 那份 doc 比本地旧，会把刚点的值盖回去。
    if (pending === null) adoptSharedPrefs(doc);
    else void flush(0);
    return;
  }

  if (result.stale === true) {
    // 别的设备先改过：服务器那份 + 本次（含飞行中又改的）字段，合完再写一次
    const extra = pending;
    pending = null;
    if (extra !== null) mergeInto(patch, extra);
    const server = await metaGet<unknown>("prefs").catch(() => null);
    rev = Number(server?.rev ?? rev);
    const serverDoc =
      typeof server?.data === "object" && server.data !== null
        ? (server.data as { prefs?: unknown; import?: unknown; notify?: unknown })
        : {};
    const serverImport = normalizeImportDoc(serverDoc.import);
    const merged: SharedPrefsDoc = {
      prefs: {
        ...prefsToDoc(
          typeof serverDoc.prefs === "object" && serverDoc.prefs !== null
            ? (serverDoc.prefs as Record<string, unknown>)
            : {},
        ),
        ...prefsToDoc(patch.prefs as Record<string, unknown>),
      },
      import: {
        scene: { ...serverImport.scene, ...patch.import.scene },
        performer: { ...serverImport.performer, ...patch.import.performer },
      },
      notify:
        patch.notify !== null
          ? patch.notify
          : typeof serverDoc.notify === "boolean"
            ? serverDoc.notify
            : notifyOn(),
    };
    adoptSharedPrefs(merged);
    if (attempt >= 1) {
      busy = false;
      warn(tc("另一台设备同时在改", "another device is editing"));
      return;
    }
    const retry: MetaWriteResult = await metaPut("prefs", rev, merged).catch(
      (error: unknown): MetaWriteResult => ({
        ok: false,
        error: String((error as Error)?.message ?? error),
      }),
    );
    busy = false;
    if (retry.ok) {
      rev = Number(retry.rev ?? rev);
      warned = false;
      if (pending !== null) void flush(0);
      return;
    }
    warn(retry.error ?? tc("另一台设备同时在改", "another device is editing"));
    return;
  }

  busy = false;
  warn(result.error ?? tc("未知原因", "unknown"));
}

/**
 * 插件加载时拉一次（不挂在发现页上：筛选两项作用在演员页的发现 tab，发现页
 * 关着也可能被改过）。服务器有就以服务器为准；服务器还没有这份文件就用本机
 * 当前值建基线。读失败不拦页面：先用本机这份，改动会重试写并 toast。
 */
export function syncSharedPrefs(force = false): Promise<boolean> {
  if (ready !== null && !force) return ready;
  ready = (async () => {
    const record = await (force ? metaGet<unknown>("prefs") : bootstrapMetaGet<unknown>("prefs"));
    rev = record.rev;
    const data = record.data;
    const hasServer =
      typeof data === "object" &&
      data !== null &&
      ((typeof (data as { prefs?: unknown }).prefs === "object" &&
        (data as { prefs?: unknown }).prefs !== null &&
        Object.keys((data as { prefs: object }).prefs).length > 0) ||
        (typeof (data as { import?: unknown }).import === "object" &&
          (data as { import?: unknown }).import !== null &&
          Object.keys((data as { import: object }).import).length > 0) ||
        typeof (data as { notify?: unknown }).notify === "boolean");

    if (hasServer) {
      const changed = adoptSharedPrefs(data);
      // 只在「首屏拉取」时广播：页面可能已经挂了（超时后才回来），要按新设置重画。
      // 写冲突时的合并不广播 —— 那会把用户正在看的列表整个重查一遍。
      if (changed) broadcast();
      return changed;
    }

    const write = await metaPut("prefs", rev, sharedDocNow());
    if (write.ok) {
      rev = Number(write.rev ?? rev);
      return false;
    }
    if (write.stale === true) {
      const fresh = await metaGet<unknown>("prefs");
      rev = fresh.rev;
      const changed = adoptSharedPrefs(fresh.data);
      if (changed) broadcast();
      return changed;
    }
    warn(write.error ?? tc("未知原因", "unknown"));
    return false;
  })().catch((error: unknown) => {
    console.warn("[SSD] shared prefs sync failed:", error);
    warnSink?.(
      tc(
        "设置读取失败，先用本机这份",
        "Could not read the shared settings; using this device's copy",
      ),
    );
    return false;
  });
  return ready;
}

/** 只给测试：清掉模块内的 rev / 待写队列 */
export function resetSharedPrefsForTest(): void {
  rev = 0;
  pending = null;
  busy = false;
  warned = false;
  ready = null;
  if (timer !== null) clearTimeout(timer);
  timer = null;
}
