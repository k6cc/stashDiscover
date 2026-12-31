/**
 * 设置页：分组顺序固定为
 * 总览 / 通用 / 查询源 / 本地镜像 / 回看窗口 / 入库默认字段 / 已忽略管理 / 角标与上限。
 *
 * 所有写入都通过外壳的 `onSettings`（或入库偏好自己保存），写完后不刷新页面即可生效。
 */

import {
  type BackfillPushSettings,
  type BackfillSelfTestResult,
  fetchBackfillSettings,
  fetchBackfillStatus,
  runBackfillSelfTest,
  saveBackfillControl,
  saveBackfillSettings,
} from "../../api/backfill";
import type { CheckItem } from "../../api/conn-test";
import { boxBrandName } from "../../core/endpoints";
import { describeError } from "../../core/errors";
import { tc } from "../../core/i18n";
import type { OverviewModule } from "../../domain/datasets";
import {
  type BadgePos,
  type Caps,
  type DurationBadge,
  moveOverviewModule,
  moveOverviewPair,
  setOverviewMerge,
  setOverviewRows,
  type StudioBadge,
} from "../../domain/settings-prefs";
import { readBackfillEnabled, applyBackfillEnabled } from "../../store/backfill-switch";
import { readPagePrefs, writePagePrefs } from "../../store/page-prefs";
import {
  DEFAULT_PERFORMER_IMPORT_PREFS,
  DEFAULT_SCENE_IMPORT_PREFS,
  type ImportTriState,
  PERFORMER_IMPORT_KEYS,
  type PerformerImportPrefs,
  readPerformerImportPrefs,
  readSceneImportPrefs,
  type SceneImportPrefs,
  writePerformerImportPrefs,
  writeSceneImportPrefs,
} from "../../store/import-prefs";
import { openDialog } from "../dialogs/base";
import { el } from "../dom";
import { ICONS } from "../icons";
import { showToast } from "../toast";
import type { ViewContext } from "../views/context";
import { genderIcon } from "../views/performers";
import { openBackfillConfigDialog } from "./backfill-panels";
import {
  actionButton,
  closeSettingSelect,
  confirmButton,
  hint,
  nativeSelectControl,
  numberSelect,
  sectionTitle,
  selectControl,
  settingBox,
  settingRow,
  switchToggle,
} from "./common";
import { mediaSection } from "./media-section";
import { openLookbackDialog } from "./lookback-dialog";
import { networkStatusBox } from "./network-status";
import { openWhisparrSettingsDialog } from "./whisparr-dialog";

const MODULE_META: Record<OverviewModule, { zh: string; en: string; icon: string }> = {
  actors: { zh: "有新发布的演员", en: "Performers with releases", icon: ICONS.star },
  latest: { zh: "最新发布", en: "Latest", icon: ICONS.latest },
  trending: { zh: "热门", en: "Trending", icon: ICONS.trending },
  preview: { zh: "即将发布", en: "Upcoming", icon: ICONS.calendar },
  studios: { zh: "工作室新发布", en: "Studio releases", icon: ICONS.studios },
  performers: { zh: "发现演员", en: "Discover performers", icon: ICONS.performers },
};

const CAP_LABELS: { key: keyof Caps; zh: string; en: string }[] = [
  { key: "overviewCapPerActor", zh: "总览页单个演员场景数", en: "Overview scenes per performer" },
  {
    key: "overviewCoStarPerSource",
    zh: "总览页共同出演重合数",
    en: "Overview co-stars per performer",
  },
  { key: "overviewCapPerStudio", zh: "总览页单个工作室场景数", en: "Overview scenes per studio" },
  { key: "latestCapPerActor", zh: "最新列表单个演员场景数", en: "Latest scenes per performer" },
  {
    key: "studioListCapPerStudio",
    zh: "工作室列表工作室场景数",
    en: "Studio-list scenes per studio",
  },
];

function overviewBox(ctx: ViewContext): HTMLElement {
  const box = settingBox();
  const layout = ctx.settings.overview;

  // 并排开关（原版默认开）：打开时先把热门 / 即将发布挪成相邻
  const mergeRow = settingRow(tc("热门与即将发布并排一行", "Trending and Upcoming side by side"));
  mergeRow.control.appendChild(
    switchToggle(
      layout.merge,
      (on) => {
        ctx.onSettings({ overview: setOverviewMerge(layout, on) });
      },
      tc("并排显示", "Side by side"),
    ),
  );
  box.appendChild(mergeRow.row);

  // 并排开启时「即将发布」并入热门那一行：一个开关 / 一对上下移
  const paired = layout.merge;
  layout.order.forEach((id, index) => {
    if (paired && id === "preview") return;
    const isPair = paired && id === "trending";
    const meta = MODULE_META[id];
    const label = isPair ? tc("热门与即将发布", "Trending & Upcoming") : tc(meta.zh, meta.en);
    const on = isPair
      ? layout.enabled.trending !== false && layout.enabled.preview !== false
      : layout.enabled[id] !== false;
    // 原版样式：左侧「勾选框 + 模块图标 + 文字」整块可点，右侧只放行数 + 上下移
    const row = settingRow(label, "ssd-set-mod");
    row.row.dataset.mod = id;
    row.name.remove();
    const toggle = el("label", "ssd-set-toggle");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = on;
    checkbox.addEventListener("change", () => {
      const next = checkbox.checked;
      const enabled = isPair
        ? { ...layout.enabled, trending: next, preview: next }
        : { ...layout.enabled, [id]: next };
      ctx.onSettings({ overview: { ...layout, order: layout.order.slice(), enabled } });
    });
    const icon = el("span", "ssd-set-modico", meta.icon);
    const text = el("span", "ssd-set-toggle-text");
    text.textContent = label;
    toggle.append(checkbox, icon, text);
    row.row.insertBefore(toggle, row.control);

    const up = el("button", "ssd-set-move", "↑");
    up.type = "button";
    up.title = tc("上移", "Move up");
    up.setAttribute("aria-label", tc("上移 " + label, "Move up " + label));
    const down = el("button", "ssd-set-move", "↓");
    down.type = "button";
    down.title = tc("下移", "Move down");
    down.setAttribute("aria-label", tc("下移 " + label, "Move down " + label));
    if (isPair) {
      const lo = Math.min(layout.order.indexOf("trending"), layout.order.indexOf("preview"));
      const hi = Math.max(layout.order.indexOf("trending"), layout.order.indexOf("preview"));
      up.disabled = lo <= 0;
      down.disabled = hi < 0 || hi >= layout.order.length - 1;
      up.addEventListener("click", () => {
        ctx.onSettings({ overview: moveOverviewPair(layout, "trending", "preview", -1) });
      });
      down.addEventListener("click", () => {
        ctx.onSettings({ overview: moveOverviewPair(layout, "trending", "preview", 1) });
      });
    } else {
      up.disabled = index === 0;
      down.disabled = index === layout.order.length - 1;
      up.addEventListener("click", () => {
        ctx.onSettings({ overview: move(ctx, id, -1) });
      });
      down.addEventListener("click", () => {
        ctx.onSettings({ overview: move(ctx, id, 1) });
      });
    }

    // 行数（原版默认：演员 1 / 最新 2 / 其余 1）；并排时两块共享
    const rowsLabel = el("span", "ssd-set-rowlabel", tc("行数", "Rows"));
    const rowsSelect = numberSelect(
      1,
      3,
      layout.rows[id] ?? 1,
      (value) => {
        const next = isPair ? { trending: value, preview: value } : { [id]: value };
        ctx.onSettings({ overview: setOverviewRows(layout, next) });
      },
      tc(label + " 行数", label + " rows"),
    );
    rowsSelect.classList.add("ssd-set-rows");

    row.control.append(rowsLabel, rowsSelect, up, down);
    box.appendChild(row.row);
  });
  return box;
}

function move(ctx: ViewContext, id: OverviewModule, delta: number) {
  return moveOverviewModule(ctx.settings.overview, id, delta);
}

