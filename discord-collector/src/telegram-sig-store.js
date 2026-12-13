/**
 * Telegram 频道胜率本地镜像（来自卡片库 /eval 口径）。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const TELEGRAM_SIG_DATA_DIR = path.join(__dirname, "..", "data", "telegram-sig");

export const TELEGRAM_SIG_RANGES = ["7", "30", "180", "all"];

function rankPath(range) {
  return path.join(TELEGRAM_SIG_DATA_DIR, `rank-${range}.json`);
}

function bloggerPath(name, range) {
  const key = encodeURIComponent(String(name || "").trim() || "_");
  return path.join(TELEGRAM_SIG_DATA_DIR, "blogger", key, `${range}.json`);
}

const META_PATH = path.join(TELEGRAM_SIG_DATA_DIR, "meta.json");

async function ensureDirs() {
  await fs.mkdir(path.join(TELEGRAM_SIG_DATA_DIR, "blogger"), { recursive: true });
}

export async function loadTelegramSigMeta() {
  try {
    const raw = await fs.readFile(META_PATH, "utf8");
    return JSON.parse(raw);
  } catch {
    return { note: "尚未同步 Telegram；需 MySQL 卡片库在线后点同步" };
  }
}

/**
 * @param {Record<string, unknown>} patch
 */
export async function saveTelegramSigMeta(patch) {
  await ensureDirs();
  const prev = await loadTelegramSigMeta();
  const next = { ...prev, ...patch, updatedAt: new Date().toISOString() };
  await fs.writeFile(META_PATH, `${JSON.stringify(next, null, 2)}\n`, "utf8");
  return next;
}

export async function saveTelegramSigRank(range, data) {
  await ensureDirs();
  await fs.writeFile(
    rankPath(range),
    `${JSON.stringify({ range, syncedAt: new Date().toISOString(), data }, null, 2)}\n`,
    "utf8",
  );
}

export async function loadTelegramSigRank(range) {
  try {
    const raw = await fs.readFile(rankPath(range), "utf8");
    const j = JSON.parse(raw);
    return j?.data ?? null;
  } catch {
    return null;
  }
}

export async function saveTelegramSigBlogger(name, range, data) {
  await ensureDirs();
  const p = bloggerPath(name, range);
  await fs.mkdir(path.dirname(p), { recursive: true });
  await fs.writeFile(
    p,
    `${JSON.stringify({ name, range, syncedAt: new Date().toISOString(), data }, null, 2)}\n`,
    "utf8",
  );
}

export async function loadTelegramSigBlogger(name, range) {
  try {
    const raw = await fs.readFile(bloggerPath(name, range), "utf8");
    const j = JSON.parse(raw);
    return j?.data ?? null;
  } catch {
    return null;
  }
}