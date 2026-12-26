/**
 * 轻量探测浏览器 ↔ Stash 服务端通信延迟。
 *
 * 只发最小 GraphQL 查询，不触碰源站，也不走 runPluginOperation 的长操作；
 * 用来把「本地服务端链路慢」与「源站回源慢」分开排查。
 */
import { gql } from "./stash";

export const SERVER_PING_TIMEOUT_MS = 5_000;

export interface ServerPingResult {
  ms: number;
  ok: boolean;
  at: number;
}

type SendPing = () => Promise<unknown>;

const defaultPerfNow = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

function defaultSendPing(): Promise<unknown> {
  const controller = typeof AbortController === "undefined" ? null : new AbortController();
  const timer = setTimeout(() => controller?.abort(), SERVER_PING_TIMEOUT_MS);
  return gql(
    "query{__typename}",
    undefined,
    controller === null ? {} : { signal: controller.signal },
  ).finally(() => clearTimeout(timer));
}

export async function probeServerLatency(
  send: SendPing = defaultSendPing,
  perfNow: () => number = defaultPerfNow,
  wallNow: () => number = () => Date.now(),
): Promise<ServerPingResult> {
  const started = perfNow();
  let ok = true;
  try {
    await send();
  } catch {
    ok = false;
  }
  return {
    ms: Math.max(0, Math.round(perfNow() - started)),
    ok,
    at: wallNow(),
  };
}