/** 通用：关注提醒 / 预告统计 / 从收藏导入关注（查询源、镜像、回看在它之前拼进同一盒子） */
function appendGeneralRows(box: HTMLElement, ctx: ViewContext): void {
  const notify = settingRow(
    tc("关注的演员新发布提醒（导航角标）", "New-release alerts (nav badge)"),
  );
  notify.control.appendChild(
    switchToggle(
      ctx.settings.notifyOn,
      (on) => ctx.onSettings({ notifyOn: on }),
      tc("新发布提醒", "New-release alerts"),
    ),
  );
  box.appendChild(notify.row);

  const preview = settingRow(tc("预告（未上映）也计入统计", "Count preview (upcoming) in stats"));
  preview.control.appendChild(
    switchToggle(
      ctx.settings.previewCounted,
      (on) => ctx.onSettings({ previewCounted: on }),
      tc("预告计入统计", "Count previews"),
    ),
  );
  box.appendChild(preview.row);
  box.appendChild(
    hint(
      tc(
        "关闭：预告不计未读与各类计数，列表照常显示（关注页排末尾）。开启：预告当已发布处理，点开即记为已读。",
        "Off: previews don't count as unread or in any tally; still listed (sorted last on Follow). On: treated as released, opening one marks it read.",
      ),
    ),
  );

  const followFace = ctx.follow.importFace;
  const followLabel =
    ctx.follow.importLabel ?? tc("从收藏导入关注", "Import follows from favorites");
  const follow = settingRow("");
  follow.control.appendChild(
    actionButton({
      label: followLabel,
      icon: ICONS.follow,
      soft: true,
      face: followFace,
      className: "ssd-follow-import",
      ...(followFace === "err"
        ? {
            title: tc(
              "关注名单没能保存到服务器，这次修改没有生效",
              "The follow list could not be saved to the server — the change did not apply",
            ),
          }
        : {}),
      onClick: () => ctx.onImportFollow(),
    }),
  );
  box.appendChild(follow.row);
}

/** 通用第一行：查询源 */
function appendSourceRow(box: HTMLElement, ctx: ViewContext): void {
  const row = settingRow(tc("查询源", "Data source"), "ssd-set-inline");
  if (ctx.settings.sources.length === 0) {
    const empty = el("span", "ssd-set-hint");
    empty.textContent = tc("还没有配置 stash-box 源", "No stash-box source configured yet");
    row.control.appendChild(empty);
  } else {
    const current =
      ctx.settings.sources.find((source) => source.host === ctx.settings.host) ??
      ctx.settings.sources[0];
    row.control.appendChild(
      selectControl(
        ctx.settings.sources.map((source) => ({
          value: source.endpoint,
          label: boxBrandName(source.endpoint, source.name),
        })),
        current?.endpoint ?? "",
        (endpoint) => {
          const picked = ctx.settings.sources.find((source) => source.endpoint === endpoint);
          if (picked !== undefined) ctx.onSource(picked.host);
        },
        tc("查询源", "Data source"),
      ),
    );
  }
  box.appendChild(row.row);
}

/** 通用第二行：镜像占用 + 重建（含说明） */
function appendMirrorRows(box: HTMLElement, ctx: ViewContext): void {
  const row = settingRow(tc("本地镜像", "Local mirror"));
  const info = el("span", "ssd-set-mirrorinfo", tc("读取中…", "Loading…"));
  row.control.appendChild(info);

  const rebuild = confirmButton({
    label: tc("重建本源镜像", "Rebuild mirror"),
    armLabel: tc("确认重建？", "Confirm?"),
    busyLabel: tc("重建中…", "Rebuilding…"),
    icon: ICONS.rebuild,
    danger: true,
    title: tc(
      "清掉本浏览器的镜像，再让服务端回源站整份重取（网络慢时可能要几十秒）",
      "Drop this browser's mirror and have the server refetch everything from the source (can take a while)",
    ),
    onConfirm: async () => {
      try {
        const result = await ctx.onRebuildMirror();
        showToast({
          text:
            result === null
              ? tc("镜像已重建", "Mirror rebuilt")
              : tc(
                  "镜像已重建：" + result.chunks + " 块 · " + result.rows + " 条",
                  "Mirror rebuilt: " + result.chunks + " chunks · " + result.rows + " rows",
                ),
        });
        fillMirrorInfo();
      } catch (error) {
        showToast({
          text: tc("重建失败：", "Rebuild failed: ") + describeError(error),
          duration: 8000,
        });
      }
    },
  });
  row.control.appendChild(rebuild);
  box.appendChild(row.row);
  box.appendChild(
    hint(
      tc(
        "平时只补变化的块。清过浏览器数据或换了设备，是把服务端那份整份读回本地（不查源站）。",
        "Normally only changed blocks are fetched. Clearing site data or switching devices pulls the server copy in full (no source queries).",
      ),
    ),
  );

  function fillMirrorInfo(): void {
    void ctx
      .mirrorInfo()
      .then((state) => {
        if (!info.isConnected) return;
        if (state === null) {
          info.textContent = tc(
            "尚未建立（下次打开最新页会自动建）",
            "Not built yet (opens with the Latest tab)",
          );
          return;
        }
        const mb = Math.round((state.bytes / 1048576) * 10) / 10;
        info.textContent = tc(
          state.chunks + " 块 · " + state.rows + " 条 · " + mb + " MB",
          state.chunks + " chunks · " + state.rows + " rows · " + mb + " MB",
        );
      })
      .catch(() => {
        info.textContent = "";
      });
  }
  fillMirrorInfo();
}

/** 通用第三行：回看窗口 */
function appendLookbackRows(box: HTMLElement, ctx: ViewContext): void {
  const row = settingRow(tc("回看窗口（天）", "Lookback window (days)"), "ssd-set-inline");
  const button = el("button", "ssd-set-valbtn ssd-set-lookback-btn");
  button.type = "button";
  button.setAttribute("aria-haspopup", "dialog");
  button.innerHTML =
    "<span>" +
    (ctx.settings.lookbackDays > 0
      ? tc(ctx.settings.lookbackDays + " 天", ctx.settings.lookbackDays + "d")
      : tc("不限", "Unlimited")) +
    '</span><span class="ssd-set-valico">' +
    ICONS.calendar +
    "</span>";
  button.addEventListener("click", () => {
    openLookbackDialog({
      days: ctx.settings.lookbackDays,
      today: ctx.today,
      onConfirm: (days) => ctx.onSettings({ lookbackDays: days }),
    });
  });
  row.control.appendChild(button);
  box.appendChild(row.row);
  box.appendChild(
    hint(
      tc(
        "0 = 不限。只影响发现页；演员详情「发现」标签的窗口在设置的 Recent Window 调整。",
        "0 = unlimited. Discover page only; the performer-detail Discover tab window is set by Recent Window in the plugin settings.",
      ),
    ),
  );
}

type SceneBoolKey = Exclude<keyof SceneImportPrefs, "performers" | "tags" | "studio">;

const SCENE_OTHER_FIELDS: { key: SceneBoolKey; zh: string; en: string }[] = [
  { key: "title", zh: "标题", en: "Title" },
  { key: "date", zh: "日期", en: "Date" },
  { key: "details", zh: "简介", en: "Details" },
  { key: "director", zh: "导演", en: "Director" },
  { key: "cover", zh: "封面", en: "Cover" },
  { key: "urlsWeb", zh: "网页链接", en: "Web link" },
  { key: "urlsSrc", zh: "源站链接", en: "Source links" },
];

