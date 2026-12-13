/**
 * 展示格式化（纯函数）：时长、名次。
 *
 * 时长口径与旧实现一致：有小时写 `H:MM:SS`，否则 `M:SS`；0 / 负数返回空串
 * （宁可整格不画，也别显示 0:00）。
 */

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const rest = total % 60;
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(rest)}`;
  return `${minutes}:${pad(rest)}`;
}

/** 榜单名次：`#N`；没有名次返回空串（列表模式不画） */
export function formatRank(rank: number | undefined): string {
  if (rank === undefined || !Number.isFinite(rank) || rank <= 0) return "";
  return `#${Math.trunc(rank)}`;
}

/** 本地日期（`YYYY-MM-DD`）：预告角标的判据与 py 的 `today()` 一致 */
export function localDate(now = new Date()): string {
  const pad2 = (value: number): string => String(value).padStart(2, "0");
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

/** 生日 → 周岁：生日未到不算；字段残缺 / 超过 130 岁按「没有」处理（原版同口径） */
export function ageFromBirth(value: string, now = new Date()): number | null {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(String(value ?? ""));
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  let age = now.getFullYear() - year;
  if (now.getMonth() + 1 < month || (now.getMonth() + 1 === month && now.getDate() < day)) age -= 1;
  return age > 0 && age < 130 ? age : null;
}

const COUNTRY_ISO: Record<string, string> = {
  JAPAN: "JP",
  "SOUTH KOREA": "KR",
  KOREA: "KR",
  CHINA: "CN",
  TAIWAN: "TW",
  "HONG KONG": "HK",
  "UNITED STATES": "US",
  USA: "US",
  "UNITED KINGDOM": "GB",
  UK: "GB",
  ENGLAND: "GB",
  FRANCE: "FR",
  GERMANY: "DE",
  ITALY: "IT",
  SPAIN: "ES",
  RUSSIA: "RU",
  "CZECH REPUBLIC": "CZ",
  THAILAND: "TH",
  VIETNAM: "VN",
  INDONESIA: "ID",
  INDIA: "IN",
  PHILIPPINES: "PH",
  MALAYSIA: "MY",
  SINGAPORE: "SG",
  CANADA: "CA",
  AUSTRALIA: "AU",
  BRAZIL: "BR",
  MEXICO: "MX",
  NETHERLANDS: "NL",
  POLAND: "PL",
  SWEDEN: "SE",
  UKRAINE: "UA",
  "NEW ZEALAND": "NZ",
};

/** 国籍 → ISO 3166-1 alpha-2：本地库存 ISO 码，源站存全名时查兜底表 */
export function countryIso(country: string): string {
  const raw = String(country ?? "").trim();
  if (raw === "") return "";
  const upper = raw.toUpperCase();
  if (/^[A-Z]{2}$/.test(upper)) return upper;
  return COUNTRY_ISO[upper] ?? "";
}
