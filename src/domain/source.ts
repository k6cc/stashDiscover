/**
 * 源身份（纯逻辑）。
 *
 * 一律按 endpoint 比，**不看 box 名** —— 名字只用于下拉展示。
 */
export interface SourceBox {
  name: string;
  endpoint: string;
  apiKey: string;
  host?: string;
}