const PERF_FIELD_LABELS: Record<keyof PerformerImportPrefs, { zh: string; en: string }> = {
  gender: { zh: "性别", en: "Gender" },
  birthdate: { zh: "生日", en: "Birthdate" },
  death_date: { zh: "逝世", en: "Death date" },
  country: { zh: "国籍", en: "Country" },
  ethnicity: { zh: "族裔", en: "Ethnicity" },
  hair_color: { zh: "发色", en: "Hair" },
  eye_color: { zh: "瞳色", en: "Eyes" },
  height_cm: { zh: "身高", en: "Height" },
  measurements: { zh: "三围", en: "Measurements" },
  career_length: { zh: "从业期", en: "Career" },
  tattoos: { zh: "纹身", en: "Tattoos" },
  piercings: { zh: "穿孔", en: "Piercings" },
  aliases: { zh: "别名", en: "Aliases" },
  urls: { zh: "链接", en: "Links" },
  image: { zh: "头像", en: "Image" },
};

/**
 * 入库字段弹窗（场景 / 演员）：原版 openImportFieldsDialog(kind) 的 3.0 版。
 * 三张分组卡（必填 / 其他字段 / 关联处理）+ 底部全选/全不选/恢复默认/完成。
 */
function openImportFieldsDialog(kind: "scene" | "performer", codeDedupe: boolean): void {
  const isScene = kind === "scene";
  const body = el("div", "ssd-set-fields-wrap");
  let dialog: ReturnType<typeof openDialog> | null = null;
  let warnNode: HTMLElement | null = null;
  let warnText = "";

  const paintWarn = (): void => {
    if (!warnNode) return;
    warnNode.textContent = warnText;
    warnNode.style.display = warnText === "" ? "none" : "";
  };
  const showWarn = (): void => {
    warnText = tc(
      "保存失败：本地存储已满，刷新后改动会丢。",
      "Could not save: local storage is full — changes are lost on refresh.",
    );
    paintWarn();
  };

  const render = (): void => {
    body.replaceChildren();
    const scene = readSceneImportPrefs();
    const performer = readPerformerImportPrefs();

    const title = el("h3", "ssd-set-fields-h");
    title.textContent = isScene
      ? tc("场景入库字段", "Scene import fields")
      : tc("演员入库字段", "Performer import fields");
    body.appendChild(title);

    const sub = el("div", "ssd-set-fields-sub");
    sub.textContent = tc(
      "勾选要写进库里的字段。灰色的是必填项，入库时总会带上。",
      "Tick the fields to write. Greyed ones are required and always included.",
    );
    body.appendChild(sub);

    const warn = el("div", "ssd-set-warn");
    warnNode = warn;
    paintWarn();
    body.appendChild(warn);

    const saveScene = (patch: Partial<SceneImportPrefs>): void => {
      if (!writeSceneImportPrefs(patch)) showWarn();
    };
    const savePerformer = (patch: Partial<PerformerImportPrefs>): void => {
      if (!writePerformerImportPrefs(patch)) showWarn();
    };

    const fieldName = (name: string): HTMLElement => {
      const node = el("span", "ssd-set-fieldname");
      node.textContent = name;
      return node;
    };

    const reqRow = (
      name: string,
      locked: boolean,
      checked: boolean,
      onChange?: (value: boolean) => void,
    ): HTMLElement => {
      const row = el("label", "ssd-set-field" + (locked ? " is-req" : ""));
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = locked ? true : checked;
      if (locked) {
        // 锁定的必填项用自绘外壳：原生 checkbox hover 提亮盖不住
        cb.setAttribute("aria-disabled", "true");
        cb.tabIndex = -1;
        cb.addEventListener("click", (event) => event.preventDefault());
        const cbox = el("span", "ssd-set-cbx");
        cbox.appendChild(cb);
        row.appendChild(cbox);
      } else {
        cb.addEventListener("change", () => onChange?.(cb.checked));
        row.appendChild(cb);
      }
      row.appendChild(fieldName(name));
      if (locked) {
        const tag = el("span", "ssd-set-fieldtag");
        tag.textContent = tc("必需", "required");
        row.appendChild(tag);
      }
      return row;
    };

    // 必填卡：源编号（演员还有名字）永远必需；场景番号仅在 codeDedupe 打开时锁定
    const reqWrap = el("div", "ssd-set-fieldgroup");
    const reqHead = el("div", "ssd-set-fieldgroup-h");
    reqHead.textContent = tc("必填", "Required");
    reqWrap.appendChild(reqHead);
    const reqList = el("div", "ssd-set-fields ssd-set-fields-req");
    if (isScene) {
      reqList.appendChild(
        reqRow(
          tc("番号", "Code"),
          codeDedupe,
          scene.code,
          !codeDedupe ? (on) => saveScene({ code: on }) : undefined,
        ),
      );
    } else {
      reqList.appendChild(reqRow(tc("名字", "Name"), true, true));
    }
    reqList.appendChild(reqRow(tc("源编号", "Source ID"), true, true));
    reqWrap.appendChild(reqList);
    body.appendChild(reqWrap);

    // 其他字段卡：右上角实时显示已选数量
    const optWrap = el("div", "ssd-set-fieldgroup");
    const optHead = el("div", "ssd-set-fieldgroup-h");
    const optTitle = el("span");
    optTitle.textContent = tc("其他字段", "Other fields");
    const cnt = el("span", "ssd-set-fieldcount");
    optHead.append(optTitle, cnt);
    optWrap.appendChild(optHead);
    const list = el("div", "ssd-set-fields");
    const refreshCount = (): void => {
      const boxes = list.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
      let on = 0;
      for (const box of boxes) if (box.checked) on += 1;
      cnt.textContent = `${on} / ${boxes.length}`;
    };
    const addOtherField = (
      label: string,
      checked: boolean,
      onToggle: (value: boolean) => void,
    ): void => {
      const row = el("label", "ssd-set-field");
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = checked;
      cb.addEventListener("change", () => {
        onToggle(cb.checked);
        refreshCount();
      });
      row.append(cb, fieldName(label));
      list.appendChild(row);
    };
    if (isScene) {
      for (const field of SCENE_OTHER_FIELDS) {
        addOtherField(tc(field.zh, field.en), scene[field.key] !== false, (on) =>
          saveScene({ [field.key]: on } as Partial<SceneImportPrefs>),
        );
      }
    } else {
      for (const key of PERFORMER_IMPORT_KEYS) {
        const label = PERF_FIELD_LABELS[key];
        addOtherField(tc(label.zh, label.en), performer[key] !== false, (on) =>
          savePerformer({ [key]: on } as Partial<PerformerImportPrefs>),
        );
      }
    }
    optWrap.appendChild(list);
    body.appendChild(optWrap);
    refreshCount();

    // 关联处理卡（仅场景）：演员 / 标签 / 工作室三态
    if (isScene) {
      const relWrap = el("div", "ssd-set-fieldgroup");
      const relHead = el("div", "ssd-set-fieldgroup-h");
      relHead.textContent = tc("关联处理", "Relations");
      relWrap.appendChild(relHead);
      const triOptions = [
        { value: "all", label: tc("全写（含新建）", "Write all (create new)") },
        { value: "existing", label: tc("只关联已有", "Link existing only") },
        { value: "none", label: tc("不写", "Skip") },
      ];
      const rels: { key: "performers" | "tags" | "studio"; zh: string; en: string }[] = [
        { key: "performers", zh: "演员", en: "Performers" },
        { key: "tags", zh: "标签", en: "Tags" },
        { key: "studio", zh: "工作室", en: "Studio" },
      ];
      for (const rel of rels) {
        const row = el("div", "ssd-set-relrow");
        const name = el("span", "ssd-set-relname");
        name.textContent = tc(rel.zh, rel.en);
        const select = nativeSelectControl(
          triOptions,
          scene[rel.key],
          (value) => saveScene({ [rel.key]: value as ImportTriState }),
          tc(rel.zh, rel.en),
        );
        row.append(name, select);
        relWrap.appendChild(row);
      }
      const relHint = el("div", "ssd-set-hint sep ssd-set-fields-hint");
      relHint.textContent = tc(
        "「只关联已有」不会新建档案；「不写」这一整块都不带。",
        "Link existing only never creates records; Skip drops the whole group.",
      );
      relWrap.appendChild(relHint);
      body.appendChild(relWrap);
    }

    // 底部：左侧三个辅助动作、右侧完成
    const foot = el("div", "ssd-set-fieldsfoot");
    const footL = el("div", "ssd-set-fieldsfoot-l");
    const applyBulk = (mode: "all" | "none" | "reset"): void => {
      if (isScene) {
        if (mode === "reset") {
          if (!writeSceneImportPrefs(DEFAULT_SCENE_IMPORT_PREFS)) showWarn();
        } else {
          const on = mode === "all";
          const patch: Partial<SceneImportPrefs> = {
            tags: on ? "all" : "none",
            studio: on ? "all" : "none",
            performers: on ? "all" : "none",
          };
          for (const field of SCENE_OTHER_FIELDS) patch[field.key] = on;
          // 番号在 codeDedupe 打开时强制，不跟随「全不选」
          patch.code = codeDedupe ? true : on;
          if (!writeSceneImportPrefs(patch)) showWarn();
        }
      } else if (mode === "reset") {
        if (!writePerformerImportPrefs(DEFAULT_PERFORMER_IMPORT_PREFS)) showWarn();
      } else {
        const on = mode === "all";
        const patch: Partial<PerformerImportPrefs> = {};
        for (const key of PERFORMER_IMPORT_KEYS) patch[key] = on;
        if (!writePerformerImportPrefs(patch)) showWarn();
      }
      render();
    };
    const bulkButtons: { mode: "all" | "none" | "reset"; zh: string; en: string }[] = [
      { mode: "all", zh: "全选", en: "Select all" },
      { mode: "none", zh: "全不选", en: "Select none" },
      { mode: "reset", zh: "恢复默认", en: "Reset" },
    ];
    for (const item of bulkButtons) {
      footL.appendChild(
        actionButton({
          label: tc(item.zh, item.en),
          onClick: () => applyBulk(item.mode),
        }),
      );
    }
    foot.appendChild(footL);
    const done = actionButton({
      label: tc("完成", "Done"),
      primary: true,
      onClick: () => dialog?.close(),
    });
    foot.appendChild(done);
    body.appendChild(foot);
  };

  render();
  dialog = openDialog({
    label: isScene
      ? tc("场景入库字段", "Scene import fields")
      : tc("演员入库字段", "Performer import fields"),
    body,
    className: "ssd-set-fields-modal",
  });
}

