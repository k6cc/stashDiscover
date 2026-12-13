/**
 * 设置页：分组顺序固定为
 * 总览 / 通用 / 查询源 / 本地镜像 / 回看窗口 / 入库默认字段 / 已忽略管理 / 角标与上限。
 *
 * 所有写入都通过外壳的 `onSettings`（或入库偏好自己保存），写完后不刷新页面即可生效。
 */

import { describeError } from "../../core/errors";
import { tc } from "../../core/i18n";
import type { OverviewModule } from "../../domain/datasets";
import {
  type BadgePos,
  type Caps,
  moveOverviewPair,
  setOverviewMerge,
} from "../../domain/settings-prefs";
import {
  type ImportTriState,
  readSceneImportPrefs,
  type SceneImportPrefs,
  writeSceneImportPrefs,
} from "../../store/import-prefs";
import { openDialog } from "../dialogs/base";
import { el } from "../dom";
import { ICONS } from "../icons";
import { showToast } from "../toast";
import type { ViewContext } from "../views/context";
import {
  actionButton,
  confirmButton,
  hint,
  numberSelect,
  sectionTitle,
  selectControl,
  settingBox,
  settingRow,
  switchToggle,
} from "./common";
import { openLookbackDialog } from "./lookback-dialog";

const MODULE_META: Record<OverviewModule, { zh: string; en: string; icon: string }> = {
  actors: { zh: "有新发布的演员", en: "Performers with releases", icon: ICONS.follow },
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
    zh: "工作室列表单个工作室场景数",
    en: "Studio-list scenes per studio",
  },
];

function overviewSection(ctx: ViewContext): HTMLElement[] {
  const out: HTMLElement[] = [sectionTitle(tc("总览", "Overview"))];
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
    const row = settingRow(label, "ssd-set-mod");
    row.row.dataset.mod = id;
    row.name.innerHTML = "";
    const icon = el("span", "ssd-set-modico", meta.icon);
    row.name.append(icon, document.createTextNode(label));
    const on = isPair
      ? layout.enabled.trending !== false && layout.enabled.preview !== false
      : layout.enabled[id] !== false;
    row.setOff(!on);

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

    row.control.append(
      switchToggle(
        on,
        (next) => {
          const enabled = isPair
            ? { ...layout.enabled, trending: next, preview: next }
            : { ...layout.enabled, [id]: next };
          ctx.onSettings({ overview: { ...layout, order: layout.order.slice(), enabled } });
        },
        label,
      ),
      up,
      down,
    );
    box.appendChild(row.row);
  });

  box.appendChild(
    hint(
      tc(
        "关闭的模块不参与总览渲染；顺序按这里的上下移动。",
        "Disabled modules are hidden; order follows the arrows.",
      ),
    ),
  );
  out.push(box);
  return out;
}

function move(ctx: ViewContext, id: OverviewModule, delta: number) {
  const layout = ctx.settings.overview;
  const order = layout.order.slice();
  const index = order.indexOf(id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= order.length) return layout;
  order.splice(index, 1);
  order.splice(target, 0, id);
  return { ...layout, order, enabled: { ...layout.enabled } };
}

function generalSection(ctx: ViewContext): HTMLElement[] {
  const out: HTMLElement[] = [sectionTitle(tc("通用", "General"))];
  const box = settingBox();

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
        "预告关闭时：不计未读 / 角标 / 红框，列表照常显示；关闭提醒只影响角标，已读记录照常写。",
        "Previews off: excluded from unread, badge and highlight, still listed. Alerts off: badge only; read marks still save.",
      ),
    ),
  );
  out.push(box);
  return out;
}

function sourceSection(ctx: ViewContext): HTMLElement[] {
  const out: HTMLElement[] = [sectionTitle(tc("查询源", "Data source"))];
  const box = settingBox();
  const row = settingRow(tc("当前源", "Current source"));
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
        ctx.settings.sources.map((source) => ({ value: source.endpoint, label: source.name })),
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
  box.appendChild(
    hint(
      tc(
        "与工具栏的源下拉是同一个值；切源只换这一轮的数据，不改设置里的源。",
        "Same value as the toolbar source picker; switching only changes this round's data.",
      ),
    ),
  );
  out.push(box);
  return out;
}

