#!/usr/bin/env node
/**
 * 用 Telegram live SQLite 里的 at_iso 修正 discord_signal_cards.signal_at（回补错成同一时间戳的卡）。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import mysql from "mysql2/promise";
import { DatabaseSync } from "node:sqlite";

const __dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dir, "..");
dotenv.config({ path: path.join(root, ".env") });
dotenv.config({ path: path.join(root, "..", ".env") });

const { config } = await import("../src/config.js");
const { createLogger } = await import("../src/logger.js");
const { openStore, extractSignalCardRowId } = await import("../src/store.js");

const log = createLogger("repair-tg-signal-at");

function tgDbPath() {
  const p = (config.telegramLiveSqlitePath || "").trim();
  if (p) return p;
  return path.join(root, "data", "telegram-live.sqlite");
}

const store = await openStore(config.mysql, log);
const pool = mysql.createPool({
  host: config.mysql.host,
  port: config.mysql.port,
  user: config.mysql.user,
  password: config.mysql.password,
  database: config.mysql.database,
});

const dbPath = tgDbPath();
let tgDb = null;
try {
  tgDb = new DatabaseSync(dbPath, { readOnly: true });
} catch (e) {
  log.warn(`跳过 Telegram SQLite（${dbPath}）: ${/** @type {Error} */ (e).message}`);
}

/** @param {string} messageId */
function telegramMsgIdsFromCardMessageId(messageId) {
  const raw = String(messageId ?? "").trim();
  const m = raw.match(/telegram-tg:(-?\d+):([\d,]+)/i);
  if (!m) return { chatId: "", ids: [] };
  const chatId = m[1];
  const ids = m[2]
    .split(",")
    .map((x) => x.replace(/-.*$/, "").trim())
    .filter((x) => /^\d+$/.test(x));
  return { chatId, ids };
}

/** @type {Map<string, string>} key chatId|messageId -> at_iso */
const liveAt = new Map();
if (tgDb) {
  const rows = tgDb
    .prepare(
      `SELECT chat_id, message_id, at_iso FROM telegram_live_messages WHERE at_iso IS NOT NULL AND at_iso != ''`,
    )
    .all();
  for (const row of rows) {
    const chat = String(row.chat_id ?? "");
    const mid = String(row.message_id ?? "");
    const at = String(row.at_iso ?? "");
    if (!chat || !mid || !at) continue;
    liveAt.set(`${chat}|${mid}`, at);
  }
  log.info(`Telegram live 索引 ${liveAt.size} 条`);
}

const [cards] = await pool.query(
  `SELECT id, channel_id, message_id, signal_at, source_type FROM discord_signal_cards`,
);

let updated = 0;
for (const row of cards) {
  const id = extractSignalCardRowId(row.id);
  if (!id) continue;
  const chatId = String(row.channel_id ?? "");
  const st = String(row.source_type ?? "");
  const isTg = st === "telegram" || st === "kol:telegram" || /^-100\d+$/.test(chatId);
  if (!isTg) continue;
  const messageId = String(row.message_id ?? "").trim();
  let atIso = liveAt.get(`${chatId}|${messageId}`);
  if (!atIso && messageId && /^\d+$/.test(messageId)) {
    atIso = liveAt.get(`${chatId}|${Number(messageId)}`);
  }
  if (!atIso) {
    const parsed = telegramMsgIdsFromCardMessageId(messageId);
    const lookupChat = parsed.chatId || chatId;
    for (const mid of parsed.ids) {
      atIso = liveAt.get(`${lookupChat}|${mid}`);
      if (atIso) break;
    }
  }
  if (!atIso) continue;
  const prevMs = new Date(String(row.signal_at ?? "")).getTime();
  const nextMs = new Date(atIso).getTime();
  if (!Number.isFinite(nextMs) || (Number.isFinite(prevMs) && Math.abs(prevMs - nextMs) < 1000)) {
    continue;
  }
  await store.updateSignalCard(id, { signalAt: new Date(nextMs).toISOString() });
  updated += 1;
}

console.log(JSON.stringify({ ok: true, scanned: cards.length, updated, liveIndex: liveAt.size }));
await pool.end();
await store.close();