function openSceneDefaults(ctx: ViewContext): void {
  openImportFieldsDialog("scene", ctx.settings.codeDedupe);
}

function openActorDefaults(): void {
  openImportFieldsDialog("performer", false);
}

/** 顶部摘要：入库默认字段（原版同样是一行按钮，不带小标题） */
function importBox(ctx: ViewContext): HTMLElement {
  const box = settingBox();
  const row = settingRow(tc("入库默认字段", "Default import fields"));
  row.control.append(
    actionButton({
      label: tc("场景", "Scenes"),
      icon: ICONS.film,
      onClick: () => openSceneDefaults(ctx),
    }),
    actionButton({
      label: tc("演员", "Performers"),
      icon: ICONS.person,
      onClick: openActorDefaults,
    }),
  );
  box.appendChild(row.row);
  return box;
}

/** 顶部摘要：已忽略条数 + 管理入口（原版没有小标题） */
function ignoredBox(ctx: ViewContext): HTMLElement {
  const box = settingBox();
  const row = settingRow(
    tc(
      "已忽略：" +
        ctx.settings.ignored.scenes +
        " 部场景 · " +
        ctx.settings.ignored.performers +
        " 位演员",
      "Ignored: " +
        ctx.settings.ignored.scenes +
        " scenes · " +
        ctx.settings.ignored.performers +
        " performers",
    ),
  );
  row.control.appendChild(
    actionButton({
      label: tc("已忽略管理", "Manage ignored"),
      icon: ICONS.ban,
      className: "ssd-set-ignbtn",
      onClick: () => ctx.onOpenIgnored(),
    }),
  );
  box.appendChild(row.row);
  return box;
}

/** 性别偏好：五档性别按钮，至少保留一项（原版同款交互） */
const GENDER_OPTS: { value: string; zh: string; en: string }[] = [
  { value: "FEMALE", zh: "女性", en: "Female" },
  { value: "MALE", zh: "男性", en: "Male" },
  { value: "TRANSGENDER_FEMALE", zh: "跨性别女性", en: "Trans female" },
  { value: "TRANSGENDER_MALE", zh: "跨性别男性", en: "Trans male" },
  { value: "NON_BINARY", zh: "非二元", en: "Non-binary" },
];

function genderBox(ctx: ViewContext): HTMLElement {
  const box = settingBox("ssd-set-gender-module");
  const row = settingRow(tc("性别偏好", "Gender preference"));
  const set = el("div", "ssd-set-gset");
  let saving = false;
  const buttons: HTMLButtonElement[] = [];
  for (const option of GENDER_OPTS) {
    const on = ctx.settings.genders.includes(option.value);
    const last = on && ctx.settings.genders.length === 1;
    const button = el("button", "ssd-set-gbtn" + (on ? " is-on" : ""));
    button.type = "button";
    button.dataset.g = option.value;
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.setAttribute("aria-label", tc(option.zh, option.en));
    button.title = last
      ? tc(option.zh + "：至少保留一项", option.en + ": keep at least one")
      : tc(option.zh, option.en);
    // 只剩这一项时不能取消：按钮禁用，title 说清原因
    button.disabled = last;
    button.innerHTML = genderIcon(option.value)?.innerHTML ?? "";
    button.addEventListener("click", () => {
      if (button.disabled || saving) return;
      const next = on
        ? ctx.settings.genders.filter((gender) => gender !== option.value)
        : [...ctx.settings.genders, option.value];
      if (next.length === 0) return;
      // 服务端保存期间禁用整组，结果回来由重绘恢复（成功 / 失败 / stale 都会 render）
      saving = true;
      for (const b of buttons) b.disabled = true;
      ctx.onSettings({ genders: next });
    });
    buttons.push(button);
    set.appendChild(button);
  }
  row.control.appendChild(set);
  box.appendChild(row.row);
  box.appendChild(
    hint(
      tc(
        "同时控制近期热门、累计热门、共同出演、热门演员榜、工作室场景，以及场景入库时写入哪些演员。",
        "Also controls Trending, All-time, Co-starred, Trending performers and Studio scenes, plus which performers get written when adding a scene.",
      ),
    ),
  );
  return box;
}

/** 筛选：标签按钮显示 / 「必须有」标签交源站（原版两行 + 两段说明） */
function filterBox(ctx: ViewContext): HTMLElement {
  const box = settingBox();

  const tagBtn = settingRow(
    tc(
      "演员 / 工作室「发现」标签显示「标签」筛选按钮",
      "Show the tag-filter button on the performer/studio Discover tab",
    ),
  );
  tagBtn.control.appendChild(
    switchToggle(
      ctx.settings.tagButton,
      (on) => ctx.onSettings({ tagButton: on }),
      tc("显示标签筛选按钮", "Show tag-filter button"),
    ),
  );
  box.appendChild(tagBtn.row);
  box.appendChild(
    hint(
      tc(
        "只筛本地已经拉到的场景，不额外请求源站。关掉后按钮与已选标签一起收起。",
        "Filters already-fetched scenes only — no extra source requests. Turning it off also clears the active tag rules.",
      ),
    ),
  );

  const ask = settingRow(
    tc(
      "「发现」标签把「必须有」的标签交给源站筛选",
      "Ask the stash-box for the must-have tags on the Discover tab",
    ),
  );
  ask.control.appendChild(
    switchToggle(
      ctx.settings.askTags,
      (on) => ctx.onSettings({ askTags: on }),
      tc("把必须有标签交给源站", "Ask the source for must-have tags"),
    ),
  );
  box.appendChild(ask.row);
  box.appendChild(
    hint(
      tc(
        "开着时：还没拉全窗口的一页页结果会带标签重问源站（「必须有」→ 源端筛，「排除」→ 本地筛）；源上没有这个标签就跳过它并写清原因。ThePornDB 不认这套，仍旧本地筛。",
        "When on, a tab that hasn't loaded the whole range asks the stash-box again with the tags (must-have → source-side, excluded → filtered here). A source without the tag is skipped and said so. ThePornDB keeps filtering locally.",
      ),
    ),
  );
  return box;
}

