import { createHash } from "node:crypto";
import mysql from "mysql2/promise";

import { bufferToPlainPayloadText } from "./collect-ws-decode.js";
import { bindCommunitySqliteToStore, openCommunitySqliteStore } from "./community-sqlite-store.js";
import { newMemberUid } from "./community-member-uid.js";
import { isPlaceholderDiscordChannelName } from "./discord-channel-name.js";
import { config } from "./config.js";
import {
  partitionIncomingDiscordMessages,
  shouldIndexDiscordChannelForMessage,
  softDeleteFieldsForDiscordMessage,
  sqlExcludeKolvipRows,
  kolvipShowListVisibilityWhere,
} from "./discord-message-source-isolation.js";
import { resolveDiscordMessageCreatedAtMs } from "./discord-gateway.js";
import { minDiscordSnowflakeId } from "./discord-show-history-cache.js";
import { kolvipScanVirtualChannelIdFrom, isDiscordSnowflakeMessageId, sqlKolvipSourcePredicate } from "./kolvip-show-messages.js";
import { serializeRawJsonColumnForMysql } from "./mysql-json.js";
import {
  buildSignalCardArchiveRangeSql,
  isoToMysqlDatetimeShanghai,
  msToMysqlDatetimeShanghai,
} from "./card-archive-mysql-time.js";
import {
  allocateDisplayNoFromPool,
  formatPublicCardDisplayNo,
  writeDisplaySeqState,
  wrapDisplaySeq,
} from "./card-display-seq.js";

/**
 * @typedef {{ host: string; port: number; user: string; password: string; database: string }} MysqlConfig
 * @typedef {ReturnType<import("./logger.js").createLogger>} Logger
 */

/** @param {string} iso */
function isoToMysqlDatetime3(iso) {
  const out = isoToMysqlDatetimeShanghai(iso);
  if (out) return out;
  const s = String(iso ?? "").trim();
  if (!s) return s;
  return s.slice(0, 23).replace("T", " ");
}

/** @param {unknown} raw */
export function extractSignalCardRowId(raw) {
  if (raw == null) return 0;
  const n = typeof raw === "bigint" ? Number(raw) : Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}

/** @param {Record<string, unknown>} row */
function normalizeSignalCardRow(row) {
  if (!row) return row;
  const id = extractSignalCardRowId(row.id ?? row.ID);
  return id ? { ...row, id } : row;
}

const SIGNAL_CARD_JOIN = `
  LEFT JOIN discord_channels dc ON dc.channel_id = sc.channel_id
  LEFT JOIN discord_messages dm ON dm.message_id = sc.message_id`;

const SIGNAL_CARD_SELECT = `sc.*, dc.name AS channel_name, dm.created_at_ms AS message_created_at_ms`;

