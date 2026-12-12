/**
 * 插件入口：manifest 里 `ui.javascript` 唯一声明的那一个脚本。
 *
 * P0 只验证「单 bundle 能装、能报版本」：打印一行 banner，
 * 业务装配从 P1 开始（本文件不写业务）。
 */
declare const PLUGIN_VERSION: string;

const TAG = "[stashDiscover]";

console.log(`${TAG} v${PLUGIN_VERSION} loaded`);

export {};
