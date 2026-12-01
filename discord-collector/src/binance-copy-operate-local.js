/**
 * 从 python-ai-operate 本地 signal_cards.db 读取币安带单卡片（只读）。
 */
import { execFileSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { config } from "./config.js";
import { createLogger } from "./logger.js";

const log = createLogger("binance-copy-operate-local");

/** Node spawn 默认 maxBuffer 1 MiB，全量 copy cards `-json` 输出常超过该值 */
const SQLITE_JSON_MAX_BUFFER_FLOOR = 16 * 1024 * 1024;
const SQLITE_JSON_MAX_BUFFER_CAP = 64 * 1024 * 1024;
const NODE_DEFAULT_MAX_BUFFER = 1024 * 1024;

/**
 * @param {string} [dbPath]
 */
export function resolveSqliteExecMaxBuffer(dbPath = "") {
  const fromEnv = Number(process.env.OPERATE_SIGNAL_CARDS_DB_MAX_BUFFER_BYTES);
  if (Number.isFinite(fromEnv) && fromEnv > NODE_DEFAULT_MAX_BUFFER) {
    return Math.min(fromEnv, SQLITE_JSON_MAX_BUFFER_CAP);
  }
  if (dbPath && existsSync(dbPath)) {
    try {
      const bytes = statSync(dbPath).size;
      const scaled = bytes * 6 + 4 * 1024 * 1024;
      return Math.min(SQLITE_JSON_MAX_BUFFER_CAP, Math.max(SQLITE_JSON_MAX_BUFFER_FLOOR, scaled));
    } catch {
      /* fallthrough */
    }
  }
  return SQLITE_JSON_MAX_BUFFER_FLOOR;
}

/** @type {readonly string[]} */
const SIGNAL_CARDS_SELECT_COLUMNS = Object.freeze([
  "tweet_id",
  "id",
  "author",
  "user_handle",
  "list_id",
  "created_at",
  "display_time",
  "text",
  "raw_text",
  "display_blurb",
  "signal_json",
  "signal",
  "payload",
]);

/** @type {Map<string, string[]>} */
const tableColumnsCache = new Map();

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
 * @param {{ loud?: boolean }} [opts]
 */
function sqliteJsonRows(dbPath, sql, opts = {}) {
  const maxBuffer = resolveSqliteExecMaxBuffer(dbPath);
  try {
    const out = execFileSync("sqlite3", ["-json", dbPath, sql], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer,
    });
    const trimmed = String(out || "").trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    const err = /** @type {Error & { code?: string }} */ (e);
    const msg = err.message || String(e);
    const isEnobufs = err.code === "ENOBUFS" || /ENOBUFS|maxBuffer/i.test(msg);
    if (isEnobufs) {
      log.warn(
        `sqlite 输出超过 maxBuffer (${maxBuffer} bytes, 默认仅 ${NODE_DEFAULT_MAX_BUFFER}) (${path.basename(dbPath)}): ${msg}`,
      );
    } else if (opts.loud) {
      log.warn(`sqlite 查询失败 (${path.basename(dbPath)}): ${msg}`);
    } else {
      log.debug(`sqlite 读取跳过 (${path.basename(dbPath)}): ${msg}`);
    }
    return [];
  }
}

/**
 * @param {string} dbPath
 * @returns {string[]}
 */
export function listSignalCardsTableColumns(dbPath) {
  const key = path.resolve(dbPath);
  const cached = tableColumnsCache.get(key);
  if (cached) return cached;
  const rows = sqliteJsonRows(key, "PRAGMA table_info(signal_cards)");
  const cols = rows.map((r) => String(/** @type {Record<string, unknown>} */ (r).name || "").trim()).filter(Boolean);
  tableColumnsCache.set(key, cols);
  return cols;
}

/**
 * @param {string[]} available
 */
function pickSelectColumns(available) {
  const have = new Set(available);
  const picked = SIGNAL_CARDS_SELECT_COLUMNS.filter((c) => have.has(c));
  if (!picked.length) return null;
  const idCol = picked.find((c) => c === "tweet_id" || c === "id");
  const sigCol = picked.find((c) => c === "signal_json" || c === "signal" || c === "payload");
  if (!idCol && !sigCol) return null;
  return picked;
}

/**
 * @param {string[]} available
 * @param {string} [leadId]
 */
