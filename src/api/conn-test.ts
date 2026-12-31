/**
 * 设置页「连接测试」：一次全测，逐项回报（原版 `do_test` 同口径）。
 *
 * 配置项里 Jackett / 下载器 / 入库路径 / Whisparr / Trailer Proxy 由插件后端测
 * （后端能直连这些内网服务），stash-box 由前端直连 Stash 读配置 ——
 * 浏览器本来就直连 Stash，不必为它多开一条后端 GQL 通道。
 * 三态：`ok` ✓ / `bad` ✗ / `skip` –（可选集成没配）/ `unknown` ?（无法从本机判断）。
 */
import type { Settings } from "../core/settings";
import { tc } from "../core/i18n";
import { runPluginOp } from "./plugin-op";
import { gql } from "./stash";

export type CheckState = "ok" | "bad" | "skip" | "unknown";

export interface CheckItem {
  key: string;
  label: string;
  ok: boolean;
  state?: CheckState;
  detail: string;
  hint: string;
}

interface StashBoxRow {
  name?: string | null;
  endpoint?: string | null;
  api_key?: string | null;
}

interface StashIdRow {
  endpoint?: string | null;
  stash_id?: string | null;
}

const boxFailure = (detail: string, hint = ""): CheckItem[] => [
  { key: "stashbox", label: "stash-box", ok: false, detail, hint },
];

/** 源站主机名（原版 `_host_of`：去掉协议与 `/graphql`）——box 没起名字时的 label */
function hostOf(endpoint: string): string {
  const trimmed = endpoint.trim().replace(/\/+$/, "").toLowerCase();
  const withoutScheme = trimmed.split("://").slice(-1)[0] ?? trimmed;
  return withoutScheme.endsWith("/graphql")
    ? withoutScheme.slice(0, -"/graphql".length)
    : withoutScheme;
}

/**
 * stash-box 一项（原版 `_test_stashboxes`）：**不发任何 stash-box 请求**，
 * 只读 Stash 自己的配置与本地演员的 `stash_ids`，判「有 API Key 且本地有演员带
 * 这个 box 的 ID」—— 后者才是「这个源在发现页上看不看得到数据」的真实前提。
 */
export async function stashBoxChecks(): Promise<CheckItem[]> {
  let boxes: StashBoxRow[] = [];
  try {
    const data = await gql<{
      configuration?: { general?: { stashBoxes?: StashBoxRow[] | null } | null } | null;
    }>("{configuration{general{stashBoxes{name endpoint api_key}}}}");
    boxes = data.configuration?.general?.stashBoxes ?? [];
  } catch (error) {
    return boxFailure(
      tc("读取 Stash 配置失败：", "Could not read the Stash configuration: ") +
        String((error as Error)?.message ?? error),
    );
  }
  if (boxes.length === 0) {
    return boxFailure(
      tc("Stash 里没有配置 stash-box", "No stash-box is configured in Stash"),
      tc(
        "设置 → 元数据提供者 → stash-box 添加并认证",
        "Settings → Metadata Providers → add and authenticate a stash-box",
      ),
    );
  }

  // 本地演员的 stash_id 一次查完，避免每个 box 查一遍
  const counts = new Map<string, number>();
  try {
    const data = await gql<{
      findPerformers?: { performers?: { stash_ids?: StashIdRow[] | null }[] | null } | null;
    }>("{findPerformers(filter:{per_page:-1}){performers{stash_ids{endpoint stash_id}}}}");
    for (const performer of data.findPerformers?.performers ?? []) {
      for (const id of performer.stash_ids ?? []) {
        const endpoint = String(id.endpoint ?? "").toLowerCase();
        if (endpoint === "") continue;
        counts.set(endpoint, (counts.get(endpoint) ?? 0) + 1);
      }
    }
  } catch (error) {
    return boxFailure(
      tc("统计本地演员失败：", "Could not count local performers: ") +
        String((error as Error)?.message ?? error),
    );
  }

  return boxes.map((box) => {
    const endpoint = String(box.endpoint ?? "").toLowerCase();
    const linked = counts.get(endpoint) ?? 0;
    const hasKey = String(box.api_key ?? "").trim() !== "";
    const keyState = hasKey
      ? tc("已配置 Key", "API key set")
      : tc("缺少 API Key", "API key missing");
    const countPart = tc(
      "本地 " + linked + " 位演员带该 box 的 ID",
      linked + " performers in your library carry this box's ID",
    );
    return {
      key: "stashbox:" + endpoint,
      label: String(box.name ?? "") || hostOf(endpoint),
      ok: hasKey && linked > 0,
      detail: keyState + " · " + countPart,
      hint:
        linked > 0
          ? ""
          : tc(
              "本地还没有演员链接到这个 box，发现页会看不到它的数据",
              "No performer in your library is linked to this box yet, so the Discover page won't see its data",
            ),
    };
  });
}

/** 下载器 / Whisparr / Jackett / Trailer Proxy（后端）+ 每个 stash-box（前端）拼成一张表。 */
export async function connectionTest(settings: Settings): Promise<CheckItem[]> {
  const backend = await runPluginOp<{ items?: CheckItem[] | null }>({
    mode: "test",
    indexerUrl: settings.indexerUrl,
    indexerApiKey: settings.indexerApiKey,
    downloaderType: settings.downloaderType,
    downloaderUrl: settings.downloaderUrl,
    downloaderUsername: settings.downloaderUsername,
    downloaderPassword: settings.downloaderPassword,
    savePath: settings.savePath,
    stashPath: settings.stashPath,
    pathProbe: settings.pathProbe,
    whisparrUrl: settings.whisparrUrl,
    whisparrApiKey: settings.whisparrApiKey,
    trailerProxy: settings.trailerProxy,
  });
  const items = [...(backend.items ?? []), ...(await stashBoxChecks())];
  return items;
}
