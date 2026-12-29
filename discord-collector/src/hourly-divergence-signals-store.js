/**
 * 整点背离信号 JSON（与 Python hourly_divergence_push 共享路径）。
 */
import fs from "node:fs/promises";
import path from "node:path";

/** @typedef {{
 *   key: string;
 *   symbol: string;
 *   interval: string;
 *   side: string;
 *   direction_zh: string;
 *   tags: string[];
 *   indicators: string[];
 *   environment?: string;
 *   lifecycle?: "candidate" | "confirmed" | "invalidated";
 *   pivot_time_bj?: string;
 *   candidate_close_ms?: number;
 *   candidate_time_bj?: string;
 *   invalidated_close_ms?: number;
 *   invalidated_time_bj?: string;
 *   confirm_close_ms?: number | null;
 *   confirm_time_bj?: string | null;
 *   pushed: boolean;
 *   pushed_at_bj?: string | null;
 *   screenshot_path?: string | null;
 *   note?: string | null;
 *   created_at_ms?: number;
 *   updated_at_ms?: number;
 * }} HourlyDivergenceSignalRecord */

/**
 * @param {string} filePath
 */
export async function readSignalsFile(filePath) {
  const fp = String(filePath || "").trim();
  if (!fp) return { records: {}, version: 1 };
  try {
    const raw = await fs.readFile(fp, "utf8");
    const data = JSON.parse(raw);
    if (data && typeof data === "object" && data.records && typeof data.records === "object") {
      return data;
    }
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code !== "ENOENT") throw err;
  }
  return { records: {}, version: 1 };
}

/**
 * @param {string} filePath
 * @param {{ records: Record<string, unknown>; version?: number }} body
 */
export async function writeSignalsFile(filePath, body) {
  const fp = String(filePath || "").trim();
  if (!fp) throw new Error("signals path 未配置");
  await fs.mkdir(path.dirname(fp), { recursive: true });
  const tmp = `${fp}.tmp`;
  const payload = {
    version: body.version ?? 1,
    records: body.records ?? {},
  };
  await fs.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  await fs.rename(tmp, fp);
}

/**
 * @param {Record<string, HourlyDivergenceSignalRecord>} records
 * @param {{ limit?: number; symbol?: string; interval?: string; pushed?: string; lifecycle?: string }} q
 */
export function listSignalRecords(records, q = {}) {
  const limit = Math.min(500, Math.max(1, Number(q.limit) || 200));
  const sym = String(q.symbol ?? "").trim().toUpperCase();
  const iv = String(q.interval ?? "").trim().toLowerCase();
  const pushedRaw = String(q.pushed ?? "").trim().toLowerCase();
  const lifeRaw = String(q.lifecycle ?? "").trim().toLowerCase();
  let rows = Object.values(records).filter((r) => r && typeof r === "object");
  if (sym) rows = rows.filter((r) => String(r.symbol).toUpperCase() === sym);
  if (iv) rows = rows.filter((r) => String(r.interval).toLowerCase() === iv);
  if (lifeRaw) {
    rows = rows.filter((r) => {
      const lc = String(r.lifecycle || "confirmed").toLowerCase();
      return lc === lifeRaw;
    });
  }
  if (pushedRaw === "1" || pushedRaw === "true" || pushedRaw === "yes") {
    rows = rows.filter((r) => r.pushed === true);
  } else if (pushedRaw === "0" || pushedRaw === "false" || pushedRaw === "no") {
    rows = rows.filter((r) => !r.pushed);
  }
  rows.sort((a, b) => {
    const sortKey = (r) => {
      const lc = String(r.lifecycle || "confirmed").toLowerCase();
      if (lc === "candidate") return Number(r.candidate_close_ms) || 0;
      if (lc === "invalidated") return Number(r.invalidated_close_ms) || 0;
      return Number(r.confirm_close_ms) || 0;
    };
    return sortKey(b) - sortKey(a);
  });
  return rows.slice(0, limit);
}