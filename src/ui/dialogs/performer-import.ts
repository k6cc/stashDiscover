/**
 * 演员入库预览（原版 `openPerformerImportDialog`）：源字段勾选 → 新建 / 关联。
 *
 * 判定复用 `domain/import-actor-policy`：同源编号 → 已在库；唯一同名 / 唯一别名 →
 * 关联已有（只补空字段）；重名 → 提示将新建。写入体拼装在 `domain/performer-import`。
 */
import { sameBoxEndpoint } from "../../core/endpoints";
import { tc } from "../../core/i18n";
import type { SourcePerformerDetail } from "../../api/box";
import {
  findPerformerFull,
  localPerformerRows,
  performerCreate,
  performerUpdate,
} from "../../api/stash";
import { planPerformers, type PerformerHow } from "../../domain/import-actor-policy";
import {
  buildPerformerCreateInput,
  buildPerformerUpdateInput,
  performerFieldText,
  performerFieldValues,
  performerHasValue,
  performerImageFieldText,
  type PerformerFieldKey,
} from "../../domain/performer-import";
import {
  PERFORMER_IMPORT_KEYS,
  readPerformerImportPrefs,
  type PerformerImportPrefs,
} from "../../store/import-prefs";
import { el } from "../dom";
import { MODAL_X_ICON } from "../icons";
import { bindBackClose } from "./back-stack";
import { acquireModalScrollLock } from "./scroll-lock";
import { brandName, row, type RowHandle } from "./import-confirm";

const FIELD_LABELS: Record<PerformerFieldKey, [string, string]> = {
  gender: ["性别", "Gender"],
  birthdate: ["生日", "Birthdate"],
  death_date: ["逝世", "Death date"],
  country: ["国籍", "Country"],
  ethnicity: ["族裔", "Ethnicity"],
  hair_color: ["发色", "Hair"],
  eye_color: ["瞳色", "Eyes"],
  height_cm: ["身高", "Height"],
  measurements: ["三围", "Measurements"],
  career_length: ["从业期", "Career"],
  tattoos: ["纹身", "Tattoos"],
  piercings: ["穿孔", "Piercings"],
  aliases: ["别名", "Aliases"],
  urls: ["链接", "Links"],
};

const FIELD_ORDER: PerformerFieldKey[] = [
  "gender",
  "birthdate",
  "death_date",
  "country",
  "ethnicity",
  "hair_color",
  "eye_color",
  "height_cm",
  "measurements",
  "career_length",
  "tattoos",
  "piercings",
  "aliases",
  "urls",
];

export interface PerformerImportOptions {
  endpoint: string;
  stashId: string;
  name: string;
  image: string;
  /** 当前选用头像在来源头像列表中的下标（0 基）与总张数；弹窗查看器翻页后回传 */
  imageIndex?: number;
  imageCount?: number;
  /** 详情可能已在弹窗里拉过（命中缓存时零请求）；失败返回 null 时退成最小档案 */
  loadDetail: () => Promise<SourcePerformerDetail | null>;
  onDone: (id: string, mode: "create" | "link" | "exists") => void;
}

function mergeStashIds(
  existing: readonly { endpoint: string; stashId: string }[],
  endpoint: string,
  stashId: string,
): { endpoint: string; stash_id: string }[] {
  const canonical = endpoint.trim();
  const out: { endpoint: string; stash_id: string }[] = [];
  let replaced = false;
  for (const link of existing) {
    if (sameBoxEndpoint(link.endpoint, canonical)) {
      if (!replaced) out.push({ endpoint: canonical, stash_id: stashId });
      replaced = true;
    } else {
      out.push({ endpoint: link.endpoint, stash_id: link.stashId });
    }
  }
  if (!replaced) out.push({ endpoint: canonical, stash_id: stashId });
  return out;
}

function shortId(id: string): string {
  return id.length > 10 ? id.slice(0, 8) + "…" : id;
}

