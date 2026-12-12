/**
 * 日志：统一前缀，方便在 Stash 控制台里按 `[stashDiscover]` 过滤。
 * 只做格式，不做级别过滤 —— 插件日志本来就少。
 */

export const TAG = "[stashDiscover]";

export function info(message: string, ...rest: unknown[]): void {
  console.log(`${TAG} ${message}`, ...rest);
}

export function warn(message: string, ...rest: unknown[]): void {
  console.warn(`${TAG} ${message}`, ...rest);
}

export function fail(message: string, ...rest: unknown[]): void {
  console.error(`${TAG} ${message}`, ...rest);
}

/** 装机验收就是靠这一行：`[stashDiscover] vX.Y.Z loaded` */
export function banner(version: string): void {
  console.log(`${TAG} v${version} loaded`);
}