/** 场景卡角标：默认位置 / 工作室角标 / 时长角标（原版三行） */
function badgeBox(ctx: ViewContext, target?: HTMLElement): HTMLElement {
  const box = target ?? settingBox();
  const badge = settingRow(tc("默认角标位置", "Default badge position"), "ssd-set-inline");
  badge.control.appendChild(
    selectControl(
      [
        { value: "tl", label: tc("左上", "Top left") },
        { value: "bl", label: tc("左下", "Bottom left") },
      ],
      ctx.settings.badgePos,
      (value) => ctx.onSettings({ badgePos: value as BadgePos }),
      tc("默认角标位置", "Default badge position"),
    ),
  );
  box.appendChild(badge.row);

  const studio = settingRow(tc("显示工作室角标", "Show studio badge"), "ssd-set-inline");
  studio.control.appendChild(
    selectControl(
      [
        { value: "none", label: tc("隐藏", "Hidden") },
        { value: "tr", label: tc("右上", "Top right") },
        { value: "tl", label: tc("左上", "Top left") },
        { value: "bl", label: tc("左下", "Bottom left") },
      ],
      ctx.settings.studioBadge,
      (value) => ctx.onSettings({ studioBadge: value as StudioBadge }),
      tc("显示工作室角标", "Show studio badge"),
    ),
  );
  box.appendChild(studio.row);

  const duration = settingRow(tc("显示时长角标", "Show duration badge"), "ssd-set-inline");
  duration.control.appendChild(
    selectControl(
      [
        { value: "none", label: tc("隐藏", "Hidden") },
        { value: "text", label: tc("文字", "Text") },
        { value: "badge", label: tc("徽章", "Badge") },
      ],
      ctx.settings.durationBadge,
      (value) => ctx.onSettings({ durationBadge: value as DurationBadge }),
      tc("显示时长角标", "Show duration badge"),
    ),
  );
  box.appendChild(duration.row);

  const foot = el("div", "ssd-set-hint-row");
  foot.append(
    hint(
      tc(
        "只影响发现页和演员弹层的场景卡，演员详情「发现」标签不变。",
        "Affects Discover scene cards and performer overlays; the performer detail Discover tab keeps its own layout.",
      ),
    ),
    actionButton({
      label:
        ctx.settings.uiResetFace === "ok"
          ? tc("已恢复", "Reset")
          : tc("恢复默认布局", "Reset default layout"),
      soft: true,
      face: ctx.settings.uiResetFace,
      className: "ssd-reset-layout",
      onClick: () => {
        if (ctx.settings.uiResetFace === "ok") return;
        ctx.onSettings({ resetUiLayout: true });
      },
    }),
  );
  box.appendChild(foot);
  return box;
}

/** 宽屏布局：发现页横向铺满、贴边、工具栏隐藏底框（默认关） */
function wideLayoutRow(ctx: ViewContext, target?: HTMLElement): HTMLElement {
  const box = target ?? settingBox();
  const row = settingRow(tc("宽屏布局", "Wide layout"), "ssd-set-inline");
  row.control.appendChild(
    switchToggle(
      ctx.settings.wideLayout,
      (on) => ctx.onSettings({ wideLayout: on }),
      tc("宽屏布局", "Wide layout"),
    ),
  );
  box.appendChild(row.row);
  return box;
}

/** 总览与列表上限（弹窗内容） */
function capsBox(ctx: ViewContext): HTMLElement {
  const box = settingBox();
  for (const item of CAP_LABELS) {
    const row = settingRow(tc(item.zh, item.en));
    row.control.appendChild(
      numberSelect(
        1,
        10,
        ctx.settings.caps[item.key],
        (value) => ctx.onSettings({ caps: { [item.key]: value } }),
        tc(item.zh, item.en),
      ),
    );
    box.appendChild(row.row);
  }
  return box;
}

/** 通用设置弹窗基座：与入库字段弹窗同视觉（520 宽 / 14 圆角 / 18 内边距）。 */
function showSettingsPanelDialog(
  titleZh: string,
  titleEn: string,
  subtitleZh: string,
  subtitleEn: string,
  mount: (content: HTMLElement) => void,
  footerHint?: { zh: string; en: string },
  extraClass = "",
): void {
  const title = tc(titleZh, titleEn);
  const body = el("div", "ssd-set-panel");
  const heading = el("h3", "ssd-set-fields-h");
  heading.textContent = title;
  const sub = el("div", "ssd-set-fields-sub");
  sub.textContent = tc(subtitleZh, subtitleEn);
  const content = el("div", "ssd-set-panel-body");
  let dialog: ReturnType<typeof openDialog> | null = null;
  const done = actionButton({
    label: tc("完成", "Done"),
    primary: true,
    onClick: () => dialog?.close(),
  });
  const foot = el("div", "ssd-set-fieldsfoot");
  if (footerHint !== undefined) {
    foot.classList.add("ssd-set-panel-foot");
    const tip = el("div", "ssd-set-panel-foot-hint");
    tip.textContent = tc(footerHint.zh, footerHint.en);
    foot.append(tip, done);
  } else {
    foot.appendChild(done);
  }
  body.append(heading, sub, content, foot);
  dialog = openDialog({
    label: title,
    body,
    className: "ssd-set-panel-modal" + (extraClass === "" ? "" : " " + extraClass),
  });
  mount(content);
}

/** 带实时重绘的设置弹窗（上限 / 总览模块）：连续改动使用弹窗内最新快照。 */
function openLiveSettingsPanelDialog(
  ctx: ViewContext,
  titleZh: string,
  titleEn: string,
  build: (dialogCtx: ViewContext) => HTMLElement,
  footerHint?: { zh: string; en: string },
): void {
  const settings = {
    ...ctx.settings,
    caps: { ...ctx.settings.caps },
    overview: ctx.settings.overview,
  };
  let refresh: () => void = () => {};
  const localCtx: ViewContext = {
    ...ctx,
    settings,
    onSettings: (patch) => {
      if (patch.caps !== undefined) settings.caps = { ...settings.caps, ...patch.caps };
      if (patch.overview !== undefined) settings.overview = patch.overview;
      ctx.onSettings(patch);
      refresh();
    },
  };
  showSettingsPanelDialog(
    titleZh,
    titleEn,
    "修改即时保存，关闭弹窗后继续浏览。",
    "Changes save immediately; close when done.",
    (content) => {
      refresh = () => {
        closeSettingSelect();
        content.replaceChildren(build(localCtx));
      };
      refresh();
    },
    footerHint,
  );
}

function capsModule(ctx: ViewContext, target?: HTMLElement): HTMLElement {
  const box = target ?? settingBox();
  const row = settingRow(tc("总览与列表上限", "Overview and list limits"));
  const values = CAP_LABELS.map((item) => ctx.settings.caps[item.key]);
  const summary = el("span", "ssd-set-modsummary");
  summary.textContent = tc(`当前 ${values.join(" / ")}`, `Current ${values.join(" / ")}`);
  row.control.append(
    summary,
    actionButton({
      label: tc("设置", "Configure"),
      icon: ICONS.settings,
      onClick: () => {
        openLiveSettingsPanelDialog(ctx, "总览与列表上限", "Overview and list limits", capsBox, {
          zh: "上限只作用于总览、最新与工作室列表。",
          en: "Limits apply to Overview, Latest and the studio list.",
        });
      },
    }),
  );
  box.appendChild(row.row);
  return box;
}