export function openPerformerImport(options: PerformerImportOptions): void {
  const { endpoint, stashId } = options;
  const prefs: PerformerImportPrefs = readPerformerImportPrefs();

  const overlay = el("div", "ssd-imp-overlay");
  const panel = el("div", "ssd-imp ssd-imp-sm");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-modal", "true");
  panel.setAttribute("aria-label", tc("演员入库预览", "Performer import"));

  const head = el("div", "ssd-imp-head");
  const title = el("div", "ssd-imp-title", tc("演员入库预览", "Performer import"));
  const sub = el("div", "ssd-imp-sub");
  sub.textContent = brandName(endpoint) + " · " + (options.name || shortId(stashId));
  const closeButton = el("button", "ssd-imp-close", MODAL_X_ICON);
  closeButton.type = "button";
  closeButton.title = tc("关闭", "Close");
  closeButton.setAttribute("aria-label", tc("关闭", "Close"));
  head.append(title, sub, closeButton);

  const body = el("div", "ssd-imp-body");
  const foot = el("div", "ssd-imp-foot");
  panel.append(head, body, foot);
  overlay.appendChild(panel);

  const error = el("div", "ssd-imp-err");
  const cancel = el("button", "ssd-dp-btn ghost");
  cancel.type = "button";
  cancel.textContent = tc("取消", "Cancel");
  const ok = el("button", "ssd-dp-btn primary");
  ok.type = "button";
  ok.textContent = tc("确认入库", "Add to library");
  ok.disabled = true;
  foot.append(error, cancel, ok);

  let closed = false;
  let releaseHistory: (() => void) | null = null;
  const releaseScrollLock = acquireModalScrollLock();
  function close(): void {
    if (closed) return;
    closed = true;
    releaseHistory?.();
    releaseHistory = null;
    window.removeEventListener("keydown", onKeyDown, true);
    overlay.remove();
    releaseScrollLock();
  }
  function onKeyDown(event: KeyboardEvent): void {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }
  overlay.addEventListener("pointerdown", (event) => {
    if (event.target === overlay) close();
  });
  closeButton.addEventListener("click", close);
  cancel.addEventListener("click", close);
  window.addEventListener("keydown", onKeyDown, true);
  document.body.appendChild(overlay);
  releaseHistory = bindBackClose(close);

  const loading = el(
    "div",
    "ssd-imp-note",
    tc("正在从源上读取字段…", "Reading fields from the source…"),
  );
  body.appendChild(loading);

  void options
    .loadDetail()
    .catch(() => null)
    .then(async (detail) => {
      if (closed) return;
      const sourceName = (detail?.name || options.name || "").trim();
      const values = performerFieldValues(detail ?? { name: sourceName });
      const detailImageUrls: string[] = [];
      for (const image of detail?.images ?? []) {
        if (image.url !== "" && !detailImageUrls.includes(image.url))
          detailImageUrls.push(image.url);
      }
      const avatar = options.image || detailImageUrls[0] || "";
      const avatarCount = options.imageCount ?? detailImageUrls.length;
      const foundIndex = detailImageUrls.indexOf(avatar);
      const avatarIndex = options.imageIndex ?? (foundIndex >= 0 ? foundIndex : 0);

      let localRows: Awaited<ReturnType<typeof localPerformerRows>>;
      try {
        localRows = await localPerformerRows();
      } catch {
        localRows = [];
      }
      if (closed) return;
      const plan = planPerformers(
        endpoint,
        [{ id: stashId, name: sourceName, aliases: detail?.aliases ?? [] }],
        localRows,
        "all",
      )[0];
      const how: PerformerHow = plan?.how ?? "new";
      const localId = plan?.localId ?? null;
      const localName = localRows.find((record) => record.id === localId)?.name ?? sourceName;

      body.replaceChildren();
      const state = el("div", "ssd-imp-state");
      if (how === "id") {
        state.classList.add("is-ok");
        state.textContent = tc(
          "已在库中：「" + localName + "」，无需重复入库",
          "Already in library: " + localName,
        );
      } else if (how === "name" || how === "alias") {
        state.classList.add("is-link");
        state.textContent = tc(
          "将关联到本地已有档案「" + localName + "」：只补源编号与空字段，本地已有值不覆盖",
          "Will link to the existing record “" +
            localName +
            "”: adds the source ID and fills blank fields only",
        );
      } else if (how === "ambiguous") {
        state.textContent = tc(
          "库里有重名，无法确认是否同一人，将新建一条（可事后合并）",
          "Same-name records exist but cannot be confirmed — a new record will be created",
        );
      }
      if (state.textContent !== "") body.appendChild(state);

      if (how === "id") {
        ok.remove();
        cancel.textContent = tc("关闭", "Close");
        if (localId !== null) options.onDone(localId, "exists");
        return;
      }

      // 必要行：名字（主页）+ 源编号（次行）
      const required = el("div", "ssd-imp-req");
      const nameId = el("div", "ssd-imp-nameid");
      const main = el("div", "ssd-imp-nameid-main");
      main.textContent = sourceName || tc("未知演员", "Unknown");
      const idLine = el("div", "ssd-imp-nameid-sub");
      idLine.textContent = brandName(endpoint) + " : " + stashId;
      nameId.append(main, idLine);
      required.appendChild(row({ label: tc("名字", "Name"), node: nameId, locked: true }).row);
      body.appendChild(required);

      const list = el("div", "ssd-imp-list");
      body.appendChild(list);
      const handles = new Map<PerformerFieldKey | "image", RowHandle>();
      let shown = 0;
      for (const key of FIELD_ORDER) {
        const value = values[key];
        if (value === undefined || !performerHasValue(value)) continue;
        shown += 1;
        const [zh, en] = FIELD_LABELS[key];
        const handle = row({
          label: tc(zh, en),
          checked: prefs[key],
          value: performerFieldText(key, value),
        });
        handles.set(key, handle);
        list.appendChild(handle.row);
      }
      if (avatar !== "") {
        shown += 1;
        const handle = row({
          label: tc("头像", "Image"),
          checked: prefs.image,
          value: performerImageFieldText(avatar, avatarIndex, avatarCount),
        });
        handles.set("image", handle);
        list.appendChild(handle.row);
      }
      if (shown === 0) {
        list.appendChild(
          el(
            "div",
            "ssd-imp-note",
            tc(
              "源上除名字外没有可写字段（TPDB 常见）",
              "The source has no writable fields besides the name (common on TPDB)",
            ),
          ),
        );
      }

      ok.disabled = false;
      let busy = false;
      ok.addEventListener("click", () => {
        if (busy) return;
        busy = true;
        ok.disabled = true;
        cancel.disabled = true;
        error.textContent = "";
        ok.textContent = tc("写入中…", "Writing…");

        const picked: Partial<Record<PerformerFieldKey | "image", boolean>> = {};
        for (const key of PERFORMER_IMPORT_KEYS) {
          picked[key] = handles.get(key)?.checked ?? false;
        }

        const link = (how === "name" || how === "alias") && localId !== null;
        const work = link
          ? (async () => {
              const local = await findPerformerFull(localId);
              if (local === null) throw new Error(tc("读不到本地档案", "Local record not found"));
              return performerUpdate({
                id: localId,
                // performerUpdate 的 stash_ids 是整体替换 → 必须合并
                stash_ids: mergeStashIds(local.stashIds, endpoint, stashId),
                ...buildPerformerUpdateInput(local, values, picked, { image: avatar }),
              });
            })()
          : createWithFallback(
              buildPerformerCreateInput(values, picked, {
                endpoint,
                stashId,
                name: sourceName,
                image: avatar,
              }),
            );

        work
          .then((id) => {
            close();
            options.onDone(id, link ? "link" : "create");
          })
          .catch((cause: unknown) => {
            busy = false;
            ok.disabled = false;
            cancel.disabled = false;
            ok.textContent = tc("确认入库", "Add to library");
            const message = cause instanceof Error ? cause.message : String(cause);
            error.textContent = tc("入库失败：", "Import failed: ") + message;
          });
      });
    });

  /** 头像直链可能被 Stash 拉不下来：先带图，失败再退成无图建档 */
  async function createWithFallback(input: Record<string, unknown>): Promise<string> {
    try {
      return await performerCreate(input);
    } catch (error) {
      if (input.image === undefined) throw error;
      const retry = { ...input };
      delete retry.image;
      return performerCreate(retry);
    }
  }
}
