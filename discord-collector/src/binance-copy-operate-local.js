/**
 * 从 python-ai-operate 本地 signal_cards.db 读取币安带单卡片（只读）。
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

import { config } from "./config.js";
import { createLogger } from "./logger.js";

const log = createLogger("binance-copy-operate-local");

/**
 * @param {string} dbPath
 */
function sqliteJsonRows(dbPath, sql) {
  try {
    const out = execFileSync(
      "sqlite3",
      ["-json", dbPath, sql],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const trimmed = String(out || "").trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    log.debug(`sqlite 读取跳过: ${/** @type {Error} */ (e).message}`);
    return [];
  }
}

/**
 * @param {Record<string, unknown>} row
 */
function rowToOperateCard(row) {
  /** @type {Record<string, unknown>} */
  let sig = {};
  const raw = row.signal_json ?? row.signal ?? row.payload;
  if (typeof raw === "string" && raw.trim()) {
    try {
      sig = JSON.parse(raw);
    } catch {
      sig = {};
    }
  } else if (raw && typeof raw === "object") {
    sig = /** @type {Record<string, unknown>} */ (raw);
  }
  const tweetId = String(row.tweet_id ?? row.id ?? "").trim();
  /** @type {Record<string, unknown>} */
  const card = {
    tweet_id: tweetId,
    id: tweetId,
    author: row.author ?? row.user_handle,
    created_at: row.created_at ?? row.display_time,
    display_time: row.display_time ?? row.created_at,
    list_id: row.list_id,
    user_handle: row.user_handle,
    text: row.text ?? row.raw_text ?? row.display_blurb,
    source_mode: "binance_copy_trading",
    source_modes: ["binance_copy_trading"],
    signal: sig,
  };
  return card;
}

/**
 * @returns {unknown[]}
 */
export function loadOperateCopyCardsFromLocalDb() {
  const db = config.operateSignalCardsDb;
  if (!db || !existsSync(db)) return [];

  const sql = [
    "SELECT tweet_id, id, author, user_handle, list_id, created_at, display_time,",
    "text, raw_text, display_blurb, signal_json",
    "FROM signal_cards",
    "WHERE (user_handle LIKE 'copy-%' OR list_id LIKE 'binance:copy:%'",
    "OR source_mode = 'binance_copy_trading')",
    "ORDER BY COALESCE(created_at, display_time) DESC",
    "LIMIT 12000",
  ].join(" ");

  const rows = sqliteJsonRows(db, sql);
  if (!rows.length) {
    const fallbackSql = [
      "SELECT tweet_id, author, created_at, signal_json, list_id, user_handle",
      "FROM signal_cards",
      "WHERE list_id LIKE 'binance:copy:%'",
      "ORDER BY created_at DESC LIMIT 12000",
    ].join(" ");
    return sqliteJsonRows(db, fallbackSql).map((r) => rowToOperateCard(r));
  }
  return rows.map((r) => rowToOperateCard(/** @type {Record<string, unknown>} */ (r)));
}