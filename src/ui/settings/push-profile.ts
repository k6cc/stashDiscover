/** Whisparr 质量档案的设备偏好（走发现页本地偏好 `SSD:dp:prefs`）。 */
import { readPagePrefs, writePagePrefs } from "../../store/page-prefs";

export function readWhisparrProfile(): string {
  const value = readPagePrefs().whisparrProfile;
  return typeof value === "string" ? value : "";
}

export function writeWhisparrProfile(id: string): void {
  writePagePrefs({ whisparrProfile: id });
}