function overviewModule(ctx: ViewContext, target?: HTMLElement): HTMLElement {
  const box = target ?? settingBox();
  const layout = ctx.settings.overview;
  const enabledCount = layout.order.filter((id) => layout.enabled[id] !== false).length;
  const row = settingRow(tc("总览模块", "Overview modules"));
  const summary = el("span", "ssd-set-modsummary");
  summary.textContent = tc(
    `已启用 ${enabledCount}/${layout.order.length}`,
    `${enabledCount}/${layout.order.length} enabled`,
  );
  row.control.append(
    summary,
    actionButton({
      label: tc("管理", "Manage"),
      icon: ICONS.overview,
      onClick: () => {
        openLiveSettingsPanelDialog(ctx, "总览模块", "Overview modules", overviewBox, {
          zh: "关闭的模块不参与总览渲染。",
          en: "Disabled modules are hidden.",
        });
      },
    }),
  );
  box.appendChild(row.row);
  return box;
}

function paintSwitch(button: HTMLButtonElement, on: boolean): void {
  button.classList.toggle("on", on);
  button.setAttribute("aria-checked", on ? "true" : "false");
}

function modeName(pipeline: string): string {
  return pipeline === "whisparr" ? "Whisparr" : tc("普通下载器", "Downloader");
}

/** 补档入口：总开关 + 补档模式 + 自动化开关与筛选 */
function backfillModule(): HTMLElement {
  const box = settingBox();
  let saving = false;
  let touched = false;
  let pipeline = "self";
  let masterOn = readBackfillEnabled();
  let configBtn: HTMLButtonElement | null = null;
  let modeBtn: HTMLButtonElement | null = null;
  let autoImportToggle: HTMLButtonElement | null = null;
  let savingAuto = false;
  let touchedAuto = false;

  const paintModeLabel = (): void => {
    if (modeBtn === null) return;
    const label = modeBtn.querySelector("span");
    if (label) label.textContent = modeName(pipeline);
    else modeBtn.textContent = modeName(pipeline);
  };
  const syncButtons = (): void => {
    if (configBtn !== null) configBtn.disabled = !masterOn;
    if (modeBtn !== null) modeBtn.disabled = !masterOn;
    if (autoImportToggle !== null) autoImportToggle.disabled = !masterOn || savingAuto;
  };
  const master = settingRow(tc("启用补档功能", "Enable backfill"), "ssd-set-inline");
  const masterToggle = switchToggle(
    masterOn,
    (on) => {
      touched = true;
      if (saving) {
        paintSwitch(masterToggle, !on);
        return;
      }
      saving = true;
      masterToggle.disabled = true;
      masterOn = on;
      syncButtons();
      void saveBackfillControl({ enabled: on })
        .then(() => {
          applyBackfillEnabled(on);
        })
        .catch((error: unknown) => {
          masterOn = !on;
          paintSwitch(masterToggle, !on);
          syncButtons();
          showToast({
            text: tc("保存失败：", "Save failed: ") + describeError(error),
            duration: 7000,
          });
        })
        .finally(() => {
          saving = false;
          masterToggle.disabled = false;
          syncButtons();
        });
    },
    tc("启用补档功能", "Enable backfill"),
  );
  master.control.appendChild(masterToggle);
  box.appendChild(master.row);
  box.appendChild(
    hint(
      tc(
        "关闭后隐藏补档页与胶囊，并停止后台自动搜索、自动推送与自动关联。",
        "Off hides the Backfill page and capsule and stops background auto search, auto push and auto link.",
      ),
    ),
  );

  const modeRow = settingRow(tc("补档模式", "Fill mode"));
  modeBtn = actionButton({
    label: modeName(pipeline),
    icon: ICONS.backfill,
    primary: true,
    onClick: () => openBackfillModeDialog(),
  });
  modeBtn.dataset.backfillMode = "";
  modeRow.control.appendChild(modeBtn);
  box.appendChild(modeRow.row);

  const autoImportRow = settingRow(
    tc("空场景自动导入订阅", "Auto-import empty scenes"),
    "ssd-set-inline",
  );
  const autoImportSwitch = switchToggle(
    false,
    (on) => {
      touchedAuto = true;
      if (savingAuto) {
        paintSwitch(autoImportSwitch, !on);
        return;
      }
      savingAuto = true;
      autoImportSwitch.disabled = true;
      void saveBackfillControl({ autoImportEmpty: on })
        .then(() => {
          showToast({
            text: on
              ? tc("已开启空场景自动导入订阅", "Auto-import enabled")
              : tc("已关闭空场景自动导入订阅", "Auto-import disabled"),
          });
        })
        .catch((error: unknown) => {
          paintSwitch(autoImportSwitch, !on);
          showToast({
            text: tc("保存失败：", "Save failed: ") + describeError(error),
            duration: 7000,
          });
        })
        .finally(() => {
          savingAuto = false;
          syncButtons();
        });
    },
    tc("空场景自动导入订阅", "Auto-import empty scenes"),
  );
  autoImportToggle = autoImportSwitch;
  autoImportRow.control.appendChild(autoImportSwitch);
  box.appendChild(autoImportRow.row);
  syncButtons();

  const row = settingRow(tc("自动化开关与筛选", "Automation switches & filters"));
  configBtn = actionButton({
    label: tc("配置", "Configure"),
    icon: ICONS.backfill,
    onClick: () => openBackfillConfigDialog(),
  });
  row.control.appendChild(configBtn);
  box.appendChild(row.row);
  syncButtons();

  function openBackfillModeDialog(): void {
    const body = el("div", "ssd-set-panel");
    const heading = el("h3", "ssd-set-fields-h");
    heading.textContent = tc("补档模式", "Fill mode");
    const sub = el("div", "ssd-set-fields-sub");
    sub.textContent = tc(
      "两种模式的记录分开保存；总开关与关联后保存共用。",
      "Records are stored separately per mode; the master switch and save-after-linking are shared.",
    );
    const content = el("div", "ssd-set-panel-body ssd-mode-dialog");

    const options: {
      value: string;
      label: string;
      desc: string;
    }[] = [
      {
        value: "self",
        label: tc("普通下载器", "Downloader"),
        desc: tc("索引器搜索后推送下载。", "Search with the indexer, then push to the downloader."),
      },
      {
        value: "whisparr",
        label: "Whisparr",
        desc: tc("交给 Whisparr 搜索下载。", "Let Whisparr search and download."),
      },
    ];
    const list = el("div", "ssd-mode-options");
    let busy = false;
    let dialog: ReturnType<typeof openDialog>;
    const buttons: HTMLButtonElement[] = [];
    const pick = (value: string): void => {
      if (busy || value === pipeline) {
        dialog.close();
        return;
      }
      busy = true;
      for (const b of buttons) b.disabled = true;
      void saveBackfillSettings({ pipeline: value })
        .then(() => {
          pipeline = value;
          paintModeLabel();
          clearSelfCheckCache();
          refreshSelfCheck?.();
          dialog.close();
          showToast({ text: tc("已切换补档模式", "Fill mode switched") });
        })
        .catch((error: unknown) => {
          busy = false;
          for (const b of buttons) b.disabled = false;
          showToast({
            text: tc("保存失败：", "Save failed: ") + describeError(error),
            duration: 7000,
          });
        });
    };
    for (const opt of options) {
      const item = el("button", "ssd-mode-opt");
      item.type = "button";
      item.classList.toggle("is-active", opt.value === pipeline);
      item.dataset.mode = opt.value;
      const name = el("div", "ssd-mode-opt-name");
      name.textContent = opt.label;
      const desc = el("div", "ssd-mode-opt-desc");
      desc.textContent = opt.desc;
      item.append(name, desc);
      item.addEventListener("click", () => pick(opt.value));
      buttons.push(item);
      list.append(item);
    }
    content.append(list);
    body.append(heading, sub, content);
    dialog = openDialog({
      label: tc("补档模式", "Fill mode"),
      body,
      className: "ssd-set-panel-modal ssd-mode-modal",
    });
  }

  void fetchBackfillSettings()
    .then((settings) => {
      pipeline = String(settings.pipeline || "self") === "whisparr" ? "whisparr" : "self";
      paintModeLabel();
    })
    .catch(() => {
      // 后端不可达时保持默认标签，不挡总开关
    });

  void fetchBackfillStatus()
    .then((status) => {
      const on = status.control?.enabled !== false;
      masterOn = on;
      if (!touched) paintSwitch(masterToggle, on);
      const autoImportOn = status.control?.autoImportEmpty === true;
      if (!touchedAuto && autoImportToggle !== null) paintSwitch(autoImportToggle, autoImportOn);
      syncButtons();
      // 权威值可能与本地缓存不一致（换设备 / 另一标签页关闭）：同步缓存并通知外壳
      applyBackfillEnabled(on);
    })
    .catch(() => {
      // 后端不可达：保持本地缓存值，不挡设置页其它部分
    });
  return box;
}