function buildCopyCardsWhereClause(available, leadId = "") {
  const have = new Set(available);
  /** @type {string[]} */
  const parts = [];
  if (have.has("list_id")) parts.push("list_id LIKE 'binance:copy:%'");
  if (have.has("user_handle")) parts.push("user_handle LIKE 'copy-%'");
  const jsonCol = have.has("signal_json") ? "signal_json" : have.has("signal") ? "signal" : have.has("payload") ? "payload" : "";
  if (jsonCol) {
    parts.push(`instr(coalesce(${jsonCol},''), 'copy_settlement') > 0`);
    parts.push(`instr(coalesce(${jsonCol},''), 'binance:copy:') > 0`);
  }
  if (!parts.length) return null;
  let where = `(${parts.join(" OR ")})`;
  const lid = String(leadId || "").trim();
  if (lid && have.has("list_id")) {
    const esc = lid.replace(/'/g, "''");
    where += ` AND (list_id = 'binance:copy:${esc}'`;
    if (have.has("user_handle")) where += ` OR user_handle = 'copy-${esc}'`;
    where += ")";
  }
  return where;
}

/**
 * @param {string[]} available
 */
function buildOrderClause(available) {
  const have = new Set(available);
  if (have.has("created_at") && have.has("display_time")) {
    return "ORDER BY COALESCE(created_at, display_time) DESC";
  }
  if (have.has("created_at")) return "ORDER BY created_at DESC";
  if (have.has("display_time")) return "ORDER BY display_time DESC";
  return "";
}

/**
 * @param {string} dbPath
 * @param {{ leadId?: string }} [opts]
 * @returns {string|null}
 */
export function buildOperateCopyCardsSelectSql(dbPath, opts = {}) {
  const available = listSignalCardsTableColumns(dbPath);
  if (!available.length) return null;
  const selectCols = pickSelectColumns(available);
  if (!selectCols) return null;
  const where = buildCopyCardsWhereClause(available, opts.leadId);
  if (!where) return null;
  const order = buildOrderClause(available);
  return [
    `SELECT ${selectCols.join(", ")}`,
    "FROM signal_cards",
    `WHERE ${where}`,
    order,
    "LIMIT 12000",
  ]
    .filter(Boolean)
    .join(" ");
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
  const sql = buildOperateCopyCardsSelectSql(dbPath, opts);
  if (!sql) {
    log.warn(`signal_cards 表不可用或缺少必要列: ${dbPath}`);
    return [];
  }
  const rows = sqliteJsonRows(dbPath, sql, { loud: true });
  if (rows.length) return rows;
  const available = listSignalCardsTableColumns(dbPath);
  const have = new Set(available);
  if (!have.has("list_id")) return [];
  const minimalCols = ["tweet_id", "id", "author", "user_handle", "list_id", "created_at", "display_time", "text", "signal_json"].filter(
    (c) => have.has(c),
  );
  if (minimalCols.length < 2) return [];
  const fallbackSql = [
    `SELECT ${minimalCols.join(", ")}`,
    "FROM signal_cards",
    "WHERE list_id LIKE 'binance:copy:%'",
    buildOrderClause(available),
    "LIMIT 12000",
  ]
    .filter(Boolean)
    .join(" ");
  return sqliteJsonRows(dbPath, fallbackSql, { loud: true });
}

/**
 * @param {{ leadId?: string, dbPath?: string }} [opts]
 * @returns {unknown[]}
 */
export function loadOperateCopyCardsFromLocalDb(opts = {}) {
  const paths = opts.dbPath
    ? [path.resolve(opts.dbPath)].filter((p) => existsSync(p))
    : resolveOperateSignalCardsDbCandidates();
  if (!paths.length) {
    log.warn("未找到 operate 本地 cards.db（OPERATE_SIGNAL_CARDS_DB / python-ai-operate/output/signals）");
    return [];
  }
  let rows = [];
  let usedDb = "";
  for (const db of paths) {
    rows = queryOperateCopyCardsDb(db, opts);
    if (rows.length) {
      usedDb = db;
      log.info(`cards.db ← ${db} · ${rows.length} 行带单卡片${opts.leadId ? ` · lead ${opts.leadId}` : ""}`);
      break;
    }
  }
  if (!rows.length) {
    log.warn(`operate 本地带单卡片 0 条（已检查 ${paths.length} 个库路径; 首库列: ${listSignalCardsTableColumns(paths[0]).join(",") || "无表"}）`);
    return [];
  }
  if (rows.length && usedDb) {
    const sqlPreview = buildOperateCopyCardsSelectSql(usedDb, opts);
    if (sqlPreview && !/raw_text|display_blurb/.test(sqlPreview)) {
      log.debug(`cards.db 查询列: ${sqlPreview.match(/^SELECT ([^ ]+)/)?.[1] ?? "?"}`);
    }
  }
  return rows.map((r) => rowToOperateCard(/** @type {Record<string, unknown>} */ (r)));
}