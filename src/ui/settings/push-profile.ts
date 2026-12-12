/** Whisparr 质量档案的设备偏好（P11 设置页接共享偏好后挪走）。 */
import { readPagePrefs, writePagePrefs } from "../../store/page-prefs";

export function readWhisparrProfile(): string {
  const value = readPagePrefs().whisparrProfile;
  return typeof value === "string" ? value : "";
}

export function writeWhisparrProfile(id: string): void {
  writePagePrefs({ whisparrProfile: id });
}