function whisparrSection(): HTMLElement {
  const wrap = el("div", "ssd-set-whisparr-wrap");
  const title = sectionTitle("Whisparr");
  const box = settingBox();
  const row = settingRow(tc("推送质量档案", "Push quality profile"));
  row.row.dataset.setting = "whisparrProfile";
  const controlHost = el("div", "ssd-set-whisparr-ctl");
  row.control.appendChild(controlHost);
  const settingsRow = settingRow(tc("Whisparr 设置", "Whisparr settings"));
  settingsRow.row.dataset.setting = "whisparrSettings";
  let currentSettings: BackfillPushSettings | null = null;
  const settingsBtn = actionButton({
    label: tc("设置", "Settings"),
    icon: ICONS.settings,
    disabled: true,
    onClick: () => {
      if (currentSettings === null) return;
      openWhisparrSettingsDialog({
        settings: currentSettings,
        onSaved: () => void mount(),
      });
    },
  });
  settingsBtn.dataset.sbAction = "whisparr-settings";
  settingsRow.control.appendChild(settingsBtn);
  const errorLine = el("div", "ssd-set-whisparr-err");
  errorLine.hidden = true;
  box.append(row.row, settingsRow.row, errorLine);
  wrap.append(title, box);

  const mount = async (): Promise<void> => {
    let settings: BackfillPushSettings | null = null;
    let error = "";
    try {
      settings = await fetchBackfillSettings();
    } catch (cause) {
      error = describeError(cause);
    }
    currentSettings = settings;
    settingsBtn.disabled = settings === null;
    controlHost.replaceChildren();
    errorLine.hidden = true;
    if (error !== "") {
      errorLine.hidden = false;
      errorLine.textContent = tc("读取失败：", "Load failed: ") + error;
      const retry = actionButton({
        label: tc("重试", "Retry"),
        onClick: () => void mount(),
      });
      errorLine.appendChild(retry);
      return;
    }
    if (settings === null) return;
    if (settings.whisparrConfigured !== true) {
      currentSettings = null;
      settingsBtn.disabled = true;
      controlHost.appendChild(
        el(
          "span",
          "ssd-set-whisparr-empty",
          tc("未在插件页面配置", "Not configured on the plugin page"),
        ),
      );
      return;
    }

    // 旧版本把档案存在发现页本地偏好里：服务端为空时迁过去
    const legacy = String(readPagePrefs().whisparrProfile ?? "").trim();
    if (legacy !== "") {
      if (String(settings.whisparrProfile ?? "").trim() === "") {
        try {
          await saveBackfillSettings({ whisparrProfile: legacy });
          settings.whisparrProfile = legacy;
        } catch {
          // 迁移失败不丢本地值；下次打开再试
        }
      }
      if (String(settings.whisparrProfile ?? "").trim() === legacy) {
        writePagePrefs({ whisparrProfile: "" });
      }
    }

    const profiles = Array.isArray(settings.profiles) ? settings.profiles : [];
    const cur = String(settings.whisparrProfile ?? "");
    const choices: { value: string; label: string }[] = [
      { value: "", label: tc("自动（Any）", "Automatic (Any)") },
      ...profiles.map((p) => ({
        value: String(p.id ?? ""),
        label: String(p.name || "#" + String(p.id ?? "")),
      })),
    ];
    if (cur !== "" && !choices.some((c) => c.value === cur)) {
      choices.push({ value: cur, label: tc("已保存的档案 #", "Saved profile #") + cur });
    }
    const select = selectControl(
      choices,
      cur,
      (value) => {
        void saveBackfillSettings({ whisparrProfile: value })
          .then(() => {
            showToast({ text: tc("已保存", "Saved") });
          })
          .catch((cause: unknown) => {
            showToast({
              text: tc("保存失败：", "Save failed: ") + describeError(cause),
              duration: 7000,
            });
            void mount();
          });
      },
      tc("推送质量档案", "Push quality profile"),
    );
    controlHost.appendChild(select);
    if (String(settings.profilesError ?? "") !== "") {
      errorLine.hidden = false;
      errorLine.textContent =
        tc("档案读取失败：", "Profiles failed: ") + String(settings.profilesError);
      errorLine.appendChild(
        actionButton({
          label: tc("重试", "Retry"),
          onClick: () => void mount(),
        }),
      );
    }
  };
  void mount();
  return wrap;
}

const SELF_CHECK_TTL_MS = 60_000;
let selfCheckCache: { result: BackfillSelfTestResult; at: number } | null = null;
let selfCheckInFlight: Promise<BackfillSelfTestResult> | null = null;
let selfCheckEpoch = 0;
let refreshSelfCheck: (() => void) | null = null;

function clearSelfCheckCache(): void {
  selfCheckEpoch += 1;
  selfCheckCache = null;
  selfCheckInFlight = null;
}

function selfCheckState(item: CheckItem): "ok" | "bad" | "unknown" | "skip" {
  return item.state ?? (item.ok ? "ok" : "bad");
}

function loadBackfillSelfCheck(force = false): Promise<BackfillSelfTestResult> {
  if (!force && selfCheckCache !== null && Date.now() - selfCheckCache.at < SELF_CHECK_TTL_MS) {
    return Promise.resolve(selfCheckCache.result);
  }
  if (selfCheckInFlight !== null) return selfCheckInFlight;
  const epoch = selfCheckEpoch;
  const request = runBackfillSelfTest()
    .then((result) => {
      if (epoch === selfCheckEpoch) selfCheckCache = { result, at: Date.now() };
      return result;
    })
    .finally(() => {
      if (selfCheckInFlight === request) selfCheckInFlight = null;
    });
  selfCheckInFlight = request;
  return request;
}

function selfCheckRowNode(item: CheckItem): HTMLElement {
  const state = selfCheckState(item);
  const row = el("div", "ssd-self-row is-" + state);
  row.dataset.testKey = item.key;
  const pill = el(
    "span",
    "ssd-self-pill",
    state === "skip" ? "–" : state === "ok" ? "OK" : state === "unknown" ? "?" : "!",
  );
  const name = el("span", "ssd-self-name");
  name.textContent = item.label;
  const val = el("span", "ssd-self-val");
  const detail = el("span", "ssd-self-detail");
  detail.textContent = item.detail;
  val.appendChild(detail);
  if (item.hint !== "" && state !== "ok" && state !== "skip") {
    const tip = el("span", "ssd-self-hint");
    tip.textContent = " — " + item.hint;
    val.appendChild(tip);
  }
  row.append(pill, name, val);
  return row;
}