function mirrorSection(ctx: ViewContext): HTMLElement[] {
  const out: HTMLElement[] = [sectionTitle(tc("本地镜像", "Local mirror"))];
  const box = settingBox();
  const row = settingRow(tc("镜像占用", "Mirror usage"));
  const info = el("span", "ssd-set-mirrorinfo", tc("读取中…", "Loading…"));
  row.control.appendChild(info);

  const rebuild = confirmButton({
    label: tc("重建本源镜像", "Rebuild mirror"),
    armLabel: tc("确认重建？", "Confirm?"),
    busyLabel: tc("重建中…", "Rebuilding…"),
    icon: ICONS.rebuild,
    danger: true,
    title: tc(
      "清掉服务端这份源的镜像，再回源站整份重取；本机块在成功前不动",
      "Drop the server mirror for this source and refetch everything; local blocks stay until it succeeds",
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
        "平时只补变化的块。清过浏览器数据或换设备，是把服务端那份整份读回本地（不查源站）。",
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
  out.push(box);
  return out;
}

function lookbackSection(ctx: ViewContext): HTMLElement[] {
  const out: HTMLElement[] = [sectionTitle(tc("回看窗口", "Lookback"))];
  const box = settingBox();
  const row = settingRow(tc("回看窗口（天）", "Lookback window (days)"));
  const button = el("button", "ssd-set-valbtn");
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
        "0 = 不限。只影响发现页；演员 / 工作室「发现」tab 的窗口在插件设置里。",
        "0 = unlimited. Discover page only; the performer/studio Discover tabs use the plugin settings.",
      ),
    ),
  );
  out.push(box);
  return out;
}

function saveImport(patch: Partial<SceneImportPrefs>): void {
  if (writeSceneImportPrefs(patch)) return;
  showToast({
    text: tc("保存失败：本地存储已满", "Could not save: local storage is full"),
    duration: 7000,
  });
}

function importDialogRow(label: string, control: HTMLElement): HTMLElement {
  const row = settingRow(label);
  row.control.appendChild(control);
  return row.row;
}

function openSceneDefaults(): void {
  const prefs = readSceneImportPrefs();
  const body = el("div", "ssd-set-dialog");
  const title = el("h3", "ssd-modal-title");
  title.textContent = tc("场景入库默认字段", "Default scene import fields");
  body.appendChild(title);

  const box = settingBox();
  const bools: [keyof SceneImportPrefs, string][] = [
    ["code", tc("番号", "Code")],
    ["title", tc("标题", "Title")],
    ["date", tc("日期", "Date")],
    ["details", tc("简介", "Synopsis")],
    ["director", tc("导演", "Director")],
    ["urlsWeb", tc("网页链接", "Web URL")],
    ["urlsSrc", tc("源站链接", "Source URLs")],
    ["cover", tc("封面", "Cover")],
  ];
  for (const [key, label] of bools) {
    box.appendChild(
      importDialogRow(
        label,
        switchToggle(prefs[key] === true, (on) => saveImport({ [key]: on }), label),
      ),
    );
  }
  const tri = (label: string, key: "tags" | "studio"): HTMLElement =>
    importDialogRow(
      label,
      selectControl(
        [
          ["all", tc("全写（含新建）", "Write all (create new)")],
          ["existing", tc("只关联已有", "Link existing only")],
          ["none", tc("不写", "None")],
        ].map(([value, text]) => ({ value: String(value), label: String(text) })),
        prefs[key],
        (value) => saveImport({ [key]: value as ImportTriState }),
        label,
      ),
    );
  box.appendChild(tri(tc("标签", "Tags"), "tags"));
  box.appendChild(tri(tc("工作室", "Studio"), "studio"));
  body.appendChild(box);

  const sub = el("p", "ssd-set-hint");
  sub.textContent = tc(
    "演员默认策略在「演员」里单独保存。",
    "Performer defaults are saved separately under Performers.",
  );
  body.appendChild(sub);

  const close = actionButton({ label: tc("完成", "Done"), onClick: () => dialog.close() });
  const acts = el("div", "ssd-set-acts");
  acts.appendChild(close);
  body.appendChild(acts);
  const dialog = openDialog({
    label: tc("场景入库默认字段", "Default scene import fields"),
    body,
    className: "ssd-set-dialog-box",
  });
}

