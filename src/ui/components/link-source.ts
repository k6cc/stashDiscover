import { tc } from "../../core/i18n";
import type { SceneItem } from "../../domain/scene";

/** 给按标题认领的本地副本补当前源编号前，用浏览器原生确认框确认 */
export function confirmLinkSourceId(item: SceneItem, boxLabel: string): boolean {
  const source = boxLabel || item.sourceName || "stash-box";
  return window.confirm(
    tc(
      "把 " + source + " 的编号关联到库里这部片？",
      "Link this scene to the library copy with the " + source + " ID?",
    ),
  );
}
