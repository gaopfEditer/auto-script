/**
 * 从 python-ai-operate 本地 signal_cards.db 读取币安带单卡片（只读）。
 */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { config } from "./config.js";
import { createLogger } from "./logger.js";

const log = createLogger("binance-copy-operate-local");

/** @returns {string[]} */
export function resolveOperateSignalCardsDbCandidates() {
  /** @type {string[]} */
  const raw = [];
  const fromEnv = (process.env.OPERATE_SIGNAL_CARDS_DB ?? "").trim();
  if (fromEnv) raw.push(path.resolve(fromEnv));
  const fromCfg = config.operateSignalCardsDb;
  if (fromCfg) raw.push(fromCfg);
  const collectorRoot = path.dirname(fileURLToPath(import.meta.url));
  const repoSignals = path.resolve(collectorRoot, "..", "..", "python-ai-operate", "output", "signals");
  raw.push(path.join(repoSignals, "cards.db"));
  raw.push(path.join(repoSignals, "signal_cards.db"));
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {string[]} */
  const out = [];
  for (const p of raw) {
    const norm = path.resolve(String(p || "").trim());
    if (!norm || seen.has(norm) || !existsSync(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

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
    log.debug(`sqlite 读取跳过 (${path.basename(dbPath)}): ${/** @type {Error} */ (e).message}`);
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
  const listId = row.list_id ?? (sig && typeof sig === "object" ? sig.list_id : null);
  const userHandle = row.user_handle
    ?? (listId && String(listId).startsWith("binance:copy:")
      ? `copy-${String(listId).split(":").pop() || ""}`
      : null);
  /** @type {Record<string, unknown>} */
  const card = {
    tweet_id: tweetId,
    id: tweetId || row.id,
    author: row.author ?? userHandle,
    created_at: row.created_at ?? row.display_time,
    display_time: row.display_time ?? row.created_at,
    list_id: listId,
    user_handle: userHandle,
    text: row.text ?? row.raw_text ?? row.display_blurb,
    source_mode: "binance_copy_trading",
    source_modes: ["binance_copy_trading"],
    signal: sig,
  };
  return card;
}

/**
 * @param {string} dbPath
 * @param {{ leadId?: string }} [opts]
 */
function queryOperateCopyCardsDb(dbPath, opts = {}) {
  const leadId = String(opts.leadId ?? "").trim();
  const leadClause = leadId
    ? `AND (list_id = 'binance:copy:${leadId.replace(/'/g, "''")}' OR user_handle = 'copy-${leadId.replace(/'/g, "''")}')`
    : "";
  const baseSelect = [
    "SELECT tweet_id, id, author, user_handle, list_id, created_at, display_time,",
    "text, raw_text, display_blurb, signal_json",
    "FROM signal_cards",
    "WHERE (list_id LIKE 'binance:copy:%'",
    "OR user_handle LIKE 'copy-%'",
    "OR instr(coalesce(signal_json,''), 'copy_settlement') > 0",
    "OR instr(coalesce(signal_json,''), 'binance:copy:') > 0)",
    leadClause,
    "ORDER BY COALESCE(created_at, display_time) DESC",
    "LIMIT 12000",
  ]
    .filter(Boolean)
    .join(" ");
  return sqliteJsonRows(dbPath, baseSelect);
}

/**
 * @param {{ leadId?: string }} [opts]
 * @returns {unknown[]}
 */
export function loadOperateCopyCardsFromLocalDb(opts = {}) {
  const paths = resolveOperateSignalCardsDbCandidates();
  if (!paths.length) {
    log.warn("未找到 operate 本地 cards.db（OPERATE_SIGNAL_CARDS_DB / python-ai-operate/output/signals）");
    return [];
  }
  let rows = [];
  for (const db of paths) {
    rows = queryOperateCopyCardsDb(db, opts);
    if (rows.length) {
      log.debug(`cards.db ← ${db} · ${rows.length} 行${opts.leadId ? ` · lead ${opts.leadId}` : ""}`);
      break;
    }
  }
  if (!rows.length) {
    for (const db of paths) {
      const fallbackSql = [
        "SELECT tweet_id, id, author, user_handle, created_at, display_time, signal_json, list_id,",
        "text, raw_text, display_blurb",
        "FROM signal_cards",
        "WHERE list_id LIKE 'binance:copy:%'",
        "ORDER BY created_at DESC LIMIT 12000",
      ].join(" ");
      rows = sqliteJsonRows(db, fallbackSql);
      if (rows.length) {
        log.debug(`cards.db fallback ← ${db} · ${rows.length} 行`);
        break;
      }
    }
  }
  if (!rows.length) {
    log.warn(`operate 本地带单卡片 0 条（已检查 ${paths.length} 个库路径）`);
    return [];
  }
  return rows.map((r) => rowToOperateCard(/** @type {Record<string, unknown>} */ (r)));
}