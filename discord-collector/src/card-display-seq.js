/**
 * 对外展示的卡片序号（5 位，00001–99999 循环）。内部 MySQL id 不变。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const CARD_DISPLAY_SEQ_MAX = 99_999;
export const CARD_DISPLAY_SEQ_PATH = path.join(__dirname, "..", "data", "card-display-seq.json");

/** @param {unknown} n */
export function formatPublicCardDisplayNo(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return "";
  const mod = ((Math.trunc(v) - 1) % CARD_DISPLAY_SEQ_MAX) + 1;
  return String(mod).padStart(5, "0");
}

/** @param {number} n */
export function wrapDisplaySeq(n) {
  const v = Math.trunc(Number(n));
  if (!Number.isFinite(v) || v <= 0) return 1;
  return ((v - 1) % CARD_DISPLAY_SEQ_MAX) + 1;
}

/** @returns {Promise<{ next: number }>} */
export async function readDisplaySeqState() {
  try {
    const raw = await fs.readFile(CARD_DISPLAY_SEQ_PATH, "utf8");
    const j = JSON.parse(raw);
    const next = wrapDisplaySeq(Number(j?.next) || 1);
    return { next };
  } catch {
    return { next: 1 };
  }
}

/** @param {number} next */
export async function writeDisplaySeqState(next) {
  const n = wrapDisplaySeq(next);
  await fs.mkdir(path.dirname(CARD_DISPLAY_SEQ_PATH), { recursive: true });
  await fs.writeFile(
    CARD_DISPLAY_SEQ_PATH,
    `${JSON.stringify({ next: n, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    "utf8",
  );
  return n;
}

/**
 * @param {import("mysql2/promise").Pool} pool
 */
export async function allocateDisplayNoFromPool(pool) {
  const [rows] = await pool.query(
    `SELECT COALESCE(MAX(display_no), 0) AS m FROM discord_signal_cards`,
  );
  const max = Number(rows?.[0]?.m) || 0;
  const next = wrapDisplaySeq(max + 1);
  await writeDisplaySeqState(next + 1);
  return next;
}