/** @param {Buffer} buf */
export function hashBuffer(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

/**
 * @param {MysqlConfig} cfg
 * @param {Logger} log
 */
export async function openStore(cfg, log) {
  log.info(`连接 MySQL ${cfg.host}:${cfg.port} 库=${cfg.database} …`);

  const pool = mysql.createPool({
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    password: cfg.password,
    database: cfg.database,
    waitForConnections: true,
    connectionLimit: 10,
    enableKeepAlive: true,
    charset: "utf8mb4",
  });

  await pool.query(`
    CREATE TABLE IF NOT EXISTS frames (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      received_at DATETIME(3) NOT NULL,
      payload_hash CHAR(64) NOT NULL,
      opcode INT NULL,
      request_id VARCHAR(255) NULL,
      raw_payload LONGTEXT NULL,
      parsed_json JSON NULL,
      parse_error TEXT NULL,
      UNIQUE KEY uk_payload_hash (payload_hash),
      KEY idx_frames_received (received_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS discord_messages (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      message_id VARCHAR(64) NOT NULL,
      guild_id VARCHAR(32) NOT NULL DEFAULT '',
      guild_name VARCHAR(256) NULL,
      channel_id VARCHAR(32) NOT NULL DEFAULT '',
      channel_name VARCHAR(256) NULL,
      author_id VARCHAR(32) NOT NULL DEFAULT '',
      created_at_ms BIGINT NOT NULL DEFAULT 0,
      content TEXT NULL,
      author_username VARCHAR(128) NULL,
      author_global_name VARCHAR(128) NULL,
      event_type VARCHAR(32) NOT NULL DEFAULT 'MESSAGE_CREATE',
      source VARCHAR(32) NOT NULL DEFAULT 'gateway_ws',
      raw_json JSON NULL,
      received_at DATETIME(3) NOT NULL,
      deleted_at DATETIME(3) NULL,
      deleted_reason VARCHAR(32) NULL,
      UNIQUE KEY uk_discord_message_id (message_id),
      KEY idx_discord_guild (guild_id),
      KEY idx_discord_channel_time (channel_id, created_at_ms),
      KEY idx_discord_received (received_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  for (const col of [
    "ADD COLUMN guild_name VARCHAR(256) NULL AFTER guild_id",
    "ADD COLUMN channel_name VARCHAR(256) NULL AFTER channel_id",
    "ADD COLUMN author_avatar VARCHAR(512) NULL AFTER author_global_name",
    "ADD COLUMN deleted_at DATETIME(3) NULL AFTER received_at",
    "ADD COLUMN deleted_reason VARCHAR(32) NULL AFTER deleted_at",
  ]) {
    try {
      await pool.query(`ALTER TABLE discord_messages ${col}`);
    } catch {
      /* 列已存在 */
    }
  }

  try {
    await pool.query(
      `ALTER TABLE discord_messages MODIFY COLUMN message_id VARCHAR(64) NOT NULL`
    );
  } catch {
    /* 已是目标宽度或表未就绪 */
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS discord_guilds (
      guild_id VARCHAR(32) NOT NULL PRIMARY KEY,
      name VARCHAR(256) NOT NULL DEFAULT '',
      icon_hash VARCHAR(128) NULL,
      icon_url VARCHAR(512) NULL,
      updated_at DATETIME(3) NOT NULL,
      KEY idx_discord_guilds_updated (updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS discord_channels (
      channel_id VARCHAR(32) NOT NULL PRIMARY KEY,
      guild_id VARCHAR(32) NOT NULL DEFAULT '',
      name VARCHAR(256) NOT NULL DEFAULT '',
      channel_type INT NOT NULL DEFAULT 0,
      last_message_preview VARCHAR(512) NULL,
      last_message_at_ms BIGINT NULL,
      updated_at DATETIME(3) NOT NULL,
      KEY idx_discord_channels_guild (guild_id),
      KEY idx_discord_channels_updated (updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  for (const col of [
    "ADD COLUMN show_history_warmed_at DATETIME(3) NULL AFTER updated_at",
    "ADD COLUMN show_history_oldest_message_id VARCHAR(32) NULL AFTER show_history_warmed_at",
    "ADD COLUMN icon_url VARCHAR(512) NULL AFTER channel_type",
  ]) {
    try {
      await pool.query(`ALTER TABLE discord_channels ${col}`);
    } catch {
      /* 列已存在 */
    }
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS discord_signal_cards (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      message_id VARCHAR(64) NOT NULL,
      channel_id VARCHAR(32) NOT NULL,
      guild_id VARCHAR(32) NOT NULL DEFAULT '',
      source_text_hash CHAR(64) NOT NULL,
      raw_content TEXT NOT NULL,
      parsed_json JSON NULL,
      cards_by_style JSON NOT NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'active',
      expires_at DATETIME(3) NULL,
      telegram_sent_at DATETIME(3) NULL,
      note TEXT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_signal_message_id (message_id),
      KEY idx_signal_channel_status (channel_id, status, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  for (const col of [
    "ADD COLUMN note TEXT NULL AFTER telegram_sent_at",
    "ADD COLUMN execution_json JSON NULL AFTER note",
    "ADD COLUMN source VARCHAR(64) NOT NULL DEFAULT 'auto' AFTER execution_json",
    "ADD COLUMN source_type VARCHAR(32) NOT NULL DEFAULT 'discord' AFTER source",
    "ADD COLUMN source_ref VARCHAR(128) NULL AFTER source_type",
    "ADD COLUMN symbol VARCHAR(32) NULL AFTER source_ref",
    "ADD COLUMN card_fields_json JSON NULL AFTER cards_by_style",
    "ADD COLUMN verify_3h_json JSON NULL AFTER card_fields_json",
    "ADD COLUMN verify_1m_json JSON NULL AFTER verify_3h_json",
    "ADD COLUMN proximity_json JSON NULL AFTER verify_1m_json",
    "ADD COLUMN signal_at DATETIME(3) NULL AFTER proximity_json",
    "ADD COLUMN verify_mode VARCHAR(8) NOT NULL DEFAULT '3h' AFTER signal_at",
    "ADD COLUMN asset_class VARCHAR(16) NOT NULL DEFAULT 'crypto' AFTER verify_mode",
    "ADD COLUMN backtest_json JSON NULL AFTER asset_class",
    "ADD COLUMN progress_json JSON NULL AFTER backtest_json",
    "ADD COLUMN display_no INT UNSIGNED NULL AFTER id",
  ]) {
    try {
      await pool.query(`ALTER TABLE discord_signal_cards ${col}`);
    } catch {
      /* 列已存在 */
    }
  }

  for (const idx of [
    "ADD KEY idx_signal_symbol_time (symbol, created_at)",
    "ADD KEY idx_signal_source_time (source_type, created_at)",
  ]) {
    try {
      await pool.query(`ALTER TABLE discord_signal_cards ${idx}`);
    } catch {
      /* 索引已存在 */
    }
  }

  try {
    await pool.query(
      `CREATE UNIQUE INDEX uk_signal_display_no ON discord_signal_cards (display_no)`,
    );
  } catch {
    /* 已存在 */
  }

  try {
    await pool.query(
      `ALTER TABLE discord_signal_cards MODIFY COLUMN source VARCHAR(64) NOT NULL DEFAULT 'auto'`
    );
  } catch {
    /* 表未就绪或已是目标宽度 */
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS discord_channel_text_cache (
      channel_id VARCHAR(32) NOT NULL PRIMARY KEY,
      recent_texts JSON NOT NULL,
      updated_at DATETIME(3) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS discord_channel_message_dedup (
      channel_id VARCHAR(32) NOT NULL PRIMARY KEY,
      recent_keys JSON NOT NULL,
      updated_at DATETIME(3) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS community_members (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      token CHAR(48) NOT NULL,
      handle VARCHAR(32) NOT NULL,
      display_name VARCHAR(64) NOT NULL,
      avatar_url VARCHAR(512) NOT NULL DEFAULT '',
      bio VARCHAR(255) NOT NULL DEFAULT '',
      email VARCHAR(255) NULL,
      google_sub VARCHAR(64) NULL,
      password_hash VARCHAR(255) NULL,
      auth_provider VARCHAR(16) NOT NULL DEFAULT 'local',
      points INT NOT NULL DEFAULT 0,
      tip_balance INT NOT NULL DEFAULT 0,
      checkin_streak INT NOT NULL DEFAULT 0,
      last_checkin_day CHAR(10) NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_community_token (token),
      UNIQUE KEY uk_community_handle (handle),
      UNIQUE KEY uk_community_email (email),
      UNIQUE KEY uk_community_google_sub (google_sub),
      KEY idx_community_points (points DESC)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  for (const col of [
    "ADD COLUMN email VARCHAR(255) NULL AFTER bio",
    "ADD COLUMN google_sub VARCHAR(64) NULL AFTER email",
    "ADD COLUMN password_hash VARCHAR(255) NULL AFTER google_sub",
    "ADD COLUMN auth_provider VARCHAR(16) NOT NULL DEFAULT 'local' AFTER password_hash",
    "ADD COLUMN membership_plan VARCHAR(32) NULL AFTER auth_provider",
    "ADD COLUMN membership_expires_at DATETIME(3) NULL AFTER membership_plan",
    "ADD COLUMN telegram_user_id VARCHAR(32) NULL AFTER google_sub",
    "ADD COLUMN telegram_username VARCHAR(64) NULL AFTER telegram_user_id",
    "ADD COLUMN member_uid CHAR(16) NULL AFTER telegram_username",
    "ADD COLUMN role VARCHAR(16) NOT NULL DEFAULT 'user' AFTER member_uid",
  ]) {
    try {
      await pool.query(`ALTER TABLE community_members ${col}`);
    } catch {
      /* 列已存在 */
    }
  }
  for (const idx of [
    "ADD UNIQUE KEY uk_community_email (email)",
    "ADD UNIQUE KEY uk_community_google_sub (google_sub)",
    "ADD UNIQUE KEY uk_community_telegram_user_id (telegram_user_id)",
  ]) {
    try {
      await pool.query(`ALTER TABLE community_members ${idx}`);
    } catch {
      /* 索引已存在 */
    }
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS community_admin_audit (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      admin_member_id BIGINT NOT NULL,
      action VARCHAR(64) NOT NULL,
      target_member_id BIGINT NULL,
      detail_json JSON NULL,
      client_ip VARCHAR(64) NOT NULL DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      KEY idx_community_admin_audit_time (id DESC)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  try {
    await pool.query(`ALTER TABLE community_members ADD UNIQUE KEY uk_community_member_uid (member_uid)`);
  } catch {
    /* 索引已存在 */
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS community_password_resets (
      email VARCHAR(255) NOT NULL PRIMARY KEY,
      code_hash VARCHAR(128) NOT NULL,
      expires_at DATETIME(3) NOT NULL,
      attempt_count INT NOT NULL DEFAULT 0,
      last_sent_at DATETIME(3) NOT NULL,
      created_at DATETIME(3) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS community_posts (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      member_id BIGINT NOT NULL,
      content TEXT NOT NULL,
      like_count INT NOT NULL DEFAULT 0,
      comment_count INT NOT NULL DEFAULT 0,
      created_at DATETIME(3) NOT NULL,
      KEY idx_community_posts_time (id DESC),
      KEY idx_community_posts_member (member_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS community_comments (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      post_id BIGINT NOT NULL,
      member_id BIGINT NOT NULL,
      content TEXT NOT NULL,
      created_at DATETIME(3) NOT NULL,
      KEY idx_community_comments_post (post_id, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS community_likes (
      post_id BIGINT NOT NULL,
      member_id BIGINT NOT NULL,
      created_at DATETIME(3) NOT NULL,
      PRIMARY KEY (post_id, member_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS community_checkins (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      member_id BIGINT NOT NULL,
      day CHAR(10) NOT NULL,
      points_earned INT NOT NULL DEFAULT 0,
      streak INT NOT NULL DEFAULT 1,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_community_checkin (member_id, day),
      KEY idx_community_checkin_day (day)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS community_tips (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      from_member_id BIGINT NOT NULL,
      to_member_id BIGINT NOT NULL,
      amount INT NOT NULL,
      message VARCHAR(255) NOT NULL DEFAULT '',
      zone VARCHAR(32) NOT NULL DEFAULT 'plaza',
      created_at DATETIME(3) NOT NULL,
      KEY idx_community_tips_time (id DESC)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS community_chat_messages (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      member_id BIGINT NOT NULL,
      msg_type VARCHAR(16) NOT NULL DEFAULT 'text',
      content TEXT NOT NULL,
      media_url VARCHAR(512) NOT NULL DEFAULT '',
      meta_json JSON NULL,
      created_at DATETIME(3) NOT NULL,
      KEY idx_community_chat_time (id DESC),
      KEY idx_community_chat_member (member_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  try {
    await pool.query(`ALTER TABLE community_chat_messages ADD COLUMN meta_json JSON NULL AFTER media_url`);
  } catch {
    /* 列已存在 */
  }

  await pool.query(`
    CREATE TABLE IF NOT EXISTS community_feed_messages (
      id BIGINT AUTO_INCREMENT PRIMARY KEY,
      feed_type VARCHAR(16) NOT NULL,
      channel_id VARCHAR(64) NULL,
      channel_name VARCHAR(128) NULL,
      card_id BIGINT NULL,
      tweet_id VARCHAR(32) NULL,
      author_key VARCHAR(64) NULL,
      author_handle VARCHAR(64) NULL,
      author_name VARCHAR(128) NULL,
      author_avatar VARCHAR(512) NULL,
      content TEXT NOT NULL,
      raw_content TEXT NULL,
      parsed_json JSON NULL,
      meta_json JSON NULL,
      created_at DATETIME(3) NOT NULL,
      KEY idx_community_feed_type_time (feed_type, id DESC),
      KEY idx_community_feed_card (card_id),
      KEY idx_community_feed_tweet (tweet_id),
      KEY idx_community_feed_author (author_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS community_twitter_authors (
      author_key VARCHAR(64) NOT NULL PRIMARY KEY,
      handle VARCHAR(64) NOT NULL DEFAULT '',
      display_name VARCHAR(128) NOT NULL DEFAULT '',
      avatar_url VARCHAR(512) NOT NULL DEFAULT '',
      note VARCHAR(255) NOT NULL DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      KEY idx_community_tw_author_handle (handle)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS twitter_seen_tweets (
      tweet_id VARCHAR(32) NOT NULL PRIMARY KEY,
      list_id VARCHAR(128) NOT NULL,
      author_handle VARCHAR(64) NULL,
      author_name VARCHAR(128) NULL,
      text TEXT NULL,
      tweet_url VARCHAR(512) NULL,
      tweet_at DATETIME(3) NULL,
      fetched_at DATETIME(3) NOT NULL,
      telegram_sent_at DATETIME(3) NULL,
      KEY idx_twitter_list_fetched (list_id, fetched_at),
      KEY idx_twitter_fetched (fetched_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  log.info(
    "表 frames / discord_* / community_* / twitter_seen_tweets / community_feed_* 就绪"
  );

  const insertFrameSql = `
    INSERT IGNORE INTO frames (received_at, payload_hash, opcode, request_id, raw_payload, parsed_json, parse_error)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `;

  const insertMsgSql = `
    INSERT INTO discord_messages (
      message_id, guild_id, guild_name, channel_id, channel_name, author_id, created_at_ms,
      content, author_username, author_global_name, author_avatar, event_type, source, raw_json, received_at,
      deleted_at, deleted_reason
    ) VALUES ?
    ON DUPLICATE KEY UPDATE
      guild_id = IF(VALUES(guild_id) != '', VALUES(guild_id), guild_id),
      guild_name = COALESCE(VALUES(guild_name), guild_name),
      channel_id = IF(VALUES(channel_id) != '', VALUES(channel_id), channel_id),
      channel_name = COALESCE(VALUES(channel_name), channel_name),
      author_id = IF(VALUES(author_id) != '', VALUES(author_id), author_id),
      content = VALUES(content),
      author_username = COALESCE(VALUES(author_username), author_username),
      author_global_name = COALESCE(VALUES(author_global_name), author_global_name),
      author_avatar = COALESCE(VALUES(author_avatar), author_avatar),
      event_type = VALUES(event_type),
      source = VALUES(source),
      raw_json = VALUES(raw_json),
      received_at = VALUES(received_at),
      deleted_at = VALUES(deleted_at),
      deleted_reason = VALUES(deleted_reason),
      created_at_ms = CASE
        WHEN COALESCE(created_at_ms, 0) <= 0 AND COALESCE(VALUES(created_at_ms), 0) > 0 THEN VALUES(created_at_ms)
        WHEN COALESCE(VALUES(created_at_ms), 0) > COALESCE(created_at_ms, 0) THEN VALUES(created_at_ms)
        ELSE created_at_ms
      END
  `;

  /**
   * @param {{ receivedAt: string, payloadHash: string, opcode: number|null, requestId: string|null, rawPayload: Buffer, parsedJson: string|null, parseError: string|null }} row
   */
  async function insertFrame(row) {
    let parsedValue = null;
    if (row.parsedJson) {
      try {
        parsedValue = JSON.parse(row.parsedJson);
      } catch {
        parsedValue = row.parsedJson;
      }
    }
    const rawText =
      row.rawPayload instanceof Buffer
        ? bufferToPlainPayloadText(row.rawPayload)
        : row.rawPayload != null
          ? String(row.rawPayload)
          : null;
    const [result] = await pool.execute(insertFrameSql, [
      isoToMysqlDatetime3(row.receivedAt),
      row.payloadHash,
      row.opcode ?? null,
      row.requestId,
      rawText,
      parsedValue,
      row.parseError,
    ]);
    const affected = /** @type {import("mysql2").ResultSetHeader} */ (result).affectedRows ?? 0;
    return { inserted: affected > 0, duplicate: affected === 0 };
  }

  /**
   * @param {Array<{
   *   messageId: string;
   *   guildId?: string;
   *   guildName?: string | null;
   *   channelId?: string;
   *   channelName?: string | null;
   *   authorId?: string;
   *   createdAtMs?: number;
   *   content?: string;
   *   authorUsername?: string | null;
   *   authorGlobalName?: string | null;
   *   authorAvatar?: string | null;
   *   eventType?: string;
   *   source?: string;
   *   rawJson?: unknown;
   *   receivedAt?: string;
   * }>} rows
   */
  async function insertDiscordMessagesBatch(rows) {
    const valid = rows.filter((r) => r?.messageId);
    if (!valid.length) return { inserted: 0, duplicate: 0, insertedRows: [] };

    const ids = valid.map((r) => String(r.messageId));
    /** @type {Map<string, string>} */
    const existingSourceById = new Map();
    if (ids.length) {
      const [existingRows] = await pool.query(
        `SELECT message_id, source FROM discord_messages WHERE message_id IN (?)`,
        [ids]
      );
      for (const row of existingRows) {
        existingSourceById.set(String(row.message_id), String(row.source ?? ""));
      }
    }
    const partitioned = partitionIncomingDiscordMessages(existingSourceById, valid);
    const toWrite = partitioned.keep;
    if (partitioned.preservedKolvip.length) {
      log.info(
        `Discord upsert 保留巨鲸消息 ${partitioned.preservedKolvip.length} 条（不覆盖 kolvip_*）`
      );
    }
    if (!toWrite.length) {
      return { inserted: 0, duplicate: 0, insertedRows: [], preservedKolvip: partitioned.preservedKolvip.length };
    }
    const insertedRows = toWrite.filter((r) => !existingSourceById.has(String(r.messageId)));

    const now = isoToMysqlDatetime3(new Date().toISOString());
    const nowIso = new Date().toISOString();
    /** @type {unknown[][]} */
    const tuples = toWrite.map((r) => {
      const soft = softDeleteFieldsForDiscordMessage(r.channelId, r.source, nowIso);
      return [
        r.messageId,
        r.guildId ?? "",
        r.guildName ?? null,
        r.channelId ?? "",
        r.channelName ?? null,
        r.authorId ?? "",
        Number(r.createdAtMs) || 0,
        r.content ?? "",
        r.authorUsername ?? null,
        r.authorGlobalName ?? null,
        r.authorAvatar ?? null,
        r.eventType ?? "MESSAGE_CREATE",
        r.source ?? "gateway_ws",
        serializeRawJsonColumnForMysql(r.rawJson),
        isoToMysqlDatetime3(r.receivedAt ?? nowIso) || now,
        soft.deletedAt ? isoToMysqlDatetime3(soft.deletedAt) : null,
        soft.deletedReason,
      ];
    });

    await pool.query(insertMsgSql, [tuples]);

    // 批量 upsert channels（按 channelId 去重，每 channel 只保留最新一条）
    /** @type {Map<string, {channelId:string, guildId:string, name:string, preview:string|null, atMs:number, receivedAt:string}>} */
    const channelMap = new Map();
    for (const r of toWrite) {
      if (!r.channelId) continue;
      if (!shouldIndexDiscordChannelForMessage(r)) continue;
      const atMs = Number(r.createdAtMs) || 0;
      const key = r.channelId;
      if (!channelMap.has(key) || atMs > channelMap.get(key).atMs) {
        channelMap.set(key, {
          channelId: r.channelId,
          guildId: r.guildId ?? "",
          name: (() => {
            const cid = String(r.channelId ?? "").trim();
            let n = String(r.channelName ?? "").trim();
            if (isPlaceholderDiscordChannelName(n, cid)) n = "";
            return n;
          })(),
          preview: String(r.content ?? "").replace(/\s+/g, " ").trim().slice(0, 200) || null,
          atMs,
          receivedAt: r.receivedAt ?? new Date().toISOString(),
        });
      }
    }
    if (channelMap.size) {
      const channelTuples = [...channelMap.values()].map((c) => [
        c.channelId, c.guildId, c.name, 0, c.preview, c.atMs,
        isoToMysqlDatetime3(c.receivedAt),
      ]);
      const placeholders = channelTuples.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ");
      await pool.execute(
        `INSERT INTO discord_channels (channel_id, guild_id, name, channel_type, last_message_preview, last_message_at_ms, updated_at)
         VALUES ${placeholders}
         ON DUPLICATE KEY UPDATE
           guild_id = IF(VALUES(guild_id) != '', VALUES(guild_id), guild_id),
           name = CASE
             WHEN VALUES(name) = '' THEN name
             WHEN VALUES(name) IN ('___hidden___', 'hidden', '#hidden', '(hidden)', 'unknown', '未命名频道')
               AND name <> ''
               AND name NOT IN ('___hidden___', 'hidden', '#hidden', '(hidden)', 'unknown', '未命名频道')
               THEN name
             ELSE VALUES(name)
           END,
           last_message_preview = IF(
             VALUES(last_message_at_ms) >= COALESCE(last_message_at_ms, 0),
             VALUES(last_message_preview),
             last_message_preview
           ),
           last_message_at_ms = GREATEST(COALESCE(last_message_at_ms, 0), VALUES(last_message_at_ms)),
           updated_at = VALUES(updated_at)`,
        channelTuples.flat()
      );
    }

    return {
      inserted: insertedRows.length,
      duplicate: toWrite.length - insertedRows.length,
      insertedRows,
      preservedKolvip: partitioned.preservedKolvip.length,
    };
  }

  /**
   * @param {string[]} messageIds
   * @returns {Promise<Set<string>>}
   */
  async function findExistingDiscordMessageIds(messageIds) {
    const ids = messageIds.map((id) => String(id ?? "").trim()).filter(Boolean);
    if (!ids.length) return new Set();
    const [rows] = await pool.query(
      `SELECT message_id FROM discord_messages WHERE message_id IN (?)`,
      [ids]
    );
    return new Set(rows.map((r) => String(r.message_id)));
  }

  /**
   * @param {Array<{ guildId: string, name: string, icon?: string | null, iconUrl?: string }>} rows
   */
  async function upsertDiscordGuildsBatch(rows) {
    const valid = rows.filter((r) => r?.guildId);
    if (!valid.length) return 0;
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const tuples = valid.map((r) => [
      r.guildId,
      r.name ?? "",
      r.icon ?? null,
      r.iconUrl ?? null,
      now,
    ]);
    const placeholders = tuples.map(() => "(?, ?, ?, ?, ?)").join(", ");
    const flat = tuples.flat();
    await pool.execute(
      `INSERT INTO discord_guilds (guild_id, name, icon_hash, icon_url, updated_at)
       VALUES ${placeholders}
       ON DUPLICATE KEY UPDATE
         name = IF(VALUES(name) != '', VALUES(name), name),
         icon_hash = COALESCE(VALUES(icon_hash), icon_hash),
         icon_url = COALESCE(VALUES(icon_url), icon_url),
         updated_at = VALUES(updated_at)`,
      flat
    );
    return valid.length;
  }

  /**
   * @param {Array<{ channelId: string, guildId: string, name: string, type?: number }>} rows
   */
  async function upsertDiscordChannelsBatch(rows) {
    const valid = rows.filter((r) => r?.channelId);
    if (!valid.length) return 0;
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const tuples = valid.map((r) => {
      const cid = String(r.channelId ?? "").trim();
      let name = String(r.name ?? "").trim();
      if (isPlaceholderDiscordChannelName(name, cid)) name = "";
      return [cid, r.guildId ?? "", name, Number(r.type) || 0, now];
    });
    const placeholders = tuples.map(() => "(?, ?, ?, ?, ?)").join(", ");
    const flat = tuples.flat();
    await pool.execute(
      `INSERT INTO discord_channels (channel_id, guild_id, name, channel_type, updated_at)
       VALUES ${placeholders}
       ON DUPLICATE KEY UPDATE
         guild_id = IF(VALUES(guild_id) != '', VALUES(guild_id), guild_id),
         name = CASE
           WHEN VALUES(name) = '' THEN name
           WHEN VALUES(name) IN ('___hidden___', 'hidden', '#hidden', '(hidden)', 'unknown', '未命名频道')
             AND name <> ''
             AND name NOT IN ('___hidden___', 'hidden', '#hidden', '(hidden)', 'unknown', '未命名频道')
             THEN name
           ELSE VALUES(name)
         END,
         channel_type = VALUES(channel_type),
         updated_at = VALUES(updated_at)`,
      flat
    );
    return valid.length;
  }

  /**
   * @param {Array<{ channelId: string, iconUrl?: string }>} rows
   */
  async function upsertDiscordChannelIcons(rows) {
    const valid = rows.filter((r) => r?.channelId && String(r.iconUrl ?? "").trim());
    if (!valid.length) return 0;
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const tuples = valid.map((r) => [
      String(r.channelId).trim(),
      String(r.iconUrl).trim().slice(0, 512),
      now,
    ]);
    await pool.query(
      `INSERT INTO discord_channels (channel_id, guild_id, name, channel_type, icon_url, updated_at)
       VALUES ${tuples.map(() => "(?, '', '', 0, ?, ?)").join(", ")}
       ON DUPLICATE KEY UPDATE
         icon_url = IF(VALUES(icon_url) != '', VALUES(icon_url), icon_url),
         updated_at = VALUES(updated_at)`,
      tuples.flat()
    );
    return valid.length;
  }

  /** @param {string[]} channelIds */
  async function listDiscordChannelIcons(channelIds) {
    const ids = [...new Set(channelIds.map((id) => String(id).trim()).filter(Boolean))];
    if (!ids.length) return new Map();
    const [rows] = await pool.query(
      `SELECT channel_id, icon_url FROM discord_channels WHERE channel_id IN (?) AND COALESCE(icon_url, '') != ''`,
      [ids]
    );
    /** @type {Map<string, string>} */
    const out = new Map();
    for (const row of rows) {
      out.set(String(row.channel_id), String(row.icon_url));
    }
    return out;
  }

  /** 清理误把 channel_id 写入 discord_guilds 的历史脏数据 */
  async function purgeMisclassifiedGuilds() {
    const [r] = await pool.execute(`
      DELETE FROM discord_guilds
      WHERE guild_id IN (
        SELECT channel_id FROM (
          SELECT channel_id FROM discord_channels
        ) AS misclassified
      )
    `);
    return Number(r?.affectedRows ?? 0);
  }

  /** @param {string} channelId */
  async function getChannelMeta(channelId) {
    const cid = String(channelId ?? "").trim();
    if (!cid) return null;
    const [rows] = await pool.query(
      `SELECT channel_id, guild_id, name FROM discord_channels WHERE channel_id = ? LIMIT 1`,
      [cid]
    );
    if (rows[0]) return rows[0];
    const [msgRows] = await pool.query(
      `SELECT channel_id, guild_id, channel_name AS name
       FROM discord_messages
       WHERE channel_id = ? AND guild_id != ''
       ORDER BY created_at_ms DESC
       LIMIT 1`,
      [cid]
    );
    return msgRows[0] ?? null;
  }

  async function listDiscordGuilds() {
    const [primary] = await pool.query(`
      SELECT g.guild_id, g.name, g.icon_hash, g.icon_url, g.updated_at,
             (SELECT COUNT(*) FROM discord_channels c WHERE c.guild_id = g.guild_id) AS channel_count
      FROM discord_guilds g
      WHERE g.guild_id NOT IN (SELECT channel_id FROM discord_channels)
    `);
    const seen = new Set(primary.map((r) => String(r.guild_id)));
    const [inferred] = await pool.query(`
      SELECT ig.guild_id,
             COALESCE(NULLIF(g.name, ''), NULLIF(ig.guild_name, ''), CONCAT('Server ', RIGHT(ig.guild_id, 6))) AS name,
             g.icon_hash,
             g.icon_url,
             COALESCE(g.updated_at, NOW(3)) AS updated_at,
             (SELECT COUNT(*) FROM discord_channels c WHERE c.guild_id = ig.guild_id) AS channel_count
      FROM (
        SELECT guild_id, NULL AS guild_name FROM discord_channels WHERE guild_id != ''
        UNION
        SELECT guild_id,
          SUBSTRING_INDEX(GROUP_CONCAT(guild_name ORDER BY created_at_ms DESC SEPARATOR '\\\\0'), '\\\\0', 1) AS guild_name
        FROM discord_messages WHERE guild_id != '' GROUP BY guild_id
      ) AS ig
      LEFT JOIN discord_guilds g ON g.guild_id = ig.guild_id
      WHERE ig.guild_id NOT IN (SELECT channel_id FROM discord_channels)
    `);
    /** @type {typeof primary} */
    const merged = [...primary];
    for (const row of inferred) {
      const gid = String(row.guild_id ?? "");
      if (!gid || seen.has(gid)) continue;
      merged.push(row);
      seen.add(gid);
    }
    merged.sort((a, b) => String(a.name ?? "").localeCompare(String(b.name ?? ""), "zh-CN"));
    return merged;
  }

  async function listDiscordChannelsByGuild(guildId) {
    const gid = String(guildId ?? "").trim();
    if (!gid) return [];
    const [rows] = await pool.query(
      `SELECT channel_id, guild_id, name, channel_type, icon_url, last_message_preview, last_message_at_ms, updated_at
       FROM discord_channels WHERE guild_id = ? ORDER BY name ASC`,
      [gid]
    );
    const listed = rows.filter((r) => !kolvipScanVirtualChannelIdFrom(r.channel_id));
    if (listed.length) return listed;

    const [fromMsgs] = await pool.query(
      `SELECT channel_id, guild_id,
              SUBSTRING_INDEX(GROUP_CONCAT(channel_name ORDER BY created_at_ms DESC SEPARATOR '\\0'), '\\0', 1) AS name,
              0 AS channel_type,
              SUBSTRING_INDEX(GROUP_CONCAT(LEFT(content, 120) ORDER BY created_at_ms DESC SEPARATOR '\\0'), '\\0', 1) AS last_message_preview,
              MAX(created_at_ms) AS last_message_at_ms,
              MAX(received_at) AS updated_at
       FROM discord_messages
       WHERE guild_id = ? AND channel_id NOT LIKE 'kolvip-scan-%'
       GROUP BY channel_id, guild_id
       ORDER BY name ASC`,
      [gid]
    );
    return fromMsgs.filter((r) => !kolvipScanVirtualChannelIdFrom(r.channel_id));
  }

  async function listRecentMessages(limit = 120, filters = {}, { includeRaw = true } = {}) {
    const lim = Math.min(500, Math.max(1, limit));
    const ch = String(filters.channelId ?? "").trim();
    const gid = String(filters.guildId ?? "").trim();
    const orderAsc = String(filters.order ?? "").toLowerCase() === "asc";
    const orderSql = orderAsc ? "ASC" : "DESC";
    const rawCol = includeRaw ? ", raw_json" : "";

    /** @type {unknown[]} */
    const params = [];
    const where = [];
    if (ch) {
      where.push("channel_id = ?");
      params.push(ch);
    }
    if (gid) {
      where.push("guild_id = ?");
      params.push(gid);
    }
    const fromMs = Number(filters.fromMs);
    if (Number.isFinite(fromMs) && fromMs > 0) {
      where.push("created_at_ms >= ?");
      params.push(fromMs);
    }
    const beforeMessageId = String(filters.beforeMessageId ?? filters.before ?? "").trim();
    if (beforeMessageId) {
      if (isDiscordSnowflakeMessageId(beforeMessageId)) {
        where.push("CAST(message_id AS UNSIGNED) < CAST(? AS UNSIGNED)");
        params.push(beforeMessageId);
      } else {
        where.push(`(
          created_at_ms < (SELECT created_at_ms FROM discord_messages WHERE message_id = ? LIMIT 1)
          OR (
            created_at_ms = (SELECT created_at_ms FROM discord_messages WHERE message_id = ? LIMIT 1)
            AND message_id < ?
          )
        )`);
        params.push(beforeMessageId, beforeMessageId, beforeMessageId);
      }
    }
    if (!filters.includeDeleted) {
      where.push("deleted_at IS NULL");
    }
    const visibility = kolvipShowListVisibilityWhere();
    if (visibility.sql) {
      where.push(visibility.sql);
      params.push(...visibility.params);
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const [rows] = await pool.query(
      `SELECT message_id, guild_id, guild_name, channel_id, channel_name, author_id, created_at_ms, content,
              author_username, author_global_name, author_avatar, event_type, source, received_at${rawCol}
       FROM discord_messages ${whereSql}
       ORDER BY created_at_ms ${orderSql}, CAST(message_id AS UNSIGNED) ${orderSql}, message_id ${orderSql}
       LIMIT ${lim}`,
      params
    );
    return rows;
  }

  /**
   * @param {string} channelId
   * @param {{ fromMs?: number }} [opts]
   */
  /** @param {string} messageId */
  async function getDiscordMessageRawJson(messageId) {
    const mid = String(messageId ?? "").trim();
    if (!mid) return null;
    const [rows] = await pool.query(
      `SELECT raw_json FROM discord_messages WHERE message_id = ? LIMIT 1`,
      [mid]
    );
    const raw = rows[0]?.raw_json;
    if (raw == null) return null;
    if (typeof raw === "string") {
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    }
    return raw;
  }

  /**
   * @param {string} channelId
   * @param {{ fromMs?: number }} [opts]
   */
  async function getOldestDiscordMessageIdForChannel(channelId, opts = {}) {
    const cid = String(channelId ?? "").trim();
    if (!cid) return "";
    const exclude = sqlExcludeKolvipRows();
    const params = [cid, ...exclude.params];
    let fromSql = "";
    const fromMs = Number(opts.fromMs);
    if (Number.isFinite(fromMs) && fromMs > 0) {
      fromSql = " AND created_at_ms >= ?";
      params.push(fromMs);
    }
    const [rows] = await pool.query(
      `SELECT message_id FROM discord_messages
       WHERE channel_id = ? AND ${exclude.sql}${fromSql}
       ORDER BY CAST(message_id AS UNSIGNED) ASC
       LIMIT 1`,
      params
    );
    return rows[0]?.message_id != null ? String(rows[0].message_id) : "";
  }

  /** @param {string} channelId */
  async function getOldestDiscordMessageRowForChannel(channelId) {
    const cid = String(channelId ?? "").trim();
    if (!cid) return null;
    const exclude = sqlExcludeKolvipRows();
    const [rows] = await pool.query(
      `SELECT message_id, created_at_ms FROM discord_messages
       WHERE channel_id = ? AND ${exclude.sql}
       ORDER BY CAST(message_id AS UNSIGNED) ASC
       LIMIT 1`,
      [cid, ...exclude.params],
    );
    return rows[0] ?? null;
  }

  /**
   * @param {string} channelId
   * @param {number} fromMs
   * @param {number} toMs
   * @param {number} [limit]
   */
  async function listDiscordMessagesInTimeRange(channelId, fromMs, toMs, limit = 12_000) {
    const cid = String(channelId ?? "").trim();
    if (!cid) return [];
    const lim = Math.min(20_000, Math.max(1, Number(limit) || 12_000));
    const f = Number(fromMs) || 0;
    const t = Number(toMs) || 0;
    const exclude = sqlExcludeKolvipRows();
    /** @type {unknown[]} */
    const params = [cid, ...exclude.params];
    let timeSql = "";
    if (f > 0 && t > 0) {
      timeSql = " AND created_at_ms >= ? AND created_at_ms <= ?";
      params.push(f, t);
    } else if (f > 0) {
      timeSql = " AND created_at_ms >= ?";
      params.push(f);
    } else if (t > 0) {
      timeSql = " AND created_at_ms <= ?";
      params.push(t);
    }
    const [rows] = await pool.query(
      `SELECT message_id, guild_id, guild_name, channel_id, channel_name, author_id, created_at_ms, content,
              author_username, author_global_name, author_avatar, event_type, source, raw_json
       FROM discord_messages
       WHERE channel_id = ? AND ${exclude.sql}${timeSql}
       ORDER BY CAST(message_id AS UNSIGNED) ASC
       LIMIT ${lim}`,
      params,
    );
    return rows;
  }

  /**
   * 将 created_at_ms=0 的历史行按 message_id / raw_json.timestamp 补全。
   * @param {string} channelId
   * @param {(patch: { repaired?: number; repairTotal?: number }) => void} [onProgress]
   */
  async function repairDiscordMessageCreatedAtForChannel(channelId, onProgress) {
    const cid = String(channelId ?? "").trim();
    if (!cid) return { updated: 0 };
    const [rows] = await pool.query(
      `SELECT message_id, created_at_ms, raw_json FROM discord_messages
       WHERE channel_id = ? AND COALESCE(created_at_ms, 0) <= 0
       LIMIT 8000`,
      [cid],
    );
    if (!rows?.length) return { updated: 0 };
    const total = rows.length;
    let updated = 0;
    for (const row of rows) {
      const ms = resolveDiscordMessageCreatedAtMs({
        created_at_ms: row.created_at_ms,
        messageId: row.message_id,
        raw_json: row.raw_json,
      });
      if (!ms) continue;
      await pool.execute(
        `UPDATE discord_messages SET created_at_ms = ? WHERE message_id = ? AND COALESCE(created_at_ms, 0) <= 0`,
        [ms, String(row.message_id)],
      );
      updated += 1;
      if (updated % 50 === 0 || updated === total) {
        onProgress?.({ repaired: updated, repairTotal: total });
        if (updated % 100 === 0) {
          await new Promise((r) => setTimeout(r, 0));
        }
      }
    }
    return { updated };
  }

  /** @param {string} channelId */
  async function getDiscordChannelShowHistoryCache(channelId) {
    const cid = String(channelId ?? "").trim();
    if (!cid) return { warmedAtMs: 0, oldestMessageId: "" };
    const [rows] = await pool.query(
      `SELECT show_history_warmed_at, show_history_oldest_message_id
       FROM discord_channels WHERE channel_id = ? LIMIT 1`,
      [cid]
    );
    const row = rows[0];
    if (!row) return { warmedAtMs: 0, oldestMessageId: "" };
    const warmedAt = row.show_history_warmed_at;
    const warmedAtMs =
      warmedAt instanceof Date
        ? warmedAt.getTime()
        : warmedAt
          ? new Date(warmedAt).getTime()
          : 0;
    return {
      warmedAtMs: Number.isFinite(warmedAtMs) ? warmedAtMs : 0,
      oldestMessageId: String(row.show_history_oldest_message_id ?? "").trim(),
    };
  }

  /**
   * REST/CDP 采集后合并「已预热到多旧」标记（取更小 snowflake）。
   * @param {string} channelId
   * @param {{ oldestMessageId?: string, messageIds?: string[] }} patch
   */
  async function mergeDiscordChannelShowHistoryCache(channelId, patch = {}) {
    const cid = String(channelId ?? "").trim();
    if (!cid) return;
    let candidate = String(patch.oldestMessageId ?? "").trim();
    if (Array.isArray(patch.messageIds)) {
      for (const id of patch.messageIds) {
        candidate = minDiscordSnowflakeId(candidate, String(id ?? "").trim());
      }
    }
    if (!candidate) return;

    const now = isoToMysqlDatetime3(new Date().toISOString());
    const cur = await getDiscordChannelShowHistoryCache(cid);
    const oldest = minDiscordSnowflakeId(cur.oldestMessageId, candidate);
    await pool.execute(
      `INSERT INTO discord_channels (channel_id, guild_id, name, channel_type, updated_at, show_history_warmed_at, show_history_oldest_message_id)
       VALUES (?, '', '', 0, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         show_history_warmed_at = VALUES(show_history_warmed_at),
         show_history_oldest_message_id = IF(
           show_history_oldest_message_id IS NULL OR show_history_oldest_message_id = '',
           VALUES(show_history_oldest_message_id),
           LEAST(CAST(show_history_oldest_message_id AS UNSIGNED), CAST(VALUES(show_history_oldest_message_id) AS UNSIGNED))
         ),
         updated_at = VALUES(updated_at)`,
      [cid, now, now, oldest]
    );
  }

  /**
   * 仅更新预热时间（kolvip 虚拟频道等，无 Discord 雪花 id 时仍可减少源站补拉）。
   * @param {string} channelId
   * @param {string} [oldestMessageId]
   */
  async function markDiscordChannelShowHistoryWarmed(channelId, oldestMessageId = "") {
    const cid = String(channelId ?? "").trim();
    if (!cid) return;
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const oldest = String(oldestMessageId ?? "").trim();
    if (!oldest) {
      await pool.execute(
        `INSERT INTO discord_channels (channel_id, guild_id, name, channel_type, updated_at, show_history_warmed_at)
         VALUES (?, '', '', 0, ?, ?)
         ON DUPLICATE KEY UPDATE show_history_warmed_at = VALUES(show_history_warmed_at), updated_at = VALUES(updated_at)`,
        [cid, now, now]
      );
      return;
    }
    const cur = await getDiscordChannelShowHistoryCache(cid);
    const mergedOldest = minDiscordSnowflakeId(cur.oldestMessageId, oldest);
    await pool.execute(
      `INSERT INTO discord_channels (channel_id, guild_id, name, channel_type, updated_at, show_history_warmed_at, show_history_oldest_message_id)
       VALUES (?, '', '', 0, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         show_history_warmed_at = VALUES(show_history_warmed_at),
         show_history_oldest_message_id = VALUES(show_history_oldest_message_id),
         updated_at = VALUES(updated_at)`,
      [cid, now, now, mergedOldest]
    );
  }

  async function listRecentFrames(limit = 120) {
    const lim = Math.min(500, Math.max(1, limit));
    const [rows] = await pool.query(
      `SELECT id, received_at, payload_hash, opcode, request_id, parsed_json, parse_error
       FROM frames ORDER BY id DESC LIMIT ${lim}`
    );
    return rows;
  }

  async function listChannelTextCaches() {
    const [rows] = await pool.query(
      `SELECT channel_id, recent_texts, updated_at FROM discord_channel_text_cache`
    );
    return rows;
  }

  /**
   * @param {string} channelId
   * @param {string[]} texts
   */
  async function upsertChannelTextCache(channelId, texts) {
    const cid = String(channelId ?? "").trim();
    if (!cid) return;
    const now = isoToMysqlDatetime3(new Date().toISOString());
    await pool.execute(
      `INSERT INTO discord_channel_text_cache (channel_id, recent_texts, updated_at)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE recent_texts = VALUES(recent_texts), updated_at = VALUES(updated_at)`,
      [cid, JSON.stringify(texts.slice(0, 5)), now]
    );
  }

  async function listChannelMessageDedupCaches() {
    const [rows] = await pool.query(
      `SELECT channel_id, recent_keys, updated_at FROM discord_channel_message_dedup`
    );
    return rows;
  }

  /**
   * @param {string} channelId
   * @param {string[]} keys
   */
  async function upsertChannelMessageDedupCache(channelId, keys) {
    const cid = String(channelId ?? "").trim();
    if (!cid) return;
    const now = isoToMysqlDatetime3(new Date().toISOString());
    await pool.execute(
      `INSERT INTO discord_channel_message_dedup (channel_id, recent_keys, updated_at)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE recent_keys = VALUES(recent_keys), updated_at = VALUES(updated_at)`,
      [cid, JSON.stringify(keys.slice(0, 3)), now]
    );
  }

  /**
   * @param {{
   *   messageId: string;
   *   channelId: string;
   *   guildId?: string;
   *   sourceTextHash: string;
   *   rawContent: string;
   *   parsedJson?: unknown;
   *   cardsByStyle: Record<string, string>;
   *   status?: string;
   *   expiresAt?: string | null;
   *   executionJson?: unknown;
   *   source?: string;
   *   note?: string | null;
   *   sourceType?: string;
   *   sourceRef?: string | null;
   *   symbol?: string | null;
   *   cardFieldsJson?: unknown;
   *   signalAt?: string | null;
   *   verifyMode?: string;
   *   assetClass?: string;
   * }} row
   */
  async function insertSignalCard(row) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const messageId = String(row.messageId ?? "").trim();
    if (!messageId) throw new Error("insertSignalCard: messageId 为空");
    let displayNo = null;
    try {
      displayNo = await allocateDisplayNoFromPool(pool);
    } catch {
      displayNo = null;
    }
    const [result] = await pool.execute(
      `INSERT INTO discord_signal_cards (
         display_no, message_id, channel_id, guild_id, source_text_hash, raw_content,
         parsed_json, cards_by_style, card_fields_json, status, expires_at, note, execution_json, source,
         source_type, source_ref, symbol, signal_at, verify_mode, asset_class,
         created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         channel_id = VALUES(channel_id),
         source_text_hash = VALUES(source_text_hash),
         raw_content = VALUES(raw_content),
         parsed_json = VALUES(parsed_json),
         cards_by_style = VALUES(cards_by_style),
         card_fields_json = card_fields_json,
         note = COALESCE(VALUES(note), note),
         execution_json = COALESCE(VALUES(execution_json), execution_json),
         source = IF(VALUES(source) != 'auto', VALUES(source), source),
         source_type = IF(VALUES(source_type) != 'discord', VALUES(source_type), source_type),
         source_ref = COALESCE(VALUES(source_ref), source_ref),
         symbol = COALESCE(VALUES(symbol), symbol),
         signal_at = COALESCE(VALUES(signal_at), signal_at),
         verify_mode = COALESCE(VALUES(verify_mode), verify_mode),
         asset_class = COALESCE(VALUES(asset_class), asset_class),
         updated_at = VALUES(updated_at)`,
      [
        displayNo,
        messageId,
        row.channelId,
        row.guildId ?? "",
        row.sourceTextHash,
        row.rawContent,
        serializeRawJsonColumnForMysql(row.parsedJson),
        JSON.stringify(row.cardsByStyle ?? {}),
        serializeRawJsonColumnForMysql(row.cardFieldsJson),
        row.status ?? "active",
        row.expiresAt ? isoToMysqlDatetime3(row.expiresAt) : null,
        row.note ?? null,
        serializeRawJsonColumnForMysql(row.executionJson),
        row.source ?? "auto",
        row.sourceType ?? "discord",
        row.sourceRef ?? null,
        row.symbol ? String(row.symbol).toUpperCase() : null,
        row.signalAt ? isoToMysqlDatetime3(row.signalAt) : now,
        row.verifyMode ?? "3h",
        row.assetClass ?? "crypto",
        now,
        now,
      ]
    );
    const header = /** @type {import("mysql2").ResultSetHeader} */ (result);
    const insertId = extractSignalCardRowId(header.insertId);
    if (insertId) {
      const [rows] = await pool.query(`SELECT * FROM discord_signal_cards WHERE id = ? LIMIT 1`, [insertId]);
      if (rows[0]) return normalizeSignalCardRow(rows[0]);
    }
    const [rows] = await pool.query(
      `SELECT * FROM discord_signal_cards WHERE message_id = ? LIMIT 1`,
      [messageId]
    );
    if (rows[0]) return normalizeSignalCardRow(rows[0]);
    if (row.channelId && row.sourceTextHash) {
      const [byHash] = await pool.query(
        `SELECT * FROM discord_signal_cards WHERE channel_id = ? AND source_text_hash = ? ORDER BY id DESC LIMIT 1`,
        [row.channelId, row.sourceTextHash]
      );
      if (byHash[0]) return normalizeSignalCardRow(byHash[0]);
    }
    throw new Error(`insertSignalCard: 写入后未找到记录 message_id=${messageId}`);
  }

  /** @param {string} targetChannelId */
  async function migrateCoinActionPasteCards(targetChannelId) {
    const ch = String(targetChannelId ?? "").trim();
    if (!ch) return 0;
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const [result] = await pool.execute(
      `UPDATE discord_signal_cards
       SET channel_id = ?, updated_at = ?
       WHERE message_id LIKE 'yt-paste-%'
         AND channel_id != ?`,
      [ch, now, ch]
    );
    return Number(/** @type {import("mysql2").ResultSetHeader} */ (result).affectedRows) || 0;
  }

  /** @param {number} id */
  async function markSignalCardTelegramSent(id) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    await pool.execute(`UPDATE discord_signal_cards SET telegram_sent_at = ?, updated_at = ? WHERE id = ?`, [
      now,
      now,
      id,
    ]);
  }

  /** @param {number} id @returns {Promise<boolean>} 仅 telegram_sent_at 为空时可占用 */
  async function claimSignalCardTelegramSend(id) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const [result] = await pool.execute(
      `UPDATE discord_signal_cards SET telegram_sent_at = ?, updated_at = ? WHERE id = ? AND telegram_sent_at IS NULL`,
      [now, now, id],
    );
    return Number(/** @type {import("mysql2").ResultSetHeader} */ (result).affectedRows) > 0;
  }

  /** @param {number} id */
  async function releaseSignalCardTelegramSend(id) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    await pool.execute(
      `UPDATE discord_signal_cards SET telegram_sent_at = NULL, updated_at = ? WHERE id = ?`,
      [now, id],
    );
  }

  /**
   * @param {{ channelId?: string, status?: string, fromMs?: number, toMs?: number, sourceType?: string, sourceTypes?: string[], symbol?: string, includeChannelId?: boolean }} filters
   * @returns {{ where: string[], params: unknown[] }}
   */
  function buildSignalCardFilters(filters) {
    const ch = String(filters.channelId ?? "").trim();
    const status = String(filters.status ?? "").trim();
    const sourceTypes = Array.isArray(filters.sourceTypes)
      ? filters.sourceTypes.map((s) => String(s).trim().toLowerCase()).filter(Boolean)
      : [];
    const sourceType = String(filters.sourceType ?? "").trim().toLowerCase();
    const srcList = sourceTypes.length ? sourceTypes : sourceType ? [sourceType] : [];
    const symbol = String(filters.symbol ?? "").trim().toUpperCase();
    const fromMs = Number(filters.fromMs);
    const toMs = Number(filters.toMs);
    const includeChannelId = filters.includeChannelId !== false;
    /** @type {unknown[]} */
    const params = [];
    const where = [];
    if (includeChannelId && ch) {
      where.push("sc.channel_id = ?");
      params.push(ch);
    }
    if (status) {
      where.push("sc.status = ?");
      params.push(status);
    }
    if (srcList.length) {
      const parts = [];
      for (const st of srcList) {
        parts.push("(LOWER(sc.source_type) = ? OR LOWER(sc.source_type) LIKE ?)");
        params.push(st, `%:${st}`);
      }
      where.push(`(${parts.join(" OR ")})`);
    }
    if (symbol) {
      const sym = symbol.endsWith("USDT") ? symbol : `${symbol}USDT`;
      where.push("(sc.symbol = ? OR sc.symbol = ? OR sc.symbol LIKE ?)");
      params.push(sym, symbol.replace(/USDT$/, ""), `${symbol.replace(/USDT$/, "")}%`);
    }
    if (Number.isFinite(fromMs) && fromMs > 0 && Number.isFinite(toMs) && toMs > 0) {
      const range = buildSignalCardArchiveRangeSql(fromMs, toMs);
      if (range) {
        where.push(range.sql);
        params.push(...range.params);
      }
    } else {
      const cardTimeExpr = "COALESCE(sc.signal_at, sc.created_at)";
      if (Number.isFinite(fromMs) && fromMs > 0) {
        const from = msToMysqlDatetimeShanghai(fromMs);
        if (from) {
          where.push(`${cardTimeExpr} >= ?`);
          params.push(from);
        }
      }
      if (Number.isFinite(toMs) && toMs > 0) {
        const to = msToMysqlDatetimeShanghai(toMs);
        if (to) {
          where.push(`${cardTimeExpr} <= ?`);
          params.push(to);
        }
      }
    }
    const sinceId = Number(filters.sinceId);
    if (Number.isFinite(sinceId) && sinceId > 0) {
      where.push("sc.id > ?");
      params.push(sinceId);
    }
    const tgFrom = Number(filters.telegramPushedFromMs);
    const tgTo = Number(filters.telegramPushedToMs);
    if (Number.isFinite(tgFrom) && tgFrom > 0) {
      where.push("sc.telegram_sent_at IS NOT NULL");
      where.push("sc.telegram_sent_at >= ?");
      const from = msToMysqlDatetimeShanghai(tgFrom);
      if (from) params.push(from);
    }
    if (Number.isFinite(tgTo) && tgTo > 0) {
      where.push("sc.telegram_sent_at IS NOT NULL");
      where.push("sc.telegram_sent_at <= ?");
      const to = msToMysqlDatetimeShanghai(tgTo);
      if (to) params.push(to);
    }
    return { where, params };
  }

  async function getRecentSignalCardBySymbolChannel({ symbol, channelId, withinMs = 600_000 }) {
    const rows = await listRecentSignalCardsBySymbolChannel({
      symbol,
      channelId,
      withinMs,
      limit: 1,
    });
    return rows[0] ?? null;
  }

  /** @param {{ symbol: string, channelId: string, withinMs?: number, limit?: number, fromMs?: number }} opts */
  async function listRecentSignalCardsBySymbolChannel(opts) {
    const sym = String(opts.symbol ?? "").trim().toUpperCase();
    const ch = String(opts.channelId ?? "").trim();
    if (!sym || !ch) return [];
    const ms = Number(opts.withinMs);
    const fromMs =
      Number.isFinite(Number(opts.fromMs)) && Number(opts.fromMs) > 0
        ? Number(opts.fromMs)
        : Number.isFinite(ms) && ms > 0
          ? Date.now() - ms
          : Date.now() - 600_000;
    const lim = Math.min(50, Math.max(1, Number(opts.limit) || 10));
    const { where, params } = buildSignalCardFilters({
      channelId: ch,
      symbol: sym,
      fromMs,
    });
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const [rows] = await pool.query(
      `SELECT ${SIGNAL_CARD_SELECT}
       FROM discord_signal_cards sc
       ${SIGNAL_CARD_JOIN}
       ${whereSql} ORDER BY sc.id DESC LIMIT ${lim}`,
      params
    );
    return rows.map((r) => normalizeSignalCardRow(r));
  }

  /**
   * 同频道最近卡片（不按币种过滤），用于把「待补充」占位卡并进随后补上的币种。
   * @param {{ channelId: string, withinMs?: number, limit?: number, fromMs?: number }} opts
   */
  async function listRecentSignalCardsByChannel(opts) {
    const ch = String(opts.channelId ?? "").trim();
    if (!ch) return [];
    const ms = Number(opts.withinMs);
    const fromMs =
      Number.isFinite(Number(opts.fromMs)) && Number(opts.fromMs) > 0
        ? Number(opts.fromMs)
        : Number.isFinite(ms) && ms > 0
          ? Date.now() - ms
          : Date.now() - 600_000;
    const lim = Math.min(50, Math.max(1, Number(opts.limit) || 15));
    const { where, params } = buildSignalCardFilters({ channelId: ch, fromMs });
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const [rows] = await pool.query(
      `SELECT ${SIGNAL_CARD_SELECT}
       FROM discord_signal_cards sc
       ${SIGNAL_CARD_JOIN}
       ${whereSql} ORDER BY sc.id DESC LIMIT ${lim}`,
      params
    );
    return rows.map((r) => normalizeSignalCardRow(r));
  }

  /** @param {{ channelId: string, withinMs?: number }} opts */
  async function getRecentSignalCardByChannel({ channelId, withinMs = 1_800_000 }) {
    const ch = String(channelId ?? "").trim();
    if (!ch) return null;
    const ms = Number(withinMs);
    const fromMs = Number.isFinite(ms) && ms > 0 ? Date.now() - ms : Date.now() - 1_800_000;
    const { where, params } = buildSignalCardFilters({ channelId: ch, fromMs });
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const [rows] = await pool.query(
      `SELECT ${SIGNAL_CARD_SELECT}
       FROM discord_signal_cards sc
       ${SIGNAL_CARD_JOIN}
       ${whereSql} ORDER BY sc.id DESC LIMIT 1`,
      params
    );
    return rows[0] ? normalizeSignalCardRow(rows[0]) : null;
  }

  /**
   * @param {{ channelId?: string, status?: string, limit?: number, fromMs?: number, toMs?: number, sourceType?: string, symbol?: string }} [filters]
   */
  async function listSignalCards(filters = {}) {
    const lim = Math.min(500, Math.max(1, Number(filters.limit) || 50));
    const sinceId = Number(filters.sinceId);
    const incremental = Number.isFinite(sinceId) && sinceId > 0;
    const { where, params } = buildSignalCardFilters(filters);
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const orderSql = incremental
      ? "ORDER BY sc.id ASC"
      : "ORDER BY COALESCE(sc.signal_at, sc.created_at) DESC, sc.id DESC";
    const [rows] = await pool.query(
      `SELECT ${SIGNAL_CARD_SELECT}
       FROM discord_signal_cards sc
       ${SIGNAL_CARD_JOIN}
       ${whereSql}
       ${orderSql}
       LIMIT ${lim}`,
      params
    );
    return rows;
  }

  /**
   * 归档页频道筛选项（按卡片数量降序）。
   * @param {{ status?: string, fromMs?: number, toMs?: number, sourceType?: string, symbol?: string }} [filters]
   */
  async function listSignalCardChannels(filters = {}) {
    const { where, params } = buildSignalCardFilters({ ...filters, includeChannelId: false });
    where.push("sc.channel_id != ''");
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const [rows] = await pool.query(
      `SELECT sc.channel_id, COUNT(*) AS cnt, MAX(dc.name) AS channel_name
       FROM discord_signal_cards sc
       LEFT JOIN discord_channels dc ON dc.channel_id = sc.channel_id
       ${whereSql}
       GROUP BY sc.channel_id
       ORDER BY cnt DESC, sc.channel_id ASC`,
      params
    );
    return rows;
  }

  /** @param {number} id */
  async function getSignalCardById(id) {
    const [rows] = await pool.query(
      `SELECT ${SIGNAL_CARD_SELECT}
       FROM discord_signal_cards sc
       ${SIGNAL_CARD_JOIN}
       WHERE sc.id = ?
       LIMIT 1`,
      [id]
    );
    return normalizeSignalCardRow(rows[0] ?? null);
  }

  /** @param {string} messageId */
  async function getSignalCardByMessageId(messageId) {
    const mid = String(messageId ?? "").trim();
    if (!mid) return null;
    const [rows] = await pool.query(
      `SELECT ${SIGNAL_CARD_SELECT}
       FROM discord_signal_cards sc
       ${SIGNAL_CARD_JOIN}
       WHERE sc.message_id = ? LIMIT 1`,
      [mid]
    );
    return normalizeSignalCardRow(rows[0] ?? null);
  }

  /**
   * 待价格校验的卡片（每张仅一种周期：默认 3h 加密 / 30d 股票）。
   * @param {{ limit?: number }} [opts]
   */
  async function listCardsForBacktest(opts = {}) {
    const lim = Math.min(200, Math.max(1, Number(opts.limit) || 80));
    const nowIso = isoToMysqlDatetime3(new Date().toISOString());
    const [rows] = await pool.query(
      `SELECT ${SIGNAL_CARD_SELECT}
       FROM discord_signal_cards sc
       ${SIGNAL_CARD_JOIN}
       WHERE sc.status = 'active'
         AND sc.symbol IS NOT NULL AND sc.symbol != ''
         AND sc.backtest_json IS NULL
         AND (sc.asset_class = 'crypto' OR sc.asset_class IS NULL OR sc.asset_class = '')
         AND COALESCE(sc.signal_at, sc.created_at) >= DATE_SUB(?, INTERVAL 8 HOUR)
         AND (
           (
             UPPER(REPLACE(REPLACE(REPLACE(sc.symbol, 'USDT', ''), 'USDC', ''), 'BUSD', '')) IN ('BTC', 'ETH')
             AND COALESCE(sc.signal_at, sc.created_at) <= DATE_SUB(?, INTERVAL 8 HOUR)
           )
           OR (
             UPPER(REPLACE(REPLACE(REPLACE(sc.symbol, 'USDT', ''), 'USDC', ''), 'BUSD', '')) NOT IN ('BTC', 'ETH')
             AND COALESCE(sc.signal_at, sc.created_at) <= DATE_SUB(?, INTERVAL 3 HOUR)
           )
         )
       ORDER BY sc.id ASC
       LIMIT ${lim}`,
      [nowIso, nowIso, nowIso]
    );
    return rows;
  }

  async function listCardsForVerification(opts = {}) {
    const lim = Math.min(200, Math.max(1, Number(opts.limit) || 80));
    const hours = Number(process.env.CARD_VERIFY_DEFAULT_HOURS ?? 3) || 3;
    const cryptoDays = Number(process.env.CARD_VERIFY_CRYPTO_WINDOW_DAYS ?? 1) || 1;
    const stockDays = Number(process.env.CARD_VERIFY_STOCK_WINDOW_DAYS ?? 30) || 30;
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const [rows] = await pool.query(
      `SELECT ${SIGNAL_CARD_SELECT}
       FROM discord_signal_cards sc
       ${SIGNAL_CARD_JOIN}
       WHERE sc.status = 'active'
         AND sc.symbol IS NOT NULL AND sc.symbol != ''
         AND (
           (
             sc.verify_mode = '3h'
             AND sc.verify_3h_json IS NULL
             AND COALESCE(sc.signal_at, sc.created_at) <= DATE_SUB(?, INTERVAL ${hours} HOUR)
           )
           OR (
             (sc.verify_mode = '1d' OR sc.verify_mode IS NULL OR sc.verify_mode = '')
             AND sc.verify_3h_json IS NULL
             AND COALESCE(sc.signal_at, sc.created_at) <= DATE_SUB(?, INTERVAL ${cryptoDays} DAY)
           )
           OR (
             sc.verify_mode = '30d'
             AND sc.verify_1m_json IS NULL
             AND COALESCE(sc.signal_at, sc.created_at) <= DATE_SUB(?, INTERVAL ${stockDays} DAY)
           )
         )
       ORDER BY sc.id ASC
       LIMIT ${lim}`,
      [now, now, now]
    );
    return rows;
  }

  /**
   * 有效且未完结的卡片（接近价位监控）。
   * @param {{ limit?: number }} [opts]
   */
  async function listActiveCardsForProximity(opts = {}) {
    const lim = Math.min(500, Math.max(1, Number(opts.limit) || 200));
    const [rows] = await pool.query(
      `SELECT ${SIGNAL_CARD_SELECT}
       FROM discord_signal_cards sc
       ${SIGNAL_CARD_JOIN}
       WHERE sc.status = 'active'
         AND sc.symbol IS NOT NULL AND sc.symbol != ''
         AND (
           sc.execution_json IS NULL
           OR JSON_UNQUOTE(JSON_EXTRACT(sc.execution_json, '$.outcome')) IS NULL
           OR JSON_UNQUOTE(JSON_EXTRACT(sc.execution_json, '$.outcome')) = 'pending'
         )
       ORDER BY sc.id DESC
       LIMIT ${lim}`
    );
    return rows;
  }

  /**
   * 待档位进度检查的卡片（未 closed_tp / closed_sl）。
   * @param {{ limit?: number }} [opts]
   */
  async function listCardsForProgressCheck(opts = {}) {
    const lim = Math.min(2000, Math.max(1, Number(opts.limit) || 150));
    const [rows] = await pool.query(
      `SELECT ${SIGNAL_CARD_SELECT}
       FROM discord_signal_cards sc
       ${SIGNAL_CARD_JOIN}
       WHERE sc.status = 'active'
         AND sc.symbol IS NOT NULL AND sc.symbol != ''
         AND (sc.asset_class = 'crypto' OR sc.asset_class IS NULL OR sc.asset_class = '')
         AND (
           sc.progress_json IS NULL
           OR JSON_UNQUOTE(JSON_EXTRACT(sc.progress_json, '$.status')) IS NULL
           OR JSON_UNQUOTE(JSON_EXTRACT(sc.progress_json, '$.status')) NOT IN ('closed_tp', 'closed_sl')
         )
       ORDER BY sc.id DESC
       LIMIT ${lim}`
    );
    return rows;
  }

  /**
   * 评估看板：按 signal_at（缺省 created_at）时间窗拉取。
   * @param {{ fromMs: number, toMs: number, channelId?: string, sourceType?: string, sourceTypes?: string[], symbol?: string, limit?: number }} opts
   */
  async function listCardsForEval(opts) {
    const lim = Math.min(2000, Math.max(1, Number(opts.limit) || 500));
    const { where, params } = buildSignalCardFilters({
      channelId: opts.channelId,
      sourceType: opts.sourceType,
      sourceTypes: opts.sourceTypes,
      symbol: opts.symbol,
      fromMs: opts.fromMs,
      toMs: opts.toMs,
      telegramPushedFromMs: opts.telegramPushedFromMs,
      telegramPushedToMs: opts.telegramPushedToMs,
    });
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const [rows] = await pool.query(
      `SELECT ${SIGNAL_CARD_SELECT}
       FROM discord_signal_cards sc
       ${SIGNAL_CARD_JOIN}
       ${whereSql}
       ORDER BY COALESCE(sc.signal_at, sc.created_at) DESC
       LIMIT ${lim}`,
      params
    );
    return rows;
  }

  /**
   * @param {number} id
   * @param {{ status?: string, expiresAt?: string | null, cardsByStyle?: Record<string, string>, note?: string | null, channelId?: string, symbol?: string, rawContent?: string, signalAt?: string | null, executionJson?: unknown, parsedJson?: unknown, verify3hJson?: unknown, verify1mJson?: unknown, proximityJson?: unknown, cardFieldsJson?: unknown, backtestJson?: unknown, progressJson?: unknown, source?: string, sourceType?: string, sourceRef?: string | null }} patch
   */
  async function updateSignalCard(id, patch) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    /** @type {string[]} */
    const sets = ["updated_at = ?"];
    /** @type {unknown[]} */
    const params = [now];
    if (patch.channelId != null) {
      sets.push("channel_id = ?");
      params.push(String(patch.channelId).trim());
    }
    if (patch.status != null) {
      sets.push("status = ?");
      params.push(patch.status);
    }
    if (patch.expiresAt !== undefined) {
      sets.push("expires_at = ?");
      params.push(patch.expiresAt ? isoToMysqlDatetime3(patch.expiresAt) : null);
    }
    if (patch.signalAt !== undefined) {
      sets.push("signal_at = ?");
      params.push(patch.signalAt ? isoToMysqlDatetime3(patch.signalAt) : null);
    }
    if (patch.cardsByStyle != null) {
      sets.push("cards_by_style = ?");
      params.push(JSON.stringify(patch.cardsByStyle));
    }
    if (patch.rawContent != null) {
      sets.push("raw_content = ?");
      params.push(String(patch.rawContent));
    }
    if (patch.symbol != null) {
      sets.push("symbol = ?");
      params.push(String(patch.symbol).trim() || null);
    }
    if (patch.note !== undefined) {
      sets.push("note = ?");
      params.push(patch.note ? String(patch.note) : null);
    }
    if (patch.executionJson !== undefined) {
      sets.push("execution_json = ?");
      params.push(serializeRawJsonColumnForMysql(patch.executionJson));
    }
    if (patch.parsedJson !== undefined) {
      sets.push("parsed_json = ?");
      params.push(serializeRawJsonColumnForMysql(patch.parsedJson));
    }
    if (patch.verify3hJson !== undefined) {
      sets.push("verify_3h_json = ?");
      params.push(serializeRawJsonColumnForMysql(patch.verify3hJson));
    }
    if (patch.verify1mJson !== undefined) {
      sets.push("verify_1m_json = ?");
      params.push(serializeRawJsonColumnForMysql(patch.verify1mJson));
    }
    if (patch.proximityJson !== undefined) {
      sets.push("proximity_json = ?");
      params.push(serializeRawJsonColumnForMysql(patch.proximityJson));
    }
    if (patch.cardFieldsJson !== undefined) {
      sets.push("card_fields_json = ?");
      params.push(serializeRawJsonColumnForMysql(patch.cardFieldsJson));
    }
    if (patch.backtestJson !== undefined) {
      sets.push("backtest_json = ?");
      params.push(serializeRawJsonColumnForMysql(patch.backtestJson));
    }
    if (patch.progressJson !== undefined) {
      sets.push("progress_json = ?");
      params.push(serializeRawJsonColumnForMysql(patch.progressJson));
    }
    if (patch.source != null) {
      sets.push("source = ?");
      params.push(String(patch.source));
    }
    if (patch.sourceType != null) {
      sets.push("source_type = ?");
      params.push(String(patch.sourceType));
    }
    if (patch.sourceRef !== undefined) {
      sets.push("source_ref = ?");
      params.push(patch.sourceRef ? String(patch.sourceRef) : null);
    }
    params.push(id);
    await pool.execute(`UPDATE discord_signal_cards SET ${sets.join(", ")} WHERE id = ?`, params);
    const [rows] = await pool.query(`SELECT * FROM discord_signal_cards WHERE id = ? LIMIT 1`, [id]);
    return rows[0] ? normalizeSignalCardRow(rows[0]) : null;
  }

  /** @param {number} id */
  async function deleteSignalCard(id) {
    const n = Number(id);
    if (!Number.isFinite(n) || n <= 0) return false;
    const [r] = await pool.execute(`DELETE FROM discord_signal_cards WHERE id = ?`, [n]);
    return Number(/** @type {{ affectedRows?: number }} */ (r).affectedRows) > 0;
  }

  /**
   * @param {{
   *   channelIds: string[],
   *   enabled: boolean,
   *   reason: string,
   *   kolvipSources?: string[],
   * }} opts
   */
  async function applyKolvipDiscordMessageSoftDelete(opts) {
    const ids = [...new Set((opts.channelIds ?? []).map((id) => String(id).trim()).filter(Boolean))];
    const reason = String(opts.reason ?? "").trim();
    if (!ids.length || !reason) return { softDeleted: 0, restored: 0 };
    const ph = ids.map(() => "?").join(", ");
    const pred = sqlKolvipSourcePredicate(opts.kolvipSources);
    if (opts.enabled) {
      const [marked] = await pool.query(
        `UPDATE discord_messages
         SET deleted_at = NOW(3), deleted_reason = ?
         WHERE channel_id IN (${ph})
           AND deleted_at IS NULL
           AND NOT ${pred.sql}`,
        [reason, ...ids, ...pred.params]
      );
      const [cleared] = await pool.query(
        `UPDATE discord_messages
         SET deleted_at = NULL, deleted_reason = NULL
         WHERE channel_id IN (${ph})
           AND deleted_reason = ?
           AND ${pred.sql}`,
        [...ids, reason, ...pred.params]
      );
      return {
        softDeleted: Number(/** @type {{ affectedRows?: number }} */ (marked).affectedRows) || 0,
        restored: Number(/** @type {{ affectedRows?: number }} */ (cleared).affectedRows) || 0,
      };
    }
    const [restored] = await pool.query(
      `UPDATE discord_messages
       SET deleted_at = NULL, deleted_reason = NULL
       WHERE channel_id IN (${ph}) AND deleted_reason = ?`,
      [...ids, reason]
    );
    return {
      softDeleted: 0,
      restored: Number(/** @type {{ affectedRows?: number }} */ (restored).affectedRows) || 0,
    };
  }

  /** @param {string} messageId */
  async function deleteDiscordMessageIfCardApi(messageId) {
    const mid = String(messageId ?? "").trim();
    if (!mid) return false;
    const [rows] = await pool.query(
      `SELECT source FROM discord_messages WHERE message_id = ? LIMIT 1`,
      [mid]
    );
    if (!rows[0]) return false;
    if (String(rows[0].source ?? "") !== "card_api") return false;
    await pool.execute(`DELETE FROM discord_messages WHERE message_id = ?`, [mid]);
    return true;
  }

  /** @param {number} cardId */
  async function deleteCommunityFeedByCardId(cardId) {
    const id = Number(cardId);
    if (!Number.isFinite(id) || id <= 0) return 0;
    const [r] = await pool.execute(
      `DELETE FROM community_feed_messages WHERE feed_type = 'card' AND card_id = ?`,
      [id]
    );
    return Number(/** @type {{ affectedRows?: number }} */ (r).affectedRows) || 0;
  }

  // —— 社区 ——
  async function communityEnsureSchema() {
    /* 表已在 openStore 创建；补历史会员 UID */
    const [rows] = await pool.query(
      `SELECT id FROM community_members WHERE member_uid IS NULL OR member_uid = '' LIMIT 200`,
    );
    for (const row of rows) {
      let uid = newMemberUid();
      for (let i = 0; i < 10; i += 1) {
        const [clash] = await pool.query(
          `SELECT 1 AS n FROM community_members WHERE member_uid = ? LIMIT 1`,
          [uid],
        );
        if (!clash.length) break;
        uid = newMemberUid();
      }
      await pool.execute(`UPDATE community_members SET member_uid = ? WHERE id = ?`, [uid, row.id]);
    }
  }

  async function communityGetMemberByToken(token) {
    const [rows] = await pool.query(`SELECT * FROM community_members WHERE token = ? LIMIT 1`, [
      String(token),
    ]);
    return rows[0] ?? null;
  }

  async function communityGetMemberByHandle(handle) {
    const [rows] = await pool.query(`SELECT * FROM community_members WHERE handle = ? LIMIT 1`, [
      String(handle).toLowerCase(),
    ]);
    return rows[0] ?? null;
  }

  async function communityGetMemberByEmail(email) {
    const e = String(email || "")
      .trim()
      .toLowerCase();
    if (!e) return null;
    const [rows] = await pool.query(`SELECT * FROM community_members WHERE email = ? LIMIT 1`, [e]);
    return rows[0] ?? null;
  }

  async function communityGetMemberByGoogleSub(sub) {
    const s = String(sub || "").trim();
    if (!s) return null;
    const [rows] = await pool.query(`SELECT * FROM community_members WHERE google_sub = ? LIMIT 1`, [
      s,
    ]);
    return rows[0] ?? null;
  }

  async function communityGetMemberByTelegramUserId(telegramUserId) {
    const s = String(telegramUserId || "").trim();
    if (!s) return null;
    const [rows] = await pool.query(`SELECT * FROM community_members WHERE telegram_user_id = ? LIMIT 1`, [
      s,
    ]);
    return rows[0] ?? null;
  }

  async function communityGetMemberById(id) {
    const [rows] = await pool.query(`SELECT * FROM community_members WHERE id = ? LIMIT 1`, [id]);
    return rows[0] ?? null;
  }

  async function communityGetMemberByUid(uid) {
    const u = String(uid ?? "").trim().toUpperCase();
    if (!u) return null;
    const [rows] = await pool.query(`SELECT * FROM community_members WHERE member_uid = ? LIMIT 1`, [u]);
    return rows[0] ?? null;
  }

  async function communitySearchMembers(q, limit = 30) {
    const cap = Math.min(100, Math.max(1, Number(limit) || 30));
    const raw = String(q ?? "").trim();
    if (!raw) {
      const [rows] = await pool.query(
        `SELECT * FROM community_members ORDER BY id DESC LIMIT ?`,
        [cap],
      );
      return rows;
    }
    const like = `%${raw.replace(/%/g, "")}%`;
    if (/^\d+$/.test(raw)) {
      const byId = await communityGetMemberById(Number(raw));
      return byId ? [byId] : [];
    }
    const uid = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (uid.length >= 6) {
      const byUid = await communityGetMemberByUid(uid);
      if (byUid) return [byUid];
    }
    const [rows] = await pool.query(
      `SELECT * FROM community_members
       WHERE handle LIKE ? OR display_name LIKE ? OR email LIKE ? OR member_uid LIKE ?
       ORDER BY id DESC LIMIT ?`,
      [like, like, like, like, cap],
    );
    return rows;
  }

  async function communityInsertAdminAudit(p) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const [r] = await pool.execute(
      `INSERT INTO community_admin_audit (admin_member_id, action, target_member_id, detail_json, client_ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        p.adminMemberId,
        String(p.action).slice(0, 64),
        p.targetMemberId != null ? Number(p.targetMemberId) : null,
        serializeRawJsonColumnForMysql(p.detail ?? null),
        p.clientIp ? String(p.clientIp).slice(0, 64) : "",
        now,
      ],
    );
    return /** @type {{ insertId: number }} */ (r).insertId;
  }

  async function communityCountAdminAuditByAction(action, sinceAt) {
    const since = String(sinceAt || "").trim();
    if (!since) return 0;
    const [rows] = await pool.query(
      `SELECT COUNT(1) AS n FROM community_admin_audit WHERE action = ? AND created_at >= ?`,
      [String(action).slice(0, 64), since],
    );
    return Number(rows[0]?.n) || 0;
  }

  async function communityGetPasswordReset(email) {
    const e = String(email || "")
      .trim()
      .toLowerCase();
    if (!e) return null;
    const [rows] = await pool.query(`SELECT * FROM community_password_resets WHERE email = ? LIMIT 1`, [
      e,
    ]);
    return rows[0] ?? null;
  }

  async function communityUpsertPasswordReset(p) {
    const email = String(p.email).trim().toLowerCase();
    const now = isoToMysqlDatetime3(new Date().toISOString());
    await pool.execute(
      `INSERT INTO community_password_resets (email, code_hash, expires_at, attempt_count, last_sent_at, created_at)
       VALUES (?, ?, ?, 0, ?, ?)
       ON DUPLICATE KEY UPDATE
         code_hash = VALUES(code_hash),
         expires_at = VALUES(expires_at),
         attempt_count = 0,
         last_sent_at = VALUES(last_sent_at)`,
      [
        email,
        p.codeHash,
        isoToMysqlDatetime3(p.expiresAt),
        isoToMysqlDatetime3(p.lastSentAt),
        now,
      ],
    );
  }

  async function communityIncrementPasswordResetAttempts(email) {
    const e = String(email || "")
      .trim()
      .toLowerCase();
    if (!e) return;
    await pool.execute(
      `UPDATE community_password_resets SET attempt_count = attempt_count + 1 WHERE email = ?`,
      [e],
    );
  }

  async function communityDeletePasswordReset(email) {
    const e = String(email || "")
      .trim()
      .toLowerCase();
    if (!e) return;
    await pool.execute(`DELETE FROM community_password_resets WHERE email = ?`, [e]);
  }

  async function communityListAdminAudit(limit = 50, offset = 0) {
    const cap = Math.min(200, Math.max(1, Number(limit) || 50));
    const off = Math.max(0, Number(offset) || 0);
    const [rows] = await pool.query(
      `SELECT a.*, m.handle AS admin_handle, m.display_name AS admin_display_name,
              t.handle AS target_handle, t.display_name AS target_display_name
       FROM community_admin_audit a
       LEFT JOIN community_members m ON m.id = a.admin_member_id
       LEFT JOIN community_members t ON t.id = a.target_member_id
       ORDER BY a.id DESC LIMIT ? OFFSET ?`,
      [cap, off],
    );
    return rows.map((row) => ({
      id: row.id,
      adminMemberId: row.admin_member_id,
      adminHandle: row.admin_handle,
      adminDisplayName: row.admin_display_name,
      action: row.action,
      targetMemberId: row.target_member_id,
      targetHandle: row.target_handle,
      targetDisplayName: row.target_display_name,
      detail:
        row.detail_json == null
          ? null
          : typeof row.detail_json === "object"
            ? row.detail_json
            : (() => {
                try {
                  return JSON.parse(String(row.detail_json));
                } catch {
                  return null;
                }
              })(),
      clientIp: row.client_ip,
      createdAt: row.created_at,
    }));
  }

  async function communityInsertMember(p) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    let memberUid = String(p.memberUid || "").trim().toUpperCase();
    if (!memberUid) {
      memberUid = newMemberUid();
      for (let i = 0; i < 10; i += 1) {
        const [clash] = await pool.query(
          `SELECT 1 AS n FROM community_members WHERE member_uid = ? LIMIT 1`,
          [memberUid],
        );
        if (!clash.length) break;
        memberUid = newMemberUid();
      }
    }
    const [r] = await pool.execute(
      `INSERT INTO community_members (
        token, handle, display_name, avatar_url, bio,
        email, google_sub, telegram_user_id, telegram_username, password_hash, auth_provider,
        member_uid, role,
        points, tip_balance,
        checkin_streak, last_checkin_day, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
      [
        p.token,
        p.handle,
        p.displayName,
        p.avatarUrl || "",
        p.bio || "",
        p.email ? String(p.email).toLowerCase().slice(0, 255) : null,
        p.googleSub ? String(p.googleSub).slice(0, 64) : null,
        p.telegramUserId ? String(p.telegramUserId).slice(0, 32) : null,
        p.telegramUsername ? String(p.telegramUsername).slice(0, 64) : null,
        p.passwordHash ? String(p.passwordHash).slice(0, 255) : null,
        String(p.authProvider || "local").slice(0, 16),
        memberUid,
        String(p.role || "user").slice(0, 16),
        Number(p.points) || 0,
        Number(p.tipBalance) || 0,
        now,
        now,
      ]
    );
    return communityGetMemberById(/** @type {{ insertId: number }} */ (r).insertId);
  }

  async function communityUpdateMember(id, patch) {
    /** @type {string[]} */
    const sets = ["updated_at = ?"];
    /** @type {unknown[]} */
    const params = [isoToMysqlDatetime3(new Date().toISOString())];
    if (patch.displayName != null && String(patch.displayName).trim()) {
      sets.push("display_name = ?");
      params.push(String(patch.displayName).trim());
    }
    if (patch.avatarUrl != null) {
      sets.push("avatar_url = ?");
      params.push(String(patch.avatarUrl));
    }
    if (patch.bio != null) {
      sets.push("bio = ?");
      params.push(String(patch.bio));
    }
    if (patch.token != null) {
      sets.push("token = ?");
      params.push(String(patch.token));
    }
    if (patch.email !== undefined) {
      sets.push("email = ?");
      params.push(patch.email ? String(patch.email).toLowerCase().slice(0, 255) : null);
    }
    if (patch.googleSub !== undefined) {
      sets.push("google_sub = ?");
      params.push(patch.googleSub ? String(patch.googleSub).slice(0, 64) : null);
    }
    if (patch.telegramUserId !== undefined) {
      sets.push("telegram_user_id = ?");
      params.push(patch.telegramUserId ? String(patch.telegramUserId).slice(0, 32) : null);
    }
    if (patch.telegramUsername !== undefined) {
      sets.push("telegram_username = ?");
      params.push(patch.telegramUsername ? String(patch.telegramUsername).slice(0, 64) : null);
    }
    if (patch.passwordHash !== undefined) {
      sets.push("password_hash = ?");
      params.push(patch.passwordHash ? String(patch.passwordHash).slice(0, 255) : null);
    }
    if (patch.authProvider != null) {
      sets.push("auth_provider = ?");
      params.push(String(patch.authProvider).slice(0, 16));
    }
    if (patch.membershipPlan !== undefined) {
      sets.push("membership_plan = ?");
      params.push(patch.membershipPlan ? String(patch.membershipPlan).slice(0, 32) : null);
    }
    if (patch.membershipExpiresAt !== undefined) {
      sets.push("membership_expires_at = ?");
      params.push(
        patch.membershipExpiresAt
          ? isoToMysqlDatetime3(String(patch.membershipExpiresAt))
          : null,
      );
    }
    if (patch.memberUid !== undefined) {
      sets.push("member_uid = ?");
      params.push(patch.memberUid ? String(patch.memberUid).toUpperCase().slice(0, 16) : null);
    }
    if (patch.role !== undefined) {
      sets.push("role = ?");
      params.push(String(patch.role || "user").slice(0, 16));
    }
    params.push(id);
    await pool.execute(`UPDATE community_members SET ${sets.join(", ")} WHERE id = ?`, params);
    return communityGetMemberById(id);
  }

  async function communityAddPoints(id, delta, extra = {}) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    /** @type {string[]} */
    const sets = ["points = points + ?", "updated_at = ?"];
    /** @type {unknown[]} */
    const params = [Number(delta) || 0, now];
    if (extra.checkinStreak != null) {
      sets.push("checkin_streak = ?");
      params.push(Number(extra.checkinStreak) || 0);
    }
    if (extra.lastCheckinDay != null) {
      sets.push("last_checkin_day = ?");
      params.push(String(extra.lastCheckinDay));
    }
    params.push(id);
    await pool.execute(`UPDATE community_members SET ${sets.join(", ")} WHERE id = ?`, params);
    return communityGetMemberById(id);
  }

  async function communityListMembersByPoints(limit = 20) {
    const [rows] = await pool.query(
      `SELECT * FROM community_members ORDER BY points DESC, id ASC LIMIT ?`,
      [limit]
    );
    return rows;
  }

  async function communityInsertCheckin(p) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    await pool.execute(
      `INSERT INTO community_checkins (member_id, day, points_earned, streak, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [p.memberId, p.day, p.pointsEarned, p.streak, now]
    );
  }

  async function communityListCheckins(memberId, limit = 30) {
    const [rows] = await pool.query(
      `SELECT * FROM community_checkins WHERE member_id = ? ORDER BY day DESC LIMIT ?`,
      [memberId, limit]
    );
    return rows;
  }

  async function communityInsertPost(p) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const [r] = await pool.execute(
      `INSERT INTO community_posts (member_id, content, like_count, comment_count, created_at)
       VALUES (?, ?, 0, 0, ?)`,
      [p.memberId, p.content, now]
    );
    return { id: /** @type {{ insertId: number }} */ (r).insertId };
  }

  /**
   * @param {{ memberId: number, msgType: string, content?: string, mediaUrl?: string, metaJson?: unknown }} p
   */
  async function communityInsertChatMessage(p) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const [r] = await pool.execute(
      `INSERT INTO community_chat_messages (member_id, msg_type, content, media_url, meta_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        p.memberId,
        String(p.msgType || "text").slice(0, 16),
        String(p.content ?? ""),
        String(p.mediaUrl ?? "").slice(0, 512),
        serializeRawJsonColumnForMysql(p.metaJson ?? null),
        now,
      ]
    );
    const id = /** @type {{ insertId: number }} */ (r).insertId;
    const [rows] = await pool.query(`SELECT * FROM community_chat_messages WHERE id = ? LIMIT 1`, [id]);
    return rows[0] ?? null;
  }

  /**
   * @param {{ limit?: number, beforeId?: number }} [opts]
   */
  async function communityListChatMessages(opts = {}) {
    const limit = Math.min(100, Math.max(1, Number(opts.limit) || 50));
    const beforeId = opts.beforeId != null ? Number(opts.beforeId) : null;
    /** @type {unknown[]} */
    const params = [];
    let sql = `SELECT * FROM community_chat_messages`;
    if (Number.isFinite(beforeId) && beforeId > 0) {
      sql += ` WHERE id < ?`;
      params.push(beforeId);
    }
    sql += ` ORDER BY id DESC LIMIT ?`;
    params.push(limit);
    const [rows] = await pool.query(sql, params);
    return rows;
  }

  async function communityGetChatMessage(id) {
    const [rows] = await pool.query(`SELECT * FROM community_chat_messages WHERE id = ? LIMIT 1`, [id]);
    return rows[0] ?? null;
  }

  async function communityGetPost(id) {
    const [rows] = await pool.query(`SELECT * FROM community_posts WHERE id = ? LIMIT 1`, [id]);
    return rows[0] ?? null;
  }

  async function communityListPosts(opts = {}) {
    const lim = Math.min(50, Math.max(1, Number(opts.limit) || 30));
    if (opts.beforeId) {
      const [rows] = await pool.query(
        `SELECT * FROM community_posts WHERE id < ? ORDER BY id DESC LIMIT ?`,
        [opts.beforeId, lim]
      );
      return rows;
    }
    const [rows] = await pool.query(`SELECT * FROM community_posts ORDER BY id DESC LIMIT ?`, [lim]);
    return rows;
  }

  async function communityInsertComment(p) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.execute(
        `INSERT INTO community_comments (post_id, member_id, content, created_at) VALUES (?, ?, ?, ?)`,
        [p.postId, p.memberId, p.content, now]
      );
      await conn.execute(
        `UPDATE community_posts SET comment_count = comment_count + 1 WHERE id = ?`,
        [p.postId]
      );
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  async function communityListComments(postId, limit = 50) {
    const [rows] = await pool.query(
      `SELECT * FROM community_comments WHERE post_id = ? ORDER BY id ASC LIMIT ?`,
      [postId, limit]
    );
    return rows;
  }

  async function communityHasLiked(postId, memberId) {
    const [rows] = await pool.query(
      `SELECT 1 FROM community_likes WHERE post_id = ? AND member_id = ? LIMIT 1`,
      [postId, memberId]
    );
    return rows.length > 0;
  }

  async function communityAddLike(postId, memberId) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      await conn.execute(
        `INSERT IGNORE INTO community_likes (post_id, member_id, created_at) VALUES (?, ?, ?)`,
        [postId, memberId, now]
      );
      await conn.execute(`UPDATE community_posts SET like_count = like_count + 1 WHERE id = ?`, [
        postId,
      ]);
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  async function communityRemoveLike(postId, memberId) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [r] = await conn.execute(
        `DELETE FROM community_likes WHERE post_id = ? AND member_id = ?`,
        [postId, memberId]
      );
      if (/** @type {{ affectedRows: number }} */ (r).affectedRows > 0) {
        await conn.execute(
          `UPDATE community_posts SET like_count = GREATEST(0, like_count - 1) WHERE id = ?`,
          [postId]
        );
      }
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  async function communityTransferTip(p) {
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const [fromRows] = await conn.query(
        `SELECT tip_balance FROM community_members WHERE id = ? FOR UPDATE`,
        [p.fromId]
      );
      const bal = Number(fromRows[0]?.tip_balance) || 0;
      if (bal < p.amount) {
        const err = new Error("打赏币不足");
        err.code = "INSUFFICIENT";
        throw err;
      }
      await conn.execute(
        `UPDATE community_members SET tip_balance = tip_balance - ?, updated_at = ? WHERE id = ?`,
        [p.amount, now, p.fromId]
      );
      await conn.execute(
        `UPDATE community_members SET tip_balance = tip_balance + ?, updated_at = ? WHERE id = ?`,
        [p.amount, now, p.toId]
      );
      await conn.execute(
        `INSERT INTO community_tips (from_member_id, to_member_id, amount, message, zone, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [p.fromId, p.toId, p.amount, p.message || "", p.zone || "plaza", now]
      );
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
  }

  async function findExistingTwitterTweetIds(ids) {
    const list = [...new Set((ids ?? []).map((x) => String(x ?? "").trim()).filter(Boolean))];
    if (!list.length) return new Set();
    const placeholders = list.map(() => "?").join(",");
    const [rows] = await pool.query(
      `SELECT tweet_id FROM twitter_seen_tweets WHERE tweet_id IN (${placeholders})`,
      list
    );
    return new Set(rows.map((r) => String(r.tweet_id)));
  }

  /**
   * @param {Array<{
   *   tweetId: string,
   *   listId: string,
   *   authorHandle?: string,
   *   authorName?: string,
   *   text?: string,
   *   tweetUrl?: string,
   *   tweetAt?: string | null,
   *   telegramSentAt?: string | null,
   * }>} rows
   */
  async function insertTwitterTweets(rows) {
    if (!rows?.length) return { inserted: 0 };
    const now = isoToMysqlDatetime3(new Date().toISOString());

    // 过滤有效行
    const valid = rows
      .map((r) => ({
        id: String(r.tweetId ?? "").trim(),
        listId: String(r.listId ?? "").slice(0, 128),
        authorHandle: String(r.authorHandle ?? "").slice(0, 64) || null,
        authorName: String(r.authorName ?? "").slice(0, 128) || null,
        text: r.text ?? null,
        tweetUrl: String(r.tweetUrl ?? "").slice(0, 512) || null,
        tweetAt: r.tweetAt ? isoToMysqlDatetime3(r.tweetAt) : null,
        tgAt: r.telegramSentAt ? isoToMysqlDatetime3(r.telegramSentAt) : null,
      }))
      .filter((r) => r.id);

    if (!valid.length) return { inserted: 0 };

    // 去重：只插入库里不存在的 tweet_id
    const ids = valid.map((r) => r.id);
    const [existingRows] = await pool.query(
      `SELECT tweet_id FROM twitter_seen_tweets WHERE tweet_id IN (?)`,
      [ids]
    );
    const existingSet = new Set(existingRows.map((r) => String(r.tweet_id)));
    const toInsert = valid.filter((r) => !existingSet.has(r.id));

    if (toInsert.length) {
      const tuples = toInsert.map((r) => [
        r.id, r.listId, r.authorHandle, r.authorName, r.text,
        r.tweetUrl, r.tweetAt, now, r.tgAt,
      ]);
      await pool.query(
        `INSERT IGNORE INTO twitter_seen_tweets
          (tweet_id, list_id, author_handle, author_name, text, tweet_url, tweet_at, fetched_at, telegram_sent_at)
         VALUES ?`,
        [tuples]
      );
    }

    return { inserted: toInsert.length };
  }

  async function markTwitterTelegramSent(ids) {
    const list = [...new Set((ids ?? []).map((x) => String(x ?? "").trim()).filter(Boolean))];
    if (!list.length) return;
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const placeholders = list.map(() => "?").join(",");
    await pool.execute(
      `UPDATE twitter_seen_tweets SET telegram_sent_at = ? WHERE tweet_id IN (${placeholders}) AND telegram_sent_at IS NULL`,
      [now, ...list]
    );
  }

  async function listTwitterTweets(opts = {}) {
    const lim = Math.min(200, Math.max(1, Number(opts.limit) || 50));
    const listId = String(opts.listId ?? "").trim();
    /** @type {unknown[]} */
    const params = [];
    let sql = `SELECT * FROM twitter_seen_tweets WHERE 1=1`;
    if (listId) {
      sql += ` AND list_id = ?`;
      params.push(listId);
    }
    sql += ` ORDER BY fetched_at DESC, tweet_id DESC LIMIT ${lim}`;
    const [rows] = await pool.query(sql, params);
    return rows;
  }

  async function countTwitterListTweets(listId) {
    const id = String(listId ?? "").trim();
    if (!id) return 0;
    const [rows] = await pool.query(
      `SELECT COUNT(*) AS n FROM twitter_seen_tweets WHERE list_id = ?`,
      [id]
    );
    return Number(rows[0]?.n) || 0;
  }

  async function clearTwitterSeen(listId) {
    const id = String(listId ?? "").trim();
    if (id) {
      await pool.execute(`DELETE FROM twitter_seen_tweets WHERE list_id = ?`, [id]);
      return;
    }
    await pool.execute(`DELETE FROM twitter_seen_tweets`);
  }

  /**
   * @param {{
   *   feedType: string,
   *   channelId?: string|null,
   *   channelName?: string|null,
   *   cardId?: number|null,
   *   tweetId?: string|null,
   *   authorKey?: string|null,
   *   authorHandle?: string|null,
   *   authorName?: string|null,
   *   authorAvatar?: string|null,
   *   content: string,
   *   rawContent?: string|null,
   *   parsedJson?: unknown,
   *   metaJson?: unknown,
   *   createdAt?: string|null,
   * }} p
   */
  async function insertCommunityFeedMessage(p) {
    const now = isoToMysqlDatetime3(p.createdAt || new Date().toISOString());
    const [ret] = await pool.execute(
      `INSERT INTO community_feed_messages (
        feed_type, channel_id, channel_name, card_id, tweet_id,
        author_key, author_handle, author_name, author_avatar,
        content, raw_content, parsed_json, meta_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        String(p.feedType || "card").slice(0, 16),
        p.channelId ? String(p.channelId).slice(0, 64) : null,
        p.channelName ? String(p.channelName).slice(0, 128) : null,
        p.cardId != null && Number.isFinite(Number(p.cardId)) ? Number(p.cardId) : null,
        p.tweetId ? String(p.tweetId).slice(0, 32) : null,
        p.authorKey ? String(p.authorKey).slice(0, 64) : null,
        p.authorHandle ? String(p.authorHandle).slice(0, 64) : null,
        p.authorName ? String(p.authorName).slice(0, 128) : null,
        p.authorAvatar ? String(p.authorAvatar).slice(0, 512) : null,
        String(p.content ?? ""),
        p.rawContent != null ? String(p.rawContent) : null,
        serializeRawJsonColumnForMysql(p.parsedJson ?? null),
        serializeRawJsonColumnForMysql(p.metaJson ?? null),
        now,
      ]
    );
    const id = Number(/** @type {{ insertId: number }} */ (ret).insertId);
    return communityGetFeedMessage(id);
  }

  async function communityGetFeedMessage(id) {
    const [rows] = await pool.query(
      `SELECT * FROM community_feed_messages WHERE id = ? LIMIT 1`,
      [id]
    );
    return rows[0] ?? null;
  }

  /**
   * @param {{ feedType?: string, beforeId?: number, limit?: number }} [opts]
   */
  async function listCommunityFeedMessages(opts = {}) {
    const lim = Math.min(100, Math.max(1, Number(opts.limit) || 40));
    const feedType = String(opts.feedType ?? "").trim();
    const beforeId = Number(opts.beforeId);
    /** @type {unknown[]} */
    const params = [];
    let sql = `SELECT * FROM community_feed_messages WHERE 1=1`;
    if (feedType) {
      sql += ` AND feed_type = ?`;
      params.push(feedType);
    }
    if (Number.isFinite(beforeId) && beforeId > 0) {
      sql += ` AND id < ?`;
      params.push(beforeId);
    }
    sql += ` ORDER BY id DESC LIMIT ${lim}`;
    const [rows] = await pool.query(sql, params);
    return rows;
  }

  async function findCommunityFeedByCardId(cardId) {
    const id = Number(cardId);
    if (!Number.isFinite(id) || id <= 0) return null;
    const [rows] = await pool.query(
      `SELECT * FROM community_feed_messages WHERE feed_type = 'card' AND card_id = ? ORDER BY id DESC LIMIT 1`,
      [id]
    );
    return rows[0] ?? null;
  }

  async function findCommunityFeedByTweetId(tweetId) {
    const tid = String(tweetId ?? "").trim();
    if (!tid) return null;
    const [rows] = await pool.query(
      `SELECT * FROM community_feed_messages WHERE feed_type = 'twitter' AND tweet_id = ? LIMIT 1`,
      [tid]
    );
    return rows[0] ?? null;
  }

  async function updateCommunityFeedParsed(id, parsedJson, content = null) {
    const sets = ["parsed_json = ?"];
    /** @type {unknown[]} */
    const params = [serializeRawJsonColumnForMysql(parsedJson)];
    if (content != null) {
      sets.push("content = ?");
      params.push(String(content));
    }
    params.push(id);
    await pool.execute(
      `UPDATE community_feed_messages SET ${sets.join(", ")} WHERE id = ?`,
      params
    );
    return communityGetFeedMessage(id);
  }

  /**
   * @param {number} id
   * @param {{
   *   content?: string,
   *   rawContent?: string|null,
   *   channelId?: string|null,
   *   channelName?: string|null,
   *   metaJson?: unknown,
   * }} p
   */
  async function updateCommunityFeedMessage(id, p) {
    const fid = Number(id);
    if (!Number.isFinite(fid) || fid <= 0) return null;
    const sets = [];
    /** @type {unknown[]} */
    const params = [];
    if (p.content != null) {
      sets.push("content = ?");
      params.push(String(p.content));
    }
    if (p.rawContent !== undefined) {
      sets.push("raw_content = ?");
      params.push(p.rawContent != null ? String(p.rawContent) : null);
    }
    if (p.channelId !== undefined) {
      sets.push("channel_id = ?");
      params.push(p.channelId ? String(p.channelId).slice(0, 64) : null);
    }
    if (p.channelName !== undefined) {
      sets.push("channel_name = ?");
      params.push(p.channelName ? String(p.channelName).slice(0, 128) : null);
    }
    if (p.metaJson !== undefined) {
      sets.push("meta_json = ?");
      params.push(serializeRawJsonColumnForMysql(p.metaJson));
    }
    if (!sets.length) return communityGetFeedMessage(fid);
    params.push(fid);
    await pool.execute(
      `UPDATE community_feed_messages SET ${sets.join(", ")} WHERE id = ?`,
      params
    );
    return communityGetFeedMessage(fid);
  }

  /**
   * @param {{
   *   authorKey: string,
   *   handle?: string,
   *   displayName?: string,
   *   avatarUrl?: string,
   *   note?: string,
   * }} p
   */
  async function upsertCommunityTwitterAuthor(p) {
    const key = String(p.authorKey ?? "").trim();
    if (!key) return null;
    const now = isoToMysqlDatetime3(new Date().toISOString());
    const handle = String(p.handle ?? "").replace(/^@/, "").trim().slice(0, 64);
    const displayName = String(p.displayName ?? "").trim().slice(0, 128);
    const avatarUrl = String(p.avatarUrl ?? "").trim().slice(0, 512);
    const note = String(p.note ?? "").trim().slice(0, 255);
    await pool.execute(
      `INSERT INTO community_twitter_authors
        (author_key, handle, display_name, avatar_url, note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         handle = IF(VALUES(handle) != '', VALUES(handle), handle),
         display_name = IF(VALUES(display_name) != '', VALUES(display_name), display_name),
         avatar_url = IF(VALUES(avatar_url) != '', VALUES(avatar_url), avatar_url),
         note = IF(VALUES(note) != '', VALUES(note), note),
         updated_at = VALUES(updated_at)`,
      [key, handle, displayName, avatarUrl, note, now, now]
    );
    const [rows] = await pool.query(
      `SELECT * FROM community_twitter_authors WHERE author_key = ? LIMIT 1`,
      [key]
    );
    return rows[0] ?? null;
  }

  async function listCommunityTwitterAuthors(limit = 200) {
    const lim = Math.min(500, Math.max(1, Number(limit) || 200));
    const [rows] = await pool.query(
      `SELECT * FROM community_twitter_authors ORDER BY updated_at DESC LIMIT ${lim}`
    );
    return rows;
  }

  async function getCommunityTwitterAuthor(authorKey) {
    const key = String(authorKey ?? "").trim();
    if (!key) return null;
    const [rows] = await pool.query(
      `SELECT * FROM community_twitter_authors WHERE author_key = ? LIMIT 1`,
      [key]
    );
    return rows[0] ?? null;
  }

  async function communityListTips(limit = 40) {
    const [rows] = await pool.query(
      `SELECT * FROM community_tips ORDER BY id DESC LIMIT ?`,
      [Math.min(100, Math.max(1, limit))]
    );
    return rows;
  }

  async function communityLatestTip(fromId, toId) {
    const [rows] = await pool.query(
      `SELECT * FROM community_tips WHERE from_member_id = ? AND to_member_id = ?
       ORDER BY id DESC LIMIT 1`,
      [fromId, toId]
    );
    return rows[0] ?? null;
  }

  /** 按 signal_at 顺序重排 display_no（00001 起），并更新序号文件。 */
  async function reassignAllSignalCardDisplayNumbers() {
    await pool.query(`UPDATE discord_signal_cards SET display_no = NULL`);
    const [rows] = await pool.query(
      `SELECT id FROM discord_signal_cards ORDER BY COALESCE(signal_at, created_at) ASC, id ASC`,
    );
    let n = 0;
    for (const row of rows) {
      n = wrapDisplaySeq(n + 1);
      await pool.execute(`UPDATE discord_signal_cards SET display_no = ? WHERE id = ?`, [n, row.id]);
    }
    const next = rows.length ? wrapDisplaySeq(n + 1) : 1;
    await writeDisplaySeqState(next);
    return { count: rows.length, next };
  }

  /** 同频道同正文 hash 只保留 id 最大的一条。 */
  async function pruneDuplicateSignalCardsByContentHash() {
    const [result] = await pool.execute(
      `DELETE sc1 FROM discord_signal_cards sc1
       INNER JOIN discord_signal_cards sc2
         ON sc1.channel_id = sc2.channel_id
        AND sc1.source_text_hash = sc2.source_text_hash
        AND sc1.source_text_hash != ''
        AND sc1.id < sc2.id`,
    );
    return Number(/** @type {import("mysql2").ResultSetHeader} */ (result).affectedRows) || 0;
  }

  async function close() {
    await pool.end();
  }

  await purgeMisclassifiedGuilds().catch(() => {});

  return {
    offline: false,
    insertFrame,
    insertDiscordMessagesBatch,
    findExistingDiscordMessageIds,
    upsertDiscordGuildsBatch,
    upsertDiscordChannelsBatch,
    upsertDiscordChannelIcons,
    listDiscordChannelIcons,
    purgeMisclassifiedGuilds,
    getChannelMeta,
    listDiscordGuilds,
    listDiscordChannelsByGuild,
    listRecentFrames,
    listRecentMessages,
    getDiscordMessageRawJson,
    getOldestDiscordMessageIdForChannel,
    getOldestDiscordMessageRowForChannel,
    listDiscordMessagesInTimeRange,
    repairDiscordMessageCreatedAtForChannel,
    getDiscordChannelShowHistoryCache,
    mergeDiscordChannelShowHistoryCache,
    markDiscordChannelShowHistoryWarmed,
    listChannelTextCaches,
    upsertChannelTextCache,
    listChannelMessageDedupCaches,
    upsertChannelMessageDedupCache,
    insertSignalCard,
    reassignAllSignalCardDisplayNumbers,
    pruneDuplicateSignalCardsByContentHash,
    migrateCoinActionPasteCards,
    markSignalCardTelegramSent,
    claimSignalCardTelegramSend,
    releaseSignalCardTelegramSend,
    listSignalCards,
    getRecentSignalCardBySymbolChannel,
    listRecentSignalCardsBySymbolChannel,
    listRecentSignalCardsByChannel,
    getRecentSignalCardByChannel,
    listSignalCardChannels,
    getSignalCardById,
    getSignalCardByMessageId,
    listCardsForVerification,
    listCardsForBacktest,
    listActiveCardsForProximity,
    listCardsForProgressCheck,
    listCardsForEval,
    updateSignalCard,
    deleteSignalCard,
    applyKolvipDiscordMessageSoftDelete,
    deleteDiscordMessageIfCardApi,
    deleteCommunityFeedByCardId,
    communityEnsureSchema,
    communityGetMemberByToken,
    communityGetMemberByHandle,
    communityGetMemberByEmail,
    communityGetMemberByGoogleSub,
    communityGetMemberByTelegramUserId,
    communityGetMemberById,
    communityGetMemberByUid,
    communitySearchMembers,
    communityInsertAdminAudit,
    communityCountAdminAuditByAction,
    communityListAdminAudit,
    communityGetPasswordReset,
    communityUpsertPasswordReset,
    communityIncrementPasswordResetAttempts,
    communityDeletePasswordReset,
    communityInsertMember,
    communityUpdateMember,
    communityAddPoints,
    communityListMembersByPoints,
    communityInsertCheckin,
    communityListCheckins,
    communityInsertPost,
    communityGetPost,
    communityListPosts,
    communityInsertComment,
    communityListComments,
    communityHasLiked,
    communityAddLike,
    communityRemoveLike,
    communityTransferTip,
    communityListTips,
    communityLatestTip,
    communityInsertChatMessage,
    communityListChatMessages,
    communityGetChatMessage,
    findExistingTwitterTweetIds,
    insertTwitterTweets,
    markTwitterTelegramSent,
    listTwitterTweets,
    countTwitterListTweets,
    clearTwitterSeen,
    insertCommunityFeedMessage,
    communityGetFeedMessage,
    listCommunityFeedMessages,
    findCommunityFeedByCardId,
    findCommunityFeedByTweetId,
    updateCommunityFeedParsed,
    updateCommunityFeedMessage,
    upsertCommunityTwitterAuthor,
    listCommunityTwitterAuthors,
    getCommunityTwitterAuthor,
    close,
  };
}

/**
 * @param {MysqlConfig} cfg
 * @param {Error} err
 */
export function formatMysqlUnavailableHint(cfg, err) {
  const code = /** @type {NodeJS.ErrnoException} */ (err).code ?? "";
  const addr = `${cfg.host}:${cfg.port}`;
  return [
    `MySQL 不可用（${code || err.message}）— ${addr} 库=${cfg.database}`,
    "collect:ui 将以「无数据库」模式继续运行：",
    "  · 可用：静态 UI、/archives、/debug、WebSocket 实时推送",
    "  · 不可用：消息/帧入库、Show 历史、信号卡片持久化",
    "  · 社区：若 COMMUNITY_USE_SQLITE=1 仍可用本地 SQLite",
    "请启动 MySQL，或检查 .env 中 MYSQL_HOST / MYSQL_PORT / MYSQL_DATABASE",
  ].join("\n");
}

/** @type {ReturnType<typeof openCommunitySqliteStore> | null} */
let _communitySqliteHandle = null;

/**
 * 将社区读写绑定到本地 SQLite（覆盖 MySQL / 离线 stub）。
 * @param {ReturnType<typeof createOfflineStore>} store
 * @param {Logger} log
 * @param {string} dbPath
 */
export function attachCommunitySqlite(store, log, dbPath) {
  try {
    _communitySqliteHandle = openCommunitySqliteStore(dbPath, log);
    bindCommunitySqliteToStore(store, _communitySqliteHandle);
    const originalClose = store.close;
    store.close = async () => {
      if (_communitySqliteHandle?.closeCommunitySqlite) {
        _communitySqliteHandle.closeCommunitySqlite();
        _communitySqliteHandle = null;
      }
      if (originalClose) await originalClose();
    };
    return true;
  } catch (e) {
    const err = /** @type {Error} */ (e);
    log.error(`社区 SQLite 打开失败: ${err.message}`);
    return false;
  }
}

/** @returns {ReturnType<typeof openStore> extends Promise<infer S> ? S : never} */
export function createOfflineStore() {
  return {
    offline: true,
    insertFrame: async () => {},
    insertDiscordMessagesBatch: async () => ({ inserted: 0, duplicate: 0, insertedRows: [] }),
    findExistingDiscordMessageIds: async () => new Set(),
    upsertDiscordGuildsBatch: async () => 0,
    upsertDiscordChannelsBatch: async () => 0,
    upsertDiscordChannelIcons: async () => 0,
    listDiscordChannelIcons: async () => new Map(),
    purgeMisclassifiedGuilds: async () => {},
    getChannelMeta: async () => null,
    listDiscordGuilds: async () => [],
    listDiscordChannelsByGuild: async () => [],
    listRecentFrames: async () => [],
    listRecentMessages: async () => [],
    getDiscordMessageRawJson: async () => null,
    getOldestDiscordMessageIdForChannel: async () => "",
    getOldestDiscordMessageRowForChannel: async () => null,
    listDiscordMessagesInTimeRange: async () => [],
    repairDiscordMessageCreatedAtForChannel: async () => ({ updated: 0 }),
    getDiscordChannelShowHistoryCache: async () => ({ warmedAtMs: 0, oldestMessageId: "" }),
    mergeDiscordChannelShowHistoryCache: async () => {},
    markDiscordChannelShowHistoryWarmed: async () => {},
    listChannelTextCaches: async () => [],
    upsertChannelTextCache: async () => {},
    listChannelMessageDedupCaches: async () => [],
    upsertChannelMessageDedupCache: async () => {},
    insertSignalCard: async () => null,
    migrateCoinActionPasteCards: async () => 0,
    markSignalCardTelegramSent: async () => {},
    claimSignalCardTelegramSend: async () => true,
    releaseSignalCardTelegramSend: async () => {},
    listSignalCards: async () => [],
    getRecentSignalCardBySymbolChannel: async () => null,
    listRecentSignalCardsBySymbolChannel: async () => [],
    listRecentSignalCardsByChannel: async () => [],
    getRecentSignalCardByChannel: async () => null,
    listSignalCardChannels: async () => [],
    getSignalCardById: async () => null,
    getSignalCardByMessageId: async () => null,
    listCardsForVerification: async () => [],
    listCardsForBacktest: async () => [],
    listActiveCardsForProximity: async () => [],
    listCardsForProgressCheck: async () => [],
    listCardsForEval: async () => [],
    updateSignalCard: async () => null,
    deleteSignalCard: async () => false,
    applyKolvipDiscordMessageSoftDelete: async () => ({ softDeleted: 0, restored: 0 }),
    deleteDiscordMessageIfCardApi: async () => false,
    deleteCommunityFeedByCardId: async () => 0,
    communityEnsureSchema: async () => {},
    communityGetMemberByToken: async () => null,
    communityGetMemberByHandle: async () => null,
    communityGetMemberByEmail: async () => null,
    communityGetMemberByGoogleSub: async () => null,
    communityGetMemberByTelegramUserId: async () => null,
    communityGetMemberById: async () => null,
    communityGetMemberByUid: async () => null,
    communitySearchMembers: async () => [],
    communityInsertAdminAudit: async () => 0,
    communityCountAdminAuditByAction: async () => 0,
    communityListAdminAudit: async () => [],
    communityGetPasswordReset: async () => null,
    communityUpsertPasswordReset: async () => {},
    communityIncrementPasswordResetAttempts: async () => {},
    communityDeletePasswordReset: async () => {},
    communityInsertMember: async () => null,
    communityUpdateMember: async () => null,
    communityAddPoints: async () => null,
    communityListMembersByPoints: async () => [],
    communityInsertCheckin: async () => {},
    communityListCheckins: async () => [],
    communityInsertPost: async () => ({ id: 0 }),
    communityGetPost: async () => null,
    communityListPosts: async () => [],
    communityInsertComment: async () => {},
    communityListComments: async () => [],
    communityHasLiked: async () => false,
    communityAddLike: async () => {},
    communityRemoveLike: async () => {},
    communityTransferTip: async () => {},
    communityListTips: async () => [],
    communityLatestTip: async () => null,
    communityInsertChatMessage: async () => null,
    communityListChatMessages: async () => [],
    communityGetChatMessage: async () => null,
    findExistingTwitterTweetIds: async () => new Set(),
    insertTwitterTweets: async () => ({ inserted: 0 }),
    markTwitterTelegramSent: async () => {},
    listTwitterTweets: async () => [],
    countTwitterListTweets: async () => 0,
    clearTwitterSeen: async () => {},
    insertCommunityFeedMessage: async () => null,
    communityGetFeedMessage: async () => null,
    listCommunityFeedMessages: async () => [],
    findCommunityFeedByCardId: async () => null,
    findCommunityFeedByTweetId: async () => null,
    updateCommunityFeedParsed: async () => null,
    updateCommunityFeedMessage: async () => null,
    upsertCommunityTwitterAuthor: async () => null,
    listCommunityTwitterAuthors: async () => [],
    getCommunityTwitterAuthor: async () => null,
    close: async () => {},
  };
}

/**
 * collect:ui 用：MySQL 失败时不抛错，返回离线 store。
 * @param {MysqlConfig} cfg
 * @param {Logger} log
 * @param {{ quiet?: boolean }} [opts]
 */
export async function tryOpenStore(cfg, log, opts = {}) {
  let result;
  try {
    const store = await openStore(cfg, log);
    result = { store, offline: false, error: null, hint: null };
  } catch (e) {
    const err = /** @type {Error} */ (e);
    const hint = formatMysqlUnavailableHint(cfg, err);
    if (!opts.quiet) {
      for (const line of hint.split("\n")) log.error(line);
    }
    result = { store: createOfflineStore(), offline: true, error: err.message, hint };
  }
  if (config.communityUseSqlite) {
    const ok = attachCommunitySqlite(result.store, log, config.communitySqlitePath);
    if (ok && result.offline) {
      log.info("MySQL 离线，社区已改用本地 SQLite");
    }
  }
  return result;
}

/**
 * MySQL 刚重启时 collect:ui 可能抢先启动。短重试后再决定是否离线。
 * @param {MysqlConfig} cfg
 * @param {Logger} log
 * @param {{ attempts?: number, delayMs?: number }} [opts]
 */
export async function tryOpenStoreWithRetry(cfg, log, opts = {}) {
  const attempts = Math.max(1, Number(opts.attempts) || 1);
  const delayMs = Math.max(200, Number(opts.delayMs) || 1500);
  /** @type {Awaited<ReturnType<typeof tryOpenStore>> | null} */
  let last = null;
  for (let i = 1; i <= attempts; i++) {
    last = await tryOpenStore(cfg, log, { quiet: i < attempts });
    if (!last.offline) {
      if (i > 1) log.info(`MySQL 已就绪（第 ${i}/${attempts} 次尝试）`);
      return last;
    }
    if (i < attempts) {
      log.warn(`MySQL 未就绪，${delayMs}ms 后重试（${i}/${attempts}）`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
  return last ?? (await tryOpenStore(cfg, log));
}
