import { runPluginOp } from "./plugin-op";

export interface SourceStatRow {
  key: string;
  name: string;
  host: string;
  kind: string;
  rpm: number;
  stashRpm: number;
  capRpm: number | null;
  roundTracked: boolean;
  roundRequests: number;
  roundPeakRpm: number;
  waitMs: number;
  penaltyUntil: number;
  last429At: number;
  rateLimited: number;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function normalizeRow(raw: unknown): SourceStatRow | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const key = typeof row.key === "string" ? row.key : "";
  if (key === "") return null;
  return {
    key,
    name: typeof row.name === "string" && row.name !== "" ? row.name : key,
    host: typeof row.host === "string" ? row.host : key,
    kind: typeof row.kind === "string" ? row.kind : "box",
    rpm: num(row.rpm),
    stashRpm: num(row.stashRpm),
    capRpm: typeof row.capRpm === "number" ? row.capRpm : null,
    roundTracked: row.roundTracked === true,
    roundRequests: Math.max(0, Math.round(num(row.roundRequests))),
    roundPeakRpm: Math.max(0, Math.round(num(row.roundPeakRpm))),
    waitMs: num(row.waitMs),
    penaltyUntil: num(row.penaltyUntil),
    last429At: num(row.last429At),
    rateLimited: num(row.rateLimited),
  };
}

export async function fetchSourceStats(
  reset = false,
  endpoint = "",
  roundId = "",
): Promise<SourceStatRow[]> {
  const result = await runPluginOp<Record<string, unknown>>({
    mode: "box_stats",
    ...(endpoint.trim() !== "" ? { endpoint: endpoint.trim() } : {}),
    ...(roundId.trim() !== "" ? { roundId: roundId.trim() } : {}),
    ...(reset ? { reset: true } : {}),
  });
  const list = Array.isArray(result.sources) ? result.sources : [];
  return list
    .map((entry) => normalizeRow(entry))
    .filter((entry): entry is SourceStatRow => entry !== null);
}
