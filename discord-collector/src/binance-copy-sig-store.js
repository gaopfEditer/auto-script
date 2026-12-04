/**
 * 币安带单胜率本地镜像（数据来自 python-ai-operate Console）。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const BINANCE_COPY_SIG_DATA_DIR = path.join(__dirname, "..", "data", "binance-copy-sig");

/** @type {readonly string[]} */
export const BINANCE_COPY_SIG_RANGES = ["7", "30", "180", "all"];

/**
 * @param {string} range
 */
function rankPath(range) {
  return path.join(BINANCE_COPY_SIG_DATA_DIR, `rank-${range}.json`);
}

/**
 * @param {string} name
 * @param {string} range
 */
function bloggerPath(name, range) {
  const key = encodeURIComponent(String(name || "").trim() || "_");
  return path.join(BINANCE_COPY_SIG_DATA_DIR, "blogger", key, `${range}.json`);
}

const META_PATH = path.join(BINANCE_COPY_SIG_DATA_DIR, "meta.json");
const LEADS_INDEX_PATH = path.join(BINANCE_COPY_SIG_DATA_DIR, "leads-index.json");
const CARDS_POOL_META_PATH = path.join(BINANCE_COPY_SIG_DATA_DIR, "cards-pool-meta.json");

async function ensureDirs() {
  await fs.mkdir(path.join(BINANCE_COPY_SIG_DATA_DIR, "blogger"), { recursive: true });
}

/**
 * @returns {Promise<Record<string, unknown>>}
 */
export async function loadBinanceCopySigMeta() {
  try {
    const raw = await fs.readFile(META_PATH, "utf8");
    return JSON.parse(raw);
  } catch {
    return { note: "尚未同步实时带单；勾选「实时带单」后点同步" };
  }
}

/**
 * @param {Record<string, unknown>} patch
 */
export async function saveBinanceCopySigMeta(patch) {
  await ensureDirs();
  const prev = await loadBinanceCopySigMeta();
  const next = { ...prev, ...patch, updatedAt: new Date().toISOString() };
  await fs.writeFile(META_PATH, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

/**
 * @param {string} range
 * @param {unknown} data
 */
export async function saveBinanceCopySigRank(range, data) {
  await ensureDirs();
  await fs.writeFile(
    rankPath(range),
    `${JSON.stringify({ range, syncedAt: new Date().toISOString(), data }, null, 2)}\n`,
    "utf8",
  );
}

/**
 * @param {string} range
 */
export async function loadBinanceCopySigRank(range) {
  try {
    const raw = await fs.readFile(rankPath(range), "utf8");
    const j = JSON.parse(raw);
    return j?.data ?? null;
  } catch {
    return null;
  }
}

/**
 * @param {string} name
 * @param {string} range
 * @param {unknown} data
 */
export async function saveBinanceCopySigBlogger(name, range, data) {
  await ensureDirs();
  const p = bloggerPath(name, range);
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(
    p,
    `${JSON.stringify({ name, range, syncedAt: new Date().toISOString(), data }, null, 2)}\n`,
    "utf8",
  );
}

/**
 * @param {string} name
 * @param {string} range
 */
export async function loadBinanceCopySigBlogger(name, range) {
  try {
    const raw = await fs.readFile(bloggerPath(name, range), "utf8");
    const j = JSON.parse(raw);
    return j?.data ?? null;
  } catch {
    return null;
  }
}

/**
 * @returns {Promise<Record<string, unknown>>}
 */
export async function loadBinanceCopyLeadsIndex() {
  try {
    const raw = await fs.readFile(LEADS_INDEX_PATH, "utf8");
    return JSON.parse(raw);
  } catch {
    return { leads: [], by_lead: {} };
  }
}

/**
 * @param {Record<string, unknown>} data
 */
export async function saveBinanceCopyLeadsIndex(data) {
  await ensureDirs();
  await fs.writeFile(
    LEADS_INDEX_PATH,
    `${JSON.stringify({ ...data, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    "utf8",
  );
}

/**
 * @param {Record<string, unknown>} meta
 */
export async function saveBinanceCopySigCardsPool(meta) {
  await ensureDirs();
  await fs.writeFile(
    CARDS_POOL_META_PATH,
    `${JSON.stringify({ ...meta, updatedAt: new Date().toISOString() }, null, 2)}\n`,
    "utf8",
  );
}