function selfCheckBox(): HTMLElement {
  const box = el("section", "ssd-set-self");
  box.setAttribute("aria-label", tc("自检", "Self-check"));

  const head = el("div", "ssd-set-self-head");
  const title = el("div", "ssd-set-self-title");
  const icon = el("span", "ssd-set-self-ico");
  icon.innerHTML = ICONS.check;
  const heading = el("h3", "ssd-set-self-h");
  heading.textContent = tc("自检", "Self-check");
  title.append(icon, heading);

  const tools = el("div", "ssd-set-self-tools");
  const status = el("span", "ssd-set-self-status is-wait");
  status.setAttribute("role", "status");
  status.textContent = tc("检测中…", "Checking…");
  let busy = false;
  let runSeq = 0;
  let runSelfCheck: (force?: boolean) => Promise<void> = async () => {};

  const run = actionButton({
    label: tc("重新检测", "Re-check"),
    icon: ICONS.refresh,
    onClick: () => {
      if (!busy) void runSelfCheck(true);
    },
  });
  run.classList.add("ssd-set-self-run");
  tools.append(status, run);
  head.append(title, tools);

  const note = el("div", "ssd-set-self-note");
  note.textContent = tc(
    "后端依赖与配置 · 检查补档配置、目录、索引器与下载器；未知项表示本机无法判断，不等于失败。",
    "Backend dependencies & config · checks for backfill config, folders, indexer and downloader; unknown means this machine cannot tell, not a failure.",
  );

  const out = el("div", "ssd-set-self-checks");
  out.replaceChildren(el("div", "ssd-set-self-empty is-wait", tc("加载中…", "Loading…")));
  box.append(head, note, out);

  const paint = (result: BackfillSelfTestResult): void => {
    const checks = Array.isArray(result.checks) ? result.checks : [];
    if (checks.length === 0) {
      status.className = "ssd-set-self-status is-bad";
      status.textContent = tc("没有结果", "No results");
      out.replaceChildren(
        el(
          "div",
          "ssd-set-self-empty is-bad",
          tc("自检没有返回任何项目", "Self-check returned no items"),
        ),
      );
      return;
    }
    const bad = checks.filter((item) => selfCheckState(item) === "bad").length;
    const unknown = checks.filter((item) => selfCheckState(item) === "unknown").length;
    if (bad > 0) {
      status.className = "ssd-set-self-status is-bad";
      status.textContent =
        tc(`${bad} 项需处理`, `${bad} need attention`) +
        (unknown > 0 ? tc(` · ${unknown} 项无法判断`, ` · ${unknown} unknown`) : "");
    } else if (unknown > 0) {
      status.className = "ssd-set-self-status is-unknown";
      status.textContent = tc(`通过（${unknown} 项无法判断）`, `Passed (${unknown} unknown)`);
    } else {
      status.className = "ssd-set-self-status is-ok";
      status.textContent = tc("全部通过", "All passed");
    }
    out.replaceChildren(...checks.map(selfCheckRowNode));
  };

  runSelfCheck = async (force = false): Promise<void> => {
    if (busy && !force) return;
    const seq = ++runSeq;
    busy = true;
    run.disabled = true;
    if (force || out.querySelector(".ssd-self-row") === null) {
      status.className = "ssd-set-self-status is-wait";
      status.textContent = tc("检测中…", "Checking…");
      out.replaceChildren(el("div", "ssd-set-self-empty is-wait", tc("加载中…", "Loading…")));
    }
    try {
      const result = await loadBackfillSelfCheck(force);
      if (seq !== runSeq) return;
      paint(result);
    } catch (error) {
      if (seq !== runSeq) return;
      status.className = "ssd-set-self-status is-bad";
      status.textContent = tc("检测失败", "Check failed");
      const err = el("div", "ssd-set-self-empty is-bad");
      err.textContent = tc("自检失败：", "Self-check failed: ") + describeError(error);
      out.replaceChildren(err);
    } finally {
      if (seq === runSeq) {
        busy = false;
        run.disabled = false;
      }
    }
  };

  refreshSelfCheck = () => {
    clearSelfCheckCache();
    void runSelfCheck(true);
  };
  void runSelfCheck(false);
  return box;
}

function footSection(ctx: ViewContext): HTMLElement {
  const foot = el("div", "ssd-set-foot");
  const button = actionButton({
    label: tc("初始化插件", "Reset plugin"),
    onClick: () => openInitConfirm(ctx),
    danger: true,
  });
  foot.appendChild(button);
  return foot;
}

function openInitConfirm(ctx: ViewContext): void {
  const body = el("div", "ssd-dlg");
  const title = el("div", "ssd-dlg-title", tc("初始化插件？", "Reset the plugin?"));
  const text = el("div", "ssd-dlg-hint");
  text.textContent = tc(
    "会删除本机全部 SSD:* 偏好与两个浏览器库，并删除服务端的关注 / 忽略 / 性别 / 已读 / 设置五份 meta 与整棵镜像目录。此操作不可撤销。",
    "This deletes all local SSD:* preferences and both browser databases, plus the five server metas (follow / ignore / gender / read / prefs) and the whole mirror directory. This cannot be undone.",
  );
  body.append(title, text);

  const acts = el("div", "ssd-dlg-acts");
  const ok = el("button", "ssd-dp-btn primary ssd-dp-btn-danger");
  ok.type = "button";
  ok.textContent = tc("初始化", "Reset");
  const cancel = el("button", "ssd-dp-btn ghost");
  cancel.type = "button";
  cancel.textContent = tc("取消", "Cancel");
  acts.append(ok, cancel);
  body.appendChild(acts);

  const dialog = openDialog({
    label: tc("初始化插件", "Reset plugin"),
    body,
    className: "ssd-modal-sm",
  });
  cancel.addEventListener("click", () => dialog.close());
  ok.addEventListener("click", () => {
    ok.disabled = true;
    cancel.disabled = true;
    ok.textContent = tc("初始化中…", "Resetting…");
    void ctx
      .onInitPlugin()
      .then(() => {
        dialog.close();
      })
      .catch((error) => {
        ok.disabled = false;
        cancel.disabled = false;
        ok.textContent = tc("初始化", "Reset");
        showToast({
          text: tc("初始化失败：", "Reset failed: ") + describeError(error),
          duration: 8000,
        });
      });
  });
}

/** 设置页性别偏好模块：保存/失败时就地替换这一块，不整页重绘其他模块。 */
export function renderSettingsGenderModule(ctx: ViewContext): HTMLElement {
  return genderBox(ctx);
}

/** 设置页「界面」模块容器：只重置布局时由外壳就地替换这一块，不整页重绘其他模块。 */
export function renderSettingsUiModule(ctx: ViewContext): HTMLElement {
  const uiBox = settingBox("ssd-set-ui-module");
  wideLayoutRow(ctx, uiBox);
  capsModule(ctx, uiBox);
  overviewModule(ctx, uiBox);
  badgeBox(ctx, uiBox);
  return uiBox;
}

export function renderSettingsView(ctx: ViewContext): HTMLElement {
  closeSettingSelect();
  const wrap = el("div", "ssd-set");
  // 顶部三段摘要（原版同样不带小标题）：已忽略 / 性别偏好 / 入库默认字段
  wrap.appendChild(ignoredBox(ctx));
  wrap.appendChild(genderBox(ctx));
  wrap.appendChild(importBox(ctx));

  wrap.appendChild(sectionTitle(tc("通用", "General")));
  const general = settingBox();
  appendSourceRow(general, ctx);
  appendMirrorRows(general, ctx);
  appendLookbackRows(general, ctx);
  appendGeneralRows(general, ctx);
  wrap.appendChild(general);

  wrap.appendChild(sectionTitle(tc("筛选", "Filters")));
  wrap.appendChild(filterBox(ctx));

  wrap.appendChild(sectionTitle(tc("界面", "Interface")));
  wrap.appendChild(renderSettingsUiModule(ctx));

  wrap.appendChild(sectionTitle(tc("预告和剧照", "Trailers & screenshots")));
  wrap.appendChild(mediaSection());

  wrap.appendChild(sectionTitle(tc("补档", "Backfill")));
  wrap.appendChild(backfillModule());
  wrap.appendChild(whisparrSection());

  wrap.appendChild(sectionTitle(tc("网络状态", "Network status")));
  const currentSource =
    ctx.settings.sources.find((source) => source.host === ctx.settings.host) ??
    ctx.settings.sources[0];
  wrap.appendChild(networkStatusBox({ endpoint: currentSource?.endpoint ?? "" }));

  wrap.appendChild(selfCheckBox());

  wrap.appendChild(footSection(ctx));
  return wrap;
}
