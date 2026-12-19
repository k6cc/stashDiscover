/**
 * 发现页的设备偏好：`SSD:dp:prefs`（与旧实现同一个键，一份 JSON）。
 *
 * 只放「这台设备怎么显示」：排序、每页、网格/列表、卡片大小、选中的源、
 * 标签按钮与「带标签问源站」。其中查询源 / 回看窗口 / 标签按钮 / 入库问标签
 * 这几项会再同步一份到服务器（`store/shared-prefs`），角标、上限、模块不跨设备。
 */
import { readJson, writeJson } from "./prefs-local";

export const PAGE_PREF_KEY = "SSD:dp:prefs";

export interface PagePrefs {
  sort?: string;
  perPage?: number;
  mode?: string;
  csize?: number;
  /** 选中的源：存 endpoint（换 box 名字不影响选择） */
  source?: string;
  /** 发现演员的子源：local / co / hot（旧实现同名键） */
  perfSrc?: string;
  tagButton?: boolean;
  /** 「发现」tab 把「必须有」的标签交给源站筛选（默认关） */
  askTags?: boolean;
  /** 累计热度的发行时间范围（天；0 = 不限） */
  popRange?: number;
  /** 累计热度选了「自某日起…」时的起始日（YYYY-MM-DD；空 = 用 popRange） */
  popSince?: string;
  /** 热门视图子 tab：recent / popular（旧实现同名键，跨会话保留） */
  trendSub?: string;
  /** 性别偏好本地镜像（真相在服务端 meta-gender.json，由 store/gender 同步） */
  genderFilter?: string[];
  /** 预告是否计入统计 / 未读（默认关） */
  notifyPreviewScenes?: boolean;
  /** Whisparr 推送用的质量档案 id（空 = 自动：Any / 最小 id） */
  whisparrProfile?: string;
  /** 发现页回看窗口（天；0 = 不限，默认 30）。与演员 tab 的 recentDays 分开 */
  lookbackDays?: number;
  /** 场景卡自定义角标位置：tl 左上 / bl 左下 */
  badgePos?: string;
  /** 显示工作室角标：none / tr（默认）/ tl / bl */
  studioBadge?: string;
  /** 显示时长角标：none / text（默认）/ badge */
  durationBadge?: string;
  /** 五项显示上限（P11 设置页写入；旧 capPerActor/capPerStudio 只作读取兜底） */
  overviewCapPerActor?: number;
  overviewCoStarPerSource?: number;
  overviewCapPerStudio?: number;
  latestCapPerActor?: number;
  studioListCapPerStudio?: number;
  /** 总览模块开关与顺序（enabled 以 id 为键；order 是 id 数组） */
  overviewModules?: Record<string, boolean>;
  overviewOrder?: string[];
  /** 热门 ∥ 即将发布相邻时并排一行（默认开；旧实现同名键） */
  mergeTrendPreview?: boolean;
  /** 总览每个模块展示几行（1–3；旧实现同名键） */
  overviewRows?: Record<string, number>;
  /** 宽屏布局：发现页横向铺满、贴边、工具栏隐藏底框（默认关；仅本机） */
  wideLayout?: boolean;
}

export function readPagePrefs(): PagePrefs {
  const raw = readJson<unknown>(PAGE_PREF_KEY, {});
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  return raw as PagePrefs;
}

/** 写入监听：跨设备同步（`store/shared-prefs`）在这里挂，这个模块本身不认识网络。 */
let onWrite: ((patch: PagePrefs) => void) | null = null;

export function onPagePrefsWritten(fn: (patch: PagePrefs) => void): void {
  onWrite = fn;
}

/**
 * 逐键合并后整份写回；写失败返回 false（配额满时调用方只提示一次）。
 * `silent` 留给「服务器 → 本地镜像」的回写：那次写不该再触发一轮上传。
 */
export function writePagePrefs(patch: PagePrefs, options: { silent?: boolean } = {}): boolean {
  const next: PagePrefs = { ...readPagePrefs(), ...patch };
  const ok = writeJson(PAGE_PREF_KEY, next);
  if (ok && options.silent !== true) onWrite?.(patch);
  return ok;
}