function openActorDefaults(): void {
  const prefs = readSceneImportPrefs();
  const body = el("div", "ssd-set-dialog");
  const title = el("h3", "ssd-modal-title");
  title.textContent = tc("演员入库默认策略", "Default performer import policy");
  const sub = el("p", "ssd-set-hint");
  sub.textContent = tc(
    "只决定入库时怎么写演员：全写会新建缺失档案；只关联已有不新建；不写则只入库场景。",
    "Controls how performers are written: write all creates missing records, link existing never creates, none only imports the scene.",
  );
  const box = settingBox();
  box.appendChild(
    importDialogRow(
      tc("演员", "Performers"),
      selectControl(
        [
          ["all", tc("全写（含新建）", "Write all (create new)")],
          ["existing", tc("只关联已有", "Link existing only")],
          ["none", tc("不写演员", "No performers")],
        ].map(([value, text]) => ({ value: String(value), label: String(text) })),
        prefs.performers,
        (value) => saveImport({ performers: value as ImportTriState }),
        tc("演员入库默认策略", "Default performer import policy"),
      ),
    ),
  );
  body.append(title, sub, box);
  const acts = el("div", "ssd-set-acts");
  acts.appendChild(actionButton({ label: tc("完成", "Done"), onClick: () => dialog.close() }));
  body.appendChild(acts);
  const dialog = openDialog({
    label: tc("演员入库默认策略", "Default performer import policy"),
    body,
    className: "ssd-set-dialog-box",
  });
}

function importSection(): HTMLElement[] {
  const out: HTMLElement[] = [sectionTitle(tc("入库默认字段", "Default import fields"))];
  const box = settingBox();
  const row = settingRow(tc("默认字段", "Default fields"));
  row.control.append(
    actionButton({
      label: tc("场景", "Scenes"),
      icon: ICONS.film,
      onClick: openSceneDefaults,
    }),
    actionButton({
      label: tc("演员", "Performers"),
      icon: ICONS.person,
      onClick: openActorDefaults,
    }),
  );
  box.appendChild(row.row);
  box.appendChild(
    hint(
      tc(
        "场景字段与演员策略分别保存；入库弹窗里的临时改动不回写默认。",
        "Scene fields and performer policy save separately; temporary changes in the import dialog don't write back.",
      ),
    ),
  );
  out.push(box);
  return out;
}

function ignoredSection(ctx: ViewContext): HTMLElement[] {
  const out: HTMLElement[] = [sectionTitle(tc("已忽略管理", "Ignored items"))];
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
      onClick: () => ctx.onOpenIgnored(),
    }),
  );
  box.appendChild(row.row);
  out.push(box);
  return out;
}

function badgeCapsSection(ctx: ViewContext): HTMLElement[] {
  const out: HTMLElement[] = [sectionTitle(tc("角标与上限", "Badges and limits"))];
  const box = settingBox();
  const badge = settingRow(tc("默认角标位置", "Default badge position"));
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
  box.appendChild(
    hint(
      tc(
        "上限只作用于总览、最新与工作室列表；钻取页仍显示全部。",
        "Limits apply to Overview, Latest and the studio list; drill-down pages show everything.",
      ),
    ),
  );
  out.push(box);
  return out;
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
    "会删除本机全部 SSD:* 偏好与两个浏览器库，并删除服务端的关注 / 忽略 / 性别 / 已读 / 设置五份 meta 与整棵镜像目录。完成后停在设置页，不会发起源站查询。",
    "This deletes all local SSD:* preferences and both browser databases, plus the five server metas (follow / ignore / gender / read / prefs) and the whole mirror directory. It reloads on Settings and makes no source queries.",
  );
  body.append(title, text);

  const acts = el("div", "ssd-dlg-acts");
  const ok = el("button", "ssd-dp-btn primary");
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
    className: "ssd-modal-sm ssd-set-dialog-box",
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

export function renderSettingsView(ctx: ViewContext): HTMLElement {
  const wrap = el("div", "ssd-set");
  for (const node of overviewSection(ctx)) wrap.appendChild(node);
  for (const node of generalSection(ctx)) wrap.appendChild(node);
  for (const node of sourceSection(ctx)) wrap.appendChild(node);
  for (const node of mirrorSection(ctx)) wrap.appendChild(node);
  for (const node of lookbackSection(ctx)) wrap.appendChild(node);
  for (const node of importSection()) wrap.appendChild(node);
  for (const node of ignoredSection(ctx)) wrap.appendChild(node);
  for (const node of badgeCapsSection(ctx)) wrap.appendChild(node);
  wrap.appendChild(footSection(ctx));
  return wrap;
}
