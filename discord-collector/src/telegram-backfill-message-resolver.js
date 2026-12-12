import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { parseKolvipSigTimeMs } from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";

const TELEGRAM_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../telegram");
const MESSAGES_DB_DIR = path.join(TELEGRAM_DIR, ".backfill_cache", "messages_db");

/** @type {Map<string, import("node:sqlite").DatabaseSync|null>} */
const dbCache = new Map();

/**
 * @param {string} chatId
 */
export function resolveMessagesDbPath(chatId) {
  const safe = String(chatId ?? "").trim().replace(/^-/, "");
  if (!safe) return "";
  return path.join(MESSAGES_DB_DIR, `${safe}.sqlite`);
}

/**
 * @param {string} chatId
 */
function openMessagesDb(chatId) {
  const key = String(chatId ?? "").trim();
  if (!key) return null;
  if (dbCache.has(key)) return dbCache.get(key) ?? null;
  const p = resolveMessagesDbPath(key);
  try {
    const db = new DatabaseSync(p, { readOnly: true });
    dbCache.set(key, db);
    return db;
  } catch {
    dbCache.set(key, null);
    return null;
  }
}

/**
 * @param {string} chatId
 * @param {string} digest
 * @param {number} signalAtMs
 */
export function lookupTelegramMessageText(chatId, digest, signalAtMs) {
  const db = openMessagesDb(chatId);
  if (!db) return "";
  const d = String(digest ?? "").trim();
  if (d) {
    const row = db
      .prepare(
        `SELECT m.text AS text FROM cards c
         INNER JOIN messages m ON m.msg_id = c.msg_id
         WHERE c.digest = ? LIMIT 1`,
      )
      .get(d);
    if (row?.text != null && String(row.text).trim()) {
      return String(row.text).trim();
    }
    return "";
  }
  if (Number.isFinite(signalAtMs)) {
    const lo = signalAtMs - 2_500;
    const hi = signalAtMs + 2_500;
    const row = db
      .prepare(
        `SELECT text FROM messages
         WHERE ts_ms >= ? AND ts_ms <= ?
         ORDER BY ABS(ts_ms - ?) ASC LIMIT 1`,
      )
      .get(lo, hi, signalAtMs);
    if (row?.text != null && String(row.text).trim()) {
      return String(row.text).trim();
    }
  }
  return "";
}

/**
 * @param {Record<string, unknown>} item
 * @param {string} chatId
 */
export function resolveBacktestItemMessageText(item, chatId) {
  const ms = parseKolvipSigTimeMs(item.signalAt ?? item.at);
  const fromDb = lookupTelegramMessageText(
    chatId,
    String(item.digest ?? "").trim(),
    ms,
  );
  if (fromDb) return fromDb;
  return String(item.preview ?? item.body ?? item.text ?? "").trim();
}

/**
 * @param {Array<Record<string, unknown>>} items
 * @param {string} chatId
 */
export function attachMessageTextsToBacktestItems(items, chatId) {
  const list = Array.isArray(items) ? items : [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    if (String(item.messageText ?? "").trim()) continue;
    item.messageText = resolveBacktestItemMessageText(item, chatId);
  }
  return list;
}