/**
 * task-os 气泡实时源：把 auto-script 卡片、挂单/下单、CDP 发布日志，
 * 以及 kolvip 白名单频道的消息/卡片，映射成与胖猫优先队列相同的 priority_card。
 * 只读已有审计、发布日志、pending 文件和本机 collect:ui；不改实盘跟单。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  isTelegramGroupChatId,
  normalizeTelegramChatIdKey,
  readTelegramChannelProfiles,
  telegramChatIdFromSourceRef,
  telegramChatIdsMatch,
} from "./telegram-channel-profiles.js";
import { resolveCopyTradeSymbol } from "./binance-copy-trade-symbol.js";
import {
  appendMultipleLine,
  copyOpenNotionalMultipleForCard,
} from "./taskos-copy-open-notional-multiple.js";
import { isShortDirection } from "./card-direction.js";
import { loadCopyTradingSignalsLeads } from "./binance-copy-signals-config.js";
import { formatPublicCardDisplayNo } from "./card-display-seq.js";
import { cardEventIsoFromRow, parseCardTimeMs } from "./card-signal-merge.js";
import { normalizeSignalBodyForDedupe } from "./text-dedupe-normalize.js";

const _dir = path.dirname(fileURLToPath(import.meta.url));

export const DISPLAY_TIME_ZONE = "Asia/Hong_Kong";
export const DEFAULT_FEED_PORT = 3852;
export const QUEUE_LIMIT = 200;
/** Per-source in-memory / default HTTP cap for binance copy leads (30d history). */
export const COPY_QUEUE_LIMIT = 3000;
/** Hard clamp for any /queue/priority?limit= request. */
export const QUEUE_MAX_LIMIT = 3000;

export const AUTOSCRIPT_CARD_SOURCE = Object.freeze({ id: "autoscript_cards", name: "信号卡片" });
export const AUTOSCRIPT_ORDER_SOURCE = Object.freeze({ id: "autoscript_orders", name: "自动挂单/下单" });
export const AUTOSCRIPT_CDP_SOURCE = Object.freeze({ id: "autoscript_cdp", name: "CDP 发布" });

export const KOLVIP_AUTOTRADE_CHANNELS = Object.freeze([
  Object.freeze({
    key: "huajie",
    sourceId: "kolvip_huajie",
    name: "华尔街女王",
    patterns: Object.freeze(["华尔街女王"]),
    channelIds: Object.freeze(["kolvip-scan-39", "1444967575858581545"]),
    kolvipId: "39",
  }),
  Object.freeze({
    key: "lingxia",
    sourceId: "kolvip_lingxia",
    name: "零下二度VIP禁言群",
    patterns: Object.freeze(["零下二度"]),
    channelIds: Object.freeze(["kolvip-scan-13", "1559133861617602630"]),
    kolvipId: "13",
  }),
  Object.freeze({
    key: "kacang",
    sourceId: "kolvip_kacang",
    name: "kacang-团队",
    patterns: Object.freeze(["kacang"]),
    channelIds: Object.freeze(["kolvip-scan-33"]),
    kolvipId: "33",
  }),
  Object.freeze({
    key: "fx_gold",
    sourceId: "kolvip_fxgold",
    name: "FX-黄金信号",
    patterns: Object.freeze(["FX-黄金", "黄金信号"]),
    channelIds: Object.freeze(["kolvip-scan-31"]),
    kolvipId: "31",
  }),
  Object.freeze({
    key: "binance_killer",
    sourceId: "kolvip_binancekiller",
    name: "币安杀手",
    patterns: Object.freeze(["币安杀手"]),
    channelIds: Object.freeze(["kolvip-scan-37", "1444967547169669160"]),
    kolvipId: "37",
  }),
  Object.freeze({
    key: "aoying",
    sourceId: "kolvip_aoying",
    name: "熬鹰",
    patterns: Object.freeze(["熬鹰"]),
    channelIds: Object.freeze(["kolvip-scan-27"]),
    kolvipId: "27",
  }),
]);

export const AUTOSCRIPT_FEED_SOURCES = Object.freeze([
  AUTOSCRIPT_CARD_SOURCE,
  AUTOSCRIPT_ORDER_SOURCE,
  AUTOSCRIPT_CDP_SOURCE,
]);

export const BINANCE_COPY_SOURCE = Object.freeze({ id: "binance_copy_trading", name: "币安带单" });

export const BINANCE_COPY_SIG_DATA_DIR = path.join(_dir, "..", "data", "binance-copy-sig");

export const COPY_CARDS_API_RANGE = "last_30d";
/** Operate / local poll size; must exceed a busy lead's 30d raw legs. */
export const COPY_CARDS_POLL_LIMIT = 4000;

/** operate 卡片 → 带单员 id（与 binance-copy-sig-sync 对齐） */
export function leadIdFromOperateCard(card) {
  const h = String(card?.user_handle || "").trim();
  if (h.startsWith("copy-")) return h.slice(5);
  const lid = String(card?.list_id || "");
  if (lid.startsWith("binance:copy:")) return lid.split(":").pop() || "";
  return "";
}

/** 与 show/rank 同源的本地 rank 镜像（同步读，供 live-feed sources 用） */
export function loadBinanceCopySigRankSync(range = "30") {
  const p = path.join(BINANCE_COPY_SIG_DATA_DIR, `rank-${range}.json`);
  try {
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    return j?.data ?? null;
  } catch {
    return null;
  }
}

const TELEGRAM_SIG_DATA_DIR = path.join(_dir, "..", "data", "telegram-sig");

/** Telegram /eval 榜单镜像（与 5178 show/rank TG 口径一致） */
export function loadTelegramSigRankSync(range = "30") {
  const p = path.join(TELEGRAM_SIG_DATA_DIR, `rank-${range}.json`);
  try {
    const j = JSON.parse(fs.readFileSync(p, "utf8"));
    return j?.data ?? null;
  } catch {
    return null;
  }
}

/** @param {Array<Record<string, unknown>>} rows */
function attachTelegramSigRankStats(rows) {
  const rank = loadTelegramSigRankSync("30") || loadTelegramSigRankSync("all");
  const list = Array.isArray(rank?.list) ? rank.list : [];
  if (!list.length) return rows;
  /** @type {Map<string, Record<string, unknown>>} */
  const bySourceId = new Map();
  /** @type {Map<string, Record<string, unknown>>} */
  const byName = new Map();
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const chatId = String(row.chatId ?? row.chat_id ?? "").trim();
    const sid = chatId ? telegramFeedSourceId(chatId) : "";
    if (sid) bySourceId.set(sid, row);
    const name = String(row.name ?? "").trim();
    if (name) byName.set(name, row);
  }
  return rows.map((src) => {
    if (!src || src.tab !== "telegram") return src;
    const id = String(src.id ?? "");
    const hit = bySourceId.get(id) || byName.get(String(src.name ?? "").trim());
    if (!hit) return src;
    const next = { ...src };
    const wr = Number(hit.win_rate);
    if (Number.isFinite(wr)) next.win_rate = wr;
    const n = Number(hit.count);
    if (Number.isFinite(n)) {
      next.count = n;
      next.settled = n;
    }
    const cum = hit.r ?? hit.total_pnl_pct;
    const tr = Number(cum);
    if (Number.isFinite(tr)) next.total_r = Math.round(tr * 100) / 100;
    return next;
  });
}

/**
 * 合并 operate config.leads + round_trip_summary.by_lead + 本地 rank-30。
 * @param {{
 *   leads?: Array<{ id?: string, name?: string, enabled?: boolean }>,
 *   byLead?: Record<string, Record<string, unknown>>,
 *   rankRows?: Array<Record<string, unknown>>,
 * }} [ctx]
 */
export function buildCopyLeadSourceEntries(ctx = {}) {
  /** @type {Map<string, Record<string, unknown>>} */
  const map = new Map();
  const rankByName = new Map();
  for (const row of ctx.rankRows || []) {
    const name = String(row?.name || "").trim();
    if (name) rankByName.set(name, row);
  }
  function upsert(leadId, name, patch = {}) {
    const id = String(leadId || "").trim();
    if (!id) return;
    const prev = map.get(id) || { id, name: name || id, enabled: true };
    map.set(id, {
      ...prev,
      ...patch,
      id,
      name: firstText(patch.name, prev.name, name, id),
    });
  }
  for (const lead of ctx.leads || []) {
    if (lead?.enabled === false) continue;
    const lid = String(lead.id || "").trim();
    if (!lid) continue;
    upsert(lid, String(lead.name || "").trim() || lid, {
      enabled: true,
      favorite: lead.favorite === true || lead.favorite === 1 || lead.favorite === "true",
      autotrade: lead.autotrade === true || lead.autotrade === 1 || lead.autotrade === "true",
    });
  }
  for (const [leadId, summary] of Object.entries(ctx.byLead || {})) {
    const lid = String(leadId || "").trim();
    if (!lid) continue;
    const name = firstText(summary?.name, summary?.lead_name, map.get(lid)?.name, lid);
    const wr = summary?.win_rate_pct ?? summary?.win_rate;
    const trips = summary?.trip_count ?? summary?.count;
    const sumR = summary?.sum_actual_r ?? summary?.actual_r;
    upsert(lid, name, {
      win_rate: Number.isFinite(Number(wr)) ? Number(wr) : undefined,
      round_count: Number.isFinite(Number(trips)) ? Number(trips) : undefined,
      actual_r: Number.isFinite(Number(sumR)) ? Math.round(Number(sumR) * 100) / 100 : undefined,
    });
  }
  for (const row of ctx.rankRows || []) {
    const name = String(row?.name || "").trim();
    if (!name) continue;
    const leadId = String(row?.leadId ?? row?.lead_id ?? "").trim();
    let matchedId = leadId;
    if (!matchedId) {
      for (const [lid, entry] of map) {
        if (String(entry.name || "") === name) {
          matchedId = lid;
          break;
        }
      }
    }
    if (!matchedId) continue;
    const prev = map.get(matchedId) || { id: matchedId, name, enabled: true };
    const wr = row.win_rate;
    const trips = row.count;
    const r = row.r ?? row.total_pnl_pct;
    map.set(matchedId, {
      ...prev,
      id: matchedId,
      name: name || prev.name,
      // Show/rank 本地镜像（倍数加权后）优先于 Operate 回合汇总
      win_rate: Number.isFinite(Number(wr)) ? Number(wr) : prev.win_rate,
      round_count: Number.isFinite(Number(trips)) ? Number(trips) : prev.round_count,
      actual_r: Number.isFinite(Number(r)) ? Number(r) : prev.actual_r,
    });
  }
  return [...map.values()]
    .map(attachCopyLeadCatalogAliases)
    .sort((a, b) => {
      const af = a.favorite ? 1 : 0;
      const bf = b.favorite ? 1 : 0;
      if (bf !== af) return bf - af;
      const ar = Number(a.total_r ?? a.actual_r);
      const br = Number(b.total_r ?? b.actual_r);
      if (Number.isFinite(ar) && Number.isFinite(br) && br !== ar) return br - ar;
      if (Number.isFinite(br) && !Number.isFinite(ar)) return 1;
      if (Number.isFinite(ar) && !Number.isFinite(br)) return -1;
      return String(a.name || "").localeCompare(String(b.name || ""), "zh");
    });
}

/** task-os #98 读 total_r / settled；与 round_count / actual_r 同源 */
export function attachCopyLeadCatalogAliases(row) {
  if (!row || typeof row !== "object") return row;
  const next = { ...row };
  if (next.favorite) next.favorite = true;
  if (next.autotrade) next.autotrade = true;
  if (next.round_count != null && Number.isFinite(Number(next.round_count))) {
    next.settled = Number(next.round_count);
  }
  if (next.actual_r != null && Number.isFinite(Number(next.actual_r))) {
    next.total_r = Number(next.actual_r);
  }
  return next;
}

/** @param {Array<Record<string, unknown>>} leadRows */
export function copyLeadRowsToFeedSources(leadRows) {
  return (leadRows || []).map((row) => {
    const leadId = String(row.id || "").trim();
    const entry = {
      id: `copy_lead_${leadId}`,
      name: firstText(row.name, leadId),
      tab: "copy",
      leadId,
    };
    if (row.win_rate != null && Number.isFinite(Number(row.win_rate))) {
      entry.win_rate = Number(row.win_rate);
    }
    if (row.round_count != null && Number.isFinite(Number(row.round_count))) {
      entry.round_count = Number(row.round_count);
      entry.settled = Number(row.round_count);
    }
    if (row.actual_r != null && Number.isFinite(Number(row.actual_r))) {
      entry.actual_r = Number(row.actual_r);
      entry.total_r = Number(row.actual_r);
    }
    if (row.enabled === false) entry.enabled = false;
    if (row.favorite) entry.favorite = true;
    if (row.autotrade) entry.autotrade = true;
    return entry;
  }).filter((s) => s.leadId);
}

/** @param {{ copyLeads?: Array<Record<string, unknown>> }} [opts] */
export function feedSourceListWithCopyLeads(opts = {}) {
  const base = feedSourceList();
  const seen = new Set(base.map((s) => s.id));
  const extra = copyLeadRowsToFeedSources(opts.copyLeads).filter((s) => !seen.has(s.id));
  return base.concat(extra);
}

export const KOLVIP_STRATEGY_CHANNELS = Object.freeze([
  Object.freeze({
    key: "dabiaoke",
    sourceId: "strategy_dabiaoke",
    name: "大镖客会员策略",
    patterns: Object.freeze(["大镖客", "大镖客vip"]),
    channelIds: Object.freeze(["kolvip-scan-1", "1444962339743989843"]),
    kolvipId: "1",
  }),
  Object.freeze({
    key: "drhash",
    sourceId: "strategy_drhash",
    name: "Dr.Hash会员群",
    patterns: Object.freeze(["Dr.Hash", "Dr Hash", "dr-hash", "Hash会员"]),
    channelIds: Object.freeze(["1561796495492259901"]),
    kolvipId: "",
  }),
]);

/** @param {string} chatId */
export function telegramFeedSourceId(chatId) {
  const id = String(chatId ?? "").trim();
  if (!id) return "";
  return `tg_${id.replace(/^-/, "")}`;
}

/** channel_profiles 未收录时，气泡/小程序仍展示并映射卡片（与 TELEGRAM_FEED_SOURCES 对齐）。 */
export const TELEGRAM_FEED_CHANNEL_FALLBACKS = Object.freeze([
  Object.freeze({ chatId: "-1006046756625", name: "核動力鈔級玩家" }),
]);

/** @param {string} sourceId e.g. tg_1006046756625 */
export function telegramChatIdFromFeedSourceId(sourceId) {
  const s = String(sourceId ?? "").trim();
  const m = /^tg_(\d{5,22})$/.exec(s);
  if (!m) return "";
  return `-${m[1]}`;
}

export function loadTelegramFeedChannelSources() {
  const { channels } = readTelegramChannelProfiles();
  /** @type {Map<string, { sourceId: string, name: string, chatId: string, favorite?: boolean, profileOrder?: number }>} */
  const byChat = new Map();
  for (const c of channels) {
    const id = String(c.chatId ?? "").trim();
    if (!id || !isTelegramGroupChatId(id)) continue;
    const sourceId = telegramFeedSourceId(id);
    if (!sourceId) continue;
    const label = String(c.name ?? "").trim() || id;
    const prev = byChat.get(id);
    byChat.set(id, {
      sourceId,
      name: label,
      chatId: id,
      favorite: c.favorite === true || prev?.favorite === true,
      profileOrder:
        c.profileOrder != null && Number.isFinite(Number(c.profileOrder))
          ? Number(c.profileOrder)
          : prev?.profileOrder,
    });
  }
  const fallbackAdd = (chatId, name) => {
    const id = String(chatId ?? "").trim();
    if (!id || !isTelegramGroupChatId(id)) return;
    if (byChat.has(id)) return;
    const sourceId = telegramFeedSourceId(id);
    if (!sourceId) return;
    byChat.set(id, { sourceId, name: String(name ?? "").trim() || id, chatId: id });
  };
  for (const fb of TELEGRAM_FEED_CHANNEL_FALLBACKS) fallbackAdd(fb.chatId, fb.name);
  return [...byChat.values()];
}

/** collect:ui Telegram live 行 → priority_card（与 mapCollectUiMessage 同款 meta） */
export function mapTelegramLiveMessage(msg) {
  if (!msg || typeof msg !== "object") return null;
  const chatId = firstText(msg.chatId, msg.chat_id);
  if (!isTelegramGroupChatId(chatId)) return null;
  const ch = loadTelegramFeedChannelSources().find((c) => telegramChatIdsMatch(c.chatId, chatId));
  if (!ch) return null;
  const messageId = firstText(msg.messageId, msg.message_id, msg.id);
  const at = isoOf(msg.at, msg.at_iso, msg.receivedAt, msg.received_at_ms);
  const text = firstText(msg.text, msg.content, msg.body);
  const channelName = firstText(msg.chatName, msg.chat_name, ch.name);
  return priorityCard(
    `tgmsg:${ch.sourceId}:${messageId || msg.id || at}`,
    ch.sourceId,
    at,
    {
      title: firstText(msg.sender, channelName, "消息"),
      text: clip(text, 240) || "(无文本)",
      channel: channelName,
      messageId,
    },
    {
      kind: "message",
      via: "message",
      event: "ingest",
      messageId,
      channelId: chatId,
      telegramChatId: chatId,
      signalOrigin: "telegram",
    },
  );
}

const SECRET_KEY = /(token|secret|api[_-]?key|cookie|password|authorization|webhook|passphrase)/i;
const CDP_KEEP = new Set([
  "platform_ok",
  "platform_fail",
  "platform_success",
  "run_end",
  "cdp_connect_fail",
]);

export function defaultPipelineAuditDir() {
  return path.join(_dir, "..", "data", "kolvip-pipeline-audit");
}

export function defaultTradeAuditDir() {
  return path.join(_dir, "..", "data", "bitget-trade-audit");
}

export function defaultRangePendingPath() {
  return path.join(_dir, "..", "data", "range-entry-pending.json");
}

export function defaultPublishLogDir() {
  return path.resolve(_dir, "..", "..", "..", "python-ai-operate", "output", "publish_logs");
}

export function hongKongDay(d = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: DISPLAY_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

export function hongKongDayOffset(days, from = new Date()) {
  return hongKongDay(new Date(from.getTime() + days * 86400000));
}

/** @param {{ channelId?: unknown, channelName?: unknown, messageId?: unknown }} row */
export function matchKolvipAutotradeChannel(row = {}) {
  const id = String(row.channelId ?? row.channel_id ?? "").trim();
  const name = String(row.channelName ?? row.channel_name ?? "").trim();
  const mid = String(row.messageId ?? row.message_id ?? "").trim();
  for (const ch of KOLVIP_AUTOTRADE_CHANNELS) {
    if (id && ch.channelIds.includes(id)) return ch;
    if (id && id === `kolvip-scan-${ch.kolvipId}`) return ch;
    if (mid && mid.startsWith(`kolvip-${ch.kolvipId}-`)) return ch;
    if (name && ch.patterns.some((p) => name.includes(p))) return ch;
  }
  return null;
}

/** @param {{ channelId?: unknown, channelName?: unknown, messageId?: unknown }} row */
export function matchKolvipStrategyChannel(row = {}) {
  const id = String(row.channelId ?? row.channel_id ?? "").trim();
  const name = String(row.channelName ?? row.channel_name ?? "").trim();
  const mid = String(row.messageId ?? row.message_id ?? "").trim();
  for (const ch of KOLVIP_STRATEGY_CHANNELS) {
    if (id && ch.channelIds.includes(id)) return ch;
    if (ch.kolvipId && id === `kolvip-scan-${ch.kolvipId}`) return ch;
    if (ch.kolvipId && mid && mid.startsWith(`kolvip-${ch.kolvipId}-`)) return ch;
    if (name && ch.patterns.some((p) => name.includes(p))) return ch;
  }
  return null;
}

/**
 * @param {{ channelId?: unknown, sourceType?: unknown, sourceRef?: unknown }} card
 */
export function matchTelegramFeedChannel(card = {}) {
  const st = String(card.sourceType ?? "").toLowerCase();
  let channelId = normalizeTelegramChatIdKey(firstText(card.channelId, card.channel_id));
  if (!isTelegramGroupChatId(channelId)) {
    channelId = telegramChatIdFromSourceRef(card.sourceRef) || channelId;
  }
  if (st !== "telegram" && !isTelegramGroupChatId(channelId)) return null;
  for (const ch of loadTelegramFeedChannelSources()) {
    if (telegramChatIdsMatch(ch.chatId, channelId)) return ch;
  }
  return null;
}

/** kolvip / telegram 等卡片来源，供 task-os 与 main 汇总展示 */
export function inferFeedOrigin(probe = {}) {
  if (matchTelegramFeedChannel(probe)) return "telegram";
  const strategyCh = matchKolvipStrategyChannel(probe);
  const ch = strategyCh ? null : matchKolvipAutotradeChannel(probe);
  if (strategyCh || ch) return "kolvip";
  const st = String(probe.sourceType ?? probe.source_type ?? "").toLowerCase();
  if (st === "telegram") return "telegram";
  if (st.includes("kolvip")) return "kolvip";
  const id = firstText(probe.channelId, probe.channel_id);
  const mid = firstText(probe.messageId, probe.message_id);
  if (/kolvip/i.test(id) || /^kolvip-\d+-/.test(mid)) return "kolvip";
  if (isTelegramGroupChatId(id)) return "telegram";
  const name = firstText(probe.channel, probe.channelName, probe.channel_name);
  if (
    name
    && (matchKolvipStrategyChannel({ channelName: name })
      || matchKolvipAutotradeChannel({ channelName: name }))
  ) {
    return "kolvip";
  }
  return "";
}

function withFeedOrigin(meta, probe) {
  const signalOrigin = firstText(meta.signalOrigin, inferFeedOrigin(probe));
  return signalOrigin ? { ...meta, signalOrigin } : meta;
}

export function priorityFeedTabForSource(sourceId) {
  const s = String(sourceId || "");
  if (!s) return "main";
  if (s === BINANCE_COPY_SOURCE.id || s.startsWith("copy_lead_")) return "copy";
  if (s.startsWith("tg_")) return "telegram";
  if (s.startsWith("strategy_")) return "strategy";
  return "main";
}

export function isAutoscriptFeedSourceId(id) {
  const s = String(id || "");
  return AUTOSCRIPT_FEED_SOURCES.some((x) => x.id === s)
    || KOLVIP_AUTOTRADE_CHANNELS.some((x) => x.sourceId === s);
}

export function isExtendedFeedSourceId(id) {
  if (isAutoscriptFeedSourceId(id)) return true;
  const tab = priorityFeedTabForSource(id);
  return tab === "copy" || tab === "telegram" || tab === "strategy";
}

export function feedSourceList() {
  const base = [
    ...AUTOSCRIPT_FEED_SOURCES.map((s) => ({ id: s.id, name: s.name, tab: "main" })),
    ...KOLVIP_AUTOTRADE_CHANNELS.map((s) => ({ id: s.sourceId, name: s.name, tab: "main" })),
    ...KOLVIP_STRATEGY_CHANNELS.map((s) => ({ id: s.sourceId, name: s.name, tab: "strategy" })),
    ...loadTelegramFeedChannelSources().map((s) => {
      const row = {
        id: s.sourceId,
        name: s.name,
        tab: "telegram",
      };
      if (s.favorite) row.favorite = true;
      if (s.profileOrder != null && Number.isFinite(Number(s.profileOrder))) {
        row.profileOrder = Number(s.profileOrder);
      }
      return row;
    }),
    { id: BINANCE_COPY_SOURCE.id, name: BINANCE_COPY_SOURCE.name, tab: "copy" },
  ];
  return attachTelegramSigRankStats(base);
}

function clip(v, max = 280) {
  if (v == null) return "";
  const s = typeof v === "string" ? v : (() => {
    try { return JSON.stringify(v); } catch { return String(v); }
  })();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function cleanFields(obj) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v == null || v === "") continue;
    if (SECRET_KEY.test(k)) continue;
    if (typeof v === "string" && SECRET_KEY.test(v) && /https?:\/\//i.test(v)) continue;
    out[k] = typeof v === "string" ? clip(v) : v;
  }
  return out;
}

function isoOf(...vals) {
  for (const v of vals) {
    if (v == null || v === "") continue;
    if (typeof v === "number" && Number.isFinite(v)) {
      const n = v < 1e12 ? v * 1000 : v;
      const d = new Date(n);
      if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    const s = String(v).trim();
    if (!s) continue;
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return "";
}

function firstText(...vals) {
  for (const v of vals) {
    if (v == null) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return "";
}

/**
 * @param {string} id
 * @param {string} source
 * @param {string} createdAt
 * @param {Record<string, unknown>} card
 * @param {Record<string, unknown>} meta
 */

/**
 * Stable id for 自动挂单/下单 rows: venue + cardId (or order/client id).
 * Timestamps must not be part of the id, or each order_persist poll appends a new card.
 */
export function autoscriptOrderItemId(row = {}, extras = {}) {
  const order = (row && row.bitgetOrder && typeof row.bitgetOrder === "object")
    ? row.bitgetOrder
    : (extras.order && typeof extras.order === "object" ? extras.order : {});
  const exchange = firstText(
    extras.exchange,
    row && row.exchange,
    row && row.target,
    order.exchange,
    "bitget",
  ).toLowerCase() || "x";
  const key = firstText(
    extras.cardId,
    row && row.cardId != null ? String(row.cardId) : "",
    row && row.card_id,
    order.openOrderId,
    order.orderId,
    order.order_id,
    row && row.orderId,
    row && row.openOrderId,
    order.clientOid,
    order.client_oid,
    row && row.clientOid,
    extras.fallback,
  );
  if (!key) return "";
  return `order:${exchange}:${key}`;
}

export function orderItemFingerprint(item) {
  const card = item && item.card && typeof item.card === "object" ? item.card : {};
  const meta = item && item.meta && typeof item.meta === "object" ? item.meta : {};
  return [
    card.status, card.reason, card.title, card.text, card.entry,
    card.symbol, card.direction, card.exchange, card.cardId,
    meta.event, meta.result, meta.reason,
  ].map((v) => String(v == null ? "" : v)).join("\0");
}

export function orderItemMeaningfullyChanged(prev, next) {
  if (!prev || !next) return true;
  return orderItemFingerprint(prev) !== orderItemFingerprint(next);
}

export function preferNewerPriorityItem(prev, next) {
  if (!next) return prev;
  if (!prev) return next;
  const ta = Date.parse(next.createdAt || "") || 0;
  const tb = Date.parse(prev.createdAt || "") || 0;
  return ta >= tb ? next : prev;
}

export function priorityCard(id, source, createdAt, card, meta) {
  if (!id || !source) return null;
  return {
    type: "priority_card",
    id: String(id),
    source: String(source),
    createdAt: createdAt || "",
    card: cleanFields(card),
    meta: cleanFields(meta),
  };
}

export function mapPipelineAuditRow(row) {
  if (!row || typeof row !== "object") return [];
  const ev = String(row.event || "").trim();
  const strategyCh = matchKolvipStrategyChannel(row);
  const ch = strategyCh ? null : matchKolvipAutotradeChannel(row);
  const at = isoOf(row.at);
  const symbol = firstText(row.symbol);
  const direction = firstText(row.direction);
  const channelName = firstText(row.channelName, ch?.name);
  const cardId = row.cardId != null ? String(row.cardId) : "";
  const messageId = firstText(row.messageId);
  const out = [];

  if (ev === "card_create") {
    const text = [symbol, direction, channelName, cardId && `#${cardId}`].filter(Boolean).join(" · ");
    const card = {
      symbol,
      direction,
      title: cardId ? `卡片 #${cardId}` : "信号卡片",
      text: text || "已建卡",
      channel: channelName,
      cardId,
    };
    const meta = withFeedOrigin(
      { kind: "card", via: "card", event: ev, result: row.result, messageId, channelId: row.channelId },
      { ...row, channelName, messageId, channelId: row.channelId },
    );
    out.push(priorityCard(`card:${cardId || messageId || at}`, AUTOSCRIPT_CARD_SOURCE.id, at, card, meta));
    if (strategyCh) {
      out.push(priorityCard(
        `strategycard:${strategyCh.sourceId}:${cardId || messageId || at}`,
        strategyCh.sourceId,
        at,
        card,
        { ...meta, kind: "card", channel: strategyCh.name },
      ));
    } else if (ch) {
      out.push(priorityCard(`chcard:${ch.sourceId}:${cardId || messageId || at}`, ch.sourceId, at, card, { ...meta, kind: "card" }));
    }
    return out.filter(Boolean);
  }

  if ((ev === "ingest" || ev === "tg_push") && strategyCh) {
    const result = firstText(row.result, row.reason);
    const text = firstText(row.text, row.content, row.preview)
      || [ev === "tg_push" ? "已推送" : "消息入库", result, messageId].filter(Boolean).join(" · ");
    out.push(priorityCard(
      `msg:${strategyCh.sourceId}:${messageId || at}`,
      strategyCh.sourceId,
      at,
      { title: ev === "tg_push" ? "推送" : "消息", text, channel: strategyCh.name, messageId },
      { kind: "message", via: "message", event: ev, result, reason: row.reason, messageId, channelId: row.channelId },
    ));
    return out.filter(Boolean);
  }

  if ((ev === "ingest" || ev === "tg_push") && ch) {
    const result = firstText(row.result, row.reason);
    const text = firstText(row.text, row.content, row.preview)
      || [ev === "tg_push" ? "已推送" : "消息入库", result, messageId].filter(Boolean).join(" · ");
    out.push(priorityCard(
      `msg:${ch.sourceId}:${messageId || at}`,
      ch.sourceId,
      at,
      { title: ev === "tg_push" ? "推送" : "消息", text, channel: ch.name, messageId },
      { kind: "message", via: "message", event: ev, result, reason: row.reason, messageId, channelId: row.channelId },
    ));
    return out.filter(Boolean);
  }

  if (ev === "trade" || ev === "trade_gate") {
    const exchange = firstText(row.target, row.exchange);
    const status = ev === "trade_gate"
      ? firstText(row.result, "gate")
      : firstText(row.result, row.reason, "attempted");
    const reason = firstText(row.reason, row.detail);
    const title = ev === "trade_gate" ? "下单门禁" : "自动下单";
    const text = [exchange || "交易所", status, reason, symbol, direction, cardId && `#${cardId}`]
      .filter(Boolean).join(" · ");
    out.push(priorityCard(
      autoscriptOrderItemId(row, { exchange: exchange || "x", cardId, fallback: messageId || at }),
      AUTOSCRIPT_ORDER_SOURCE.id,
      at,
      { symbol, direction, title, text, status, exchange, reason, cardId, channel: channelName },
      withFeedOrigin(
        { kind: "order", via: "order", event: ev, result: row.result, reason, exchange, cardId },
        { ...row, channelName, messageId, channelId: row.channelId },
      ),
    ));
    return out.filter(Boolean);
  }

  return out;
}

export function mapTradeAuditRow(row) {
  if (!row || typeof row !== "object") return null;
  const at = isoOf(row.at);
  const exchange = firstText(row.exchange, "bitget");
  const order = row.bitgetOrder && typeof row.bitgetOrder === "object" ? row.bitgetOrder : {};
  const status = firstText(order.status, row.status, row.event, "unknown");
  const reason = firstText(order.reason, order.error, row.error, row.reason);
  const symbol = firstText(row.symbol, order.symbol);
  let direction = firstText(row.direction, order.side, order.direction);
  if (direction && direction.length > 16 && !/^(long|short|buy|sell|做多|做空|多|空)$/i.test(direction)) {
    direction = direction.slice(0, 16);
  }
  const cardId = row.cardId != null ? String(row.cardId) : "";
  const dry = row.dryRun === true ? "演练" : "";
  const margin = row.orderSizeUsdt != null ? `${row.orderSizeUsdt}U` : "";
  const title = `${exchange.toUpperCase()} ${status}`;
  const text = [dry, margin, reason, cardId && `#${cardId}`].filter(Boolean).join(" · ");
  const channelName = firstText(row.channelName, row.channel);
  return priorityCard(
    autoscriptOrderItemId(row, { exchange, cardId, fallback: at || firstText(row.event) }),
    AUTOSCRIPT_ORDER_SOURCE.id,
    at,
    { symbol, direction, title, text, status, exchange, reason, cardId, channel: channelName },
    withFeedOrigin(
      {
        kind: "order",
        via: "order",
        event: firstText(row.event, "order_persist"),
        result: status,
        reason,
        exchange,
        dryRun: row.dryRun === true,
      },
      { ...row, channelName },
    ),
  );
}

export function mapRangePendingItem(item) {
  if (!item || typeof item !== "object") return null;
  const statusRaw = firstText(item.status, "waiting");
  if (statusRaw !== "waiting") return null;
  const exchange = firstText(item.exchange, "bitget");
  const cardId = item.cardId != null ? String(item.cardId) : "";
  const symbol = firstText(item.symbol);
  const direction = firstText(item.direction);
  const low = item.range && item.range.low != null ? item.range.low : item.low ?? item.entryLow;
  const high = item.range && item.range.high != null ? item.range.high : item.high ?? item.entryHigh;
  const range = (low != null && high != null) ? `${low}–${high}` : firstText(item.entry, item.entryRange);
  const at = isoOf(item.updatedAt, item.createdAt);
  const text = ["待触发区间市价", range, cardId && `#${cardId}`].filter(Boolean).join(" · ");
  return priorityCard(
    autoscriptOrderItemId(item, { exchange, cardId, fallback: firstText(item.key, at) }),
    AUTOSCRIPT_ORDER_SOURCE.id,
    at,
    { symbol, direction, title: `${exchange.toUpperCase()} 待触发`, text, status: "waiting", exchange, reason: "awaiting_range_entry", cardId, entry: range },
    { kind: "order", via: "order", event: "range_pending", result: "waiting", exchange, cardId },
  );
}

/** Colon-free job segment for `cdp:<event>:<jobId>:<tail>` (desktop parseCdpItemId). */
export function cdpQueueJobId(row = {}) {
  const raw = firstText(row.job_id, row.jobId, row.content_ref, row.contentRef);
  if (raw) return raw.replaceAll(":", "-");
  const at = isoOf(row.ts, row.at, row.time);
  return at ? at.replaceAll(":", "-") : "";
}

function nestedSignal(row) {
  return row && row.signal && typeof row.signal === "object" && !Array.isArray(row.signal)
    ? row.signal
    : {};
}

export function mapPublishLogRow(row) {
  if (!row || typeof row !== "object") return null;
  const ev = firstText(row.event);
  if (!CDP_KEEP.has(ev)) return null;
  const at = isoOf(row.ts, row.at, row.time);
  const platform = firstText(row.platform_name, row.platform);
  const result = ev === "platform_ok" || ev === "platform_success" || (ev === "run_end" && Number(row.success_count) > 0)
    ? "ok"
    : ev === "run_end"
      ? (row.aborted ? "aborted" : "fail")
      : "fail";
  const message = firstText(row.message);
  const job = cdpQueueJobId(row);
  const sig = nestedSignal(row);
  const channel = firstText(row.channel, row.channelName, row.channel_name, sig.channel, sig.channelName);
  const symbol = firstText(row.symbol, sig.symbol);
  const direction = firstText(row.direction, sig.direction);
  const cardOpenedAt = firstText(
    row.cardOpenedAt,
    row.card_opened_at,
    row.openedAt,
    row.signalAt,
    sig.cardOpenedAt,
    sig.openedAt,
    sig.signalAt,
  );
  const cardId = firstText(row.cardId, row.card_id, sig.cardId, sig.card_id);
  const successRaw = row.successCount != null ? row.successCount : row.success_count;
  const totalRaw = row.total != null ? row.total : row.totalCount;
  const title = platform ? `${platform} ${result === "ok" ? "成功" : "失败"}` : (ev === "run_end" ? "发布结束" : ev);
  const text = message || [ev, platform, result, successRaw != null ? `${successRaw}/${totalRaw ?? "?"}` : ""]
    .filter(Boolean).join(" · ");
  const card = { title, text, status: result, platform, reason: firstText(row.failure_category, row.step) };
  if (channel) card.channel = channel;
  if (symbol) card.symbol = symbol;
  if (direction) card.direction = direction;
  if (cardOpenedAt) card.cardOpenedAt = cardOpenedAt;
  if (cardId) card.cardId = cardId;
  const meta = withFeedOrigin(
    { kind: "cdp", via: "cdp", event: ev, result, platform, jobId: job },
    {
      channelName: channel,
      channelId: firstText(row.channelId, sig.channelId),
      messageId: firstText(row.messageId, sig.messageId),
      sourceType: firstText(row.signalOrigin, row.sourceType, sig.sourceType, sig.origin),
    },
  );
  if (channel) meta.channel = channel;
  if (symbol) meta.symbol = symbol;
  if (direction) meta.direction = direction;
  if (cardOpenedAt) meta.cardOpenedAt = cardOpenedAt;
  if (cardId) meta.cardId = cardId;
  if (successRaw != null && successRaw !== "" && Number.isFinite(Number(successRaw))) {
    meta.successCount = Number(successRaw);
  }
  if (totalRaw != null && totalRaw !== "" && Number.isFinite(Number(totalRaw))) {
    meta.total = Number(totalRaw);
  }
  return priorityCard(
    `cdp:${ev}:${job}:${firstText(row.platform, "all")}`,
    AUTOSCRIPT_CDP_SOURCE.id,
    at,
    card,
    meta,
  );
}

export function mapCollectUiCard(card) {
  if (!card || typeof card !== "object") return [];
  const parsed = (card.parsedJson && typeof card.parsedJson === "object") ? card.parsedJson : {};
  const internalId = card.id != null ? String(card.id) : firstText(card.uid);
  if (!internalId) return [];
  const displayNo = card.displayNo != null ? Number(card.displayNo) : Number(card.display_no);
  const cardId =
    Number.isFinite(displayNo) && displayNo > 0
      ? formatPublicCardDisplayNo(displayNo)
      : internalId;
  const symbol = firstText(parsed.symbol, parsed.asset, card.symbol);
  const direction = firstText(parsed.direction, card.direction);
  const row = {
    channelId: card.channelId,
    channelName: card.channelName,
    messageId: card.messageId,
  };
  const strategyCh = matchKolvipStrategyChannel(row);
  const ch = strategyCh ? null : matchKolvipAutotradeChannel(row);
  const tg = matchTelegramFeedChannel(card);
  const at =
    cardEventIsoFromRow(card) ||
    isoOf(card.signalAt, card.signal_at, card.createdAt, card.created_at, card.telegramSentAt, card.updatedAt);
  const messageCreatedAtMs = parseCardTimeMs(card);
  const entry = firstText(parsed.entry, card.entry);
  const title = firstText(parsed.title, cardId && `卡片 #${cardId}`);
  const text = firstText(card.body, card.rawContent, [symbol, direction, entry].filter(Boolean).join(" "));
  const payload = {
    symbol,
    direction,
    title,
    text: clip(text, 200),
    entry,
    cardId,
    channel: firstText(card.channelName, strategyCh?.name, ch?.name, tg?.name),
  };
  const originProbe = {
    ...card,
    channelName: payload.channel,
    messageId: card.messageId,
    channelId: card.channelId,
  };
  const meta = withFeedOrigin(
    {
      kind: "card",
      via: "card",
      event: "card_create",
      messageId: card.messageId,
      channelId: card.channelId,
      status: card.status,
      signalAt: at,
      messageCreatedAtMs:
        Number.isFinite(messageCreatedAtMs) && messageCreatedAtMs > 0 ? messageCreatedAtMs : null,
      internalCardId: internalId,
      sourceTextHash: card.sourceTextHash ?? card.source_text_hash ?? null,
    },
    originProbe,
  );
  const out = [
    priorityCard(`card:${cardId}`, AUTOSCRIPT_CARD_SOURCE.id, at, payload, meta),
  ];
  if (tg) {
    out.push(priorityCard(
      `tgcard:${tg.sourceId}:${cardId}`,
      tg.sourceId,
      at,
      payload,
      { ...meta, telegramChatId: tg.chatId, signalOrigin: "telegram" },
    ));
  }
  if (strategyCh) {
    out.push(priorityCard(`strategycard:${strategyCh.sourceId}:${cardId}`, strategyCh.sourceId, at, payload, meta));
  } else if (ch) {
    out.push(priorityCard(`chcard:${ch.sourceId}:${cardId}`, ch.sourceId, at, payload, meta));
  }
  return out.filter(Boolean);
}

function copyDirectionLabel(sig) {
  const raw = firstText(sig?.direction, sig?.side, sig?.raw_action);
  const s = String(raw || "").toLowerCase();
  if (s === "long" || /多/.test(String(raw))) return "做多";
  if (s === "short" || /空/.test(String(raw))) return "做空";
  return raw;
}

function sigRefContentId(card) {
  const sig = card?.signal && typeof card.signal === "object" ? card.signal : {};
  const st = sig.copy_settlement && typeof sig.copy_settlement === "object" ? sig.copy_settlement : {};
  return firstText(st.content_id, st.open_content_id, st.close_content_id, sig.content_id);
}

/** @param {...unknown} vals */
function pickCopyNum(...vals) {
  for (const v of vals) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** @param {...unknown} vals */
function pickCopyText(...vals) {
  for (const v of vals) {
    const s = String(v ?? "").trim();
    if (s) return s;
  }
  return "";
}

/** @param {number} n */
function formatCopyPnlPct(n) {
  if (!Number.isFinite(n)) return "";
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

/** @param {string} direction @param {number|null} openPx @param {number|null} closePx */
function copyLegPnlPct(direction, openPx, closePx) {
  if (!Number.isFinite(openPx) || !Number.isFinite(closePx) || openPx <= 0) return null;
  const short = isShortDirection(direction) || /空|short/i.test(String(direction));
  const pct = short ? ((openPx - closePx) / openPx) * 100 : ((closePx - openPx) / openPx) * 100;
  return Number.isFinite(pct) ? pct : null;
}

/** @param {string} t */
function clipCopyTimeLabel(t) {
  const s = String(t ?? "").trim();
  if (!s) return "";
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const d = new Date(s);
    if (!Number.isNaN(d.getTime())) {
      return new Intl.DateTimeFormat("zh-CN", {
        timeZone: DISPLAY_TIME_ZONE,
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(d);
    }
  }
  return s.length > 16 ? s.slice(0, 16) : s;
}

/** @param {Record<string, unknown>} card operate /api/signals/cards 行 */
export function mapOperateCopyTradeCard(card) {
  if (!card || typeof card !== "object") return null;
  const modes = Array.isArray(card.source_modes) ? card.source_modes : [];
  const mode = String(card.source_mode || "").trim();
  const isCopy = mode === "binance_copy_trading" || modes.includes("binance_copy_trading");
  if (!isCopy) return null;
  const listId = String(card.list_id || "");
  const leadId = firstText(
    listId.split(":").pop(),
    String(card.user_handle || "").replace(/^copy-/, ""),
  );
  const name = firstText(card.author, card.channel?.channelName, leadId, BINANCE_COPY_SOURCE.name);
  const sourceId = leadId ? `copy_lead_${leadId}` : BINANCE_COPY_SOURCE.id;
  const at = isoOf(card.created_at, card._created_at_ts, card.parsed_at);
  const sig = card.signal && typeof card.signal === "object" ? card.signal : {};
  const tweetId = firstText(card.tweet_id, card.id, card.content_id);
  const contentId = firstText(card.content_id, sigRefContentId(card), tweetId);
  const path = sig.copy_path && typeof sig.copy_path === "object" ? sig.copy_path : {};
  const rt = sig.round_trip && typeof sig.round_trip === "object" ? sig.round_trip : {};
  const settlement = sig.copy_settlement && typeof sig.copy_settlement === "object" ? sig.copy_settlement : {};
  const legs = sig.copy_round_legs && typeof sig.copy_round_legs === "object" ? sig.copy_round_legs : {};
  if (settlement.status === "settled" && settlement.role === "open") return null;
  const rawAction = firstText(sig.raw_action, String(card.raw_text || "").split(/\s/)[0]);
  const { symbol } = resolveCopyTradeSymbol(card);
  const direction = copyDirectionLabel(sig);
  const entry = firstText(sig.entry, Array.isArray(sig.entries) ? sig.entries[0] : "");
  let baseText = firstText(sig.summary, card.text, card.display_blurb, card.raw_text) || "带单操作";
  const isCloseAction = /平/.test(rawAction) || settlement.role === "close";
  const isRound = settlement.role === "round" || (settlement.status === "settled" && legs.open_time);
  const isSettled = settlement.status === "settled" || settlement.pnl_pct != null || legs.pnl_pct != null;
  const isOpenPending = settlement.status === "open";
  const openPx = pickCopyNum(
    legs.open_entry_px,
    legs.entry_px,
    settlement.entry_px,
    rt.open_entry_px,
    path.entry,
  );
  const closePx = pickCopyNum(
    legs.close_exit_px,
    legs.exit_px,
    settlement.exit_px,
    rt.exit_px,
    rt.close_exit_px,
    path.exit,
    isCloseAction ? entry : null,
  );
  const openTimeLabel = clipCopyTimeLabel(
    pickCopyText(legs.open_time, legs.open_time_label, settlement.open_time, rt.open_time, rt.open_time_label),
  );
  const closeTimeLabel = clipCopyTimeLabel(
    pickCopyText(
      legs.close_time,
      legs.close_time_label,
      settlement.close_time,
      settlement.settled_at,
      rt.close_time,
      rt.close_time_label,
      card.display_time,
      card.time_label,
    ),
  );
  let yieldPct = pickCopyNum(settlement.pnl_pct, rt.actual_pnl_pct, legs.pnl_pct);
  if (yieldPct == null && openPx != null && closePx != null) {
    yieldPct = copyLegPnlPct(direction, openPx, closePx);
  }
  const pnlStr = yieldPct != null ? formatCopyPnlPct(yieldPct) : "";
  let copySummary = "";
  let headline = "";
  if (isSettled) {
    headline = `【${isRound ? "回合结算" : isCloseAction ? "平仓结算" : "已结算"}】${symbol || "—"}`;
    if (pnlStr) headline += ` 盈亏 ${pnlStr}`;
    const legLine = [
      openTimeLabel ? `开 ${openTimeLabel}` : "",
      openPx != null ? `@${openPx}` : "",
      "→",
      closeTimeLabel ? `平 ${closeTimeLabel}` : "",
      closePx != null ? `@${closePx}` : "",
    ]
      .filter(Boolean)
      .join(" ");
    if (legLine.replace(/→/g, "").trim()) {
      headline += ` · ${legLine}`;
    } else if (openPx != null && closePx != null) {
      headline += ` · ${openPx}→${closePx}`;
    }
    copySummary = [pnlStr && `盈亏 ${pnlStr}`, legLine.replace(/\s+/g, " ").trim()]
      .filter(Boolean)
      .join(" · ");
  } else if (isCloseAction) {
    headline = `【平仓】${symbol || "—"} ${direction || ""}`.trim();
    if (pnlStr) headline += ` · 盈亏 ${pnlStr}`;
    if (openPx != null) headline += ` · 均价 ${openPx}`;
    if (closePx != null) headline += ` → 平 ${closePx}`;
    copySummary = [
      pnlStr && `盈亏 ${pnlStr}`,
      openPx != null && `均价 ${openPx}`,
      closePx != null && `平仓价 ${closePx}`,
    ]
      .filter(Boolean)
      .join(" · ");
  } else if (isOpenPending || /开/.test(rawAction)) {
    headline = `【开仓】${symbol || "—"} ${direction || ""}`.trim();
    if (entry) headline += ` · 入场 ${entry}`;
  }
  const text = headline ? `${headline}\n${clip(baseText, 220)}` : clip(baseText, 240);
  // 跟单气泡：按 auto-script 博主明细「倍数 = 本笔开仓价值 ÷ 该带单员上月日历月平均开仓价值」补一行
  let openNotionalMultiple = null;
  try {
    openNotionalMultiple = copyOpenNotionalMultipleForCard(card, leadId);
  } catch {
    openNotionalMultiple = null;
  }
  const textWithMultiple = openNotionalMultiple
    ? appendMultipleLine(text, openNotionalMultiple.line)
    : text;
  const payload = {
    symbol,
    direction,
    title: name,
    text: textWithMultiple,
    channel: name,
    cardId: tweetId,
    entry,
    yield_pct: yieldPct != null ? yieldPct : undefined,
  };
  if (openPx != null) payload.avg_entry_px = openPx;
  if (closePx != null) payload.close_px = closePx;
  if (copySummary) payload.copy_summary = copySummary;
  if (openTimeLabel) payload.open_time_label = openTimeLabel;
  if (closeTimeLabel) payload.close_time_label = closeTimeLabel;
  const actualRRaw = settlement.actual_r ?? path.actual_r ?? legs.actual_r;
  const actualR = actualRRaw != null && Number.isFinite(Number(actualRRaw)) ? Number(actualRRaw) : null;
  if (actualR != null) payload.actual_r = actualR;
  const event = isSettled ? "copy_settled" : (isCloseAction ? "copy_close" : "copy_open");
  const meta = {
    kind: "card",
    via: "copy_trading",
    event,
    leadId,
    listId: listId || undefined,
    contentId: contentId || undefined,
    copySettlement: settlement.status ? settlement : undefined,
    copyRound: Object.keys(legs).length ? legs : undefined,
    isClose: isCloseAction || event === "copy_close" || isSettled,
    yield_pct: yieldPct != null ? yieldPct : undefined,
    actual_r: actualR != null ? actualR : undefined,
    copySummary: copySummary || undefined,
    avgEntryPx: openPx != null ? openPx : undefined,
    closePx: closePx != null ? closePx : undefined,
    openTimeLabel: openTimeLabel || undefined,
    closeTimeLabel: closeTimeLabel || undefined,
  };
  const roundCloseId = firstText(
    settlement.close_content_id,
    legs.close_content_id,
    isRound || isSettled ? contentId : "",
    isRound || isSettled ? tweetId : "",
  );
  const openRef = firstText(
    settlement.open_content_id,
    legs.open_content_id,
    settlement.role === "open" ? contentId : "",
    event === "copy_open" ? contentId : "",
    event === "copy_open" ? tweetId : "",
  );
  let itemId = "";
  if (roundCloseId && isSettled) {
    itemId = `copy:round:${sourceId}:${roundCloseId}`;
  } else if (event === "copy_open" && openRef) {
    itemId = `copy:open:${sourceId}:${openRef}`;
  } else if (isSettled && roundCloseId) {
    itemId = `copy:settled:${sourceId}:${roundCloseId}`;
  } else {
    itemId = `copy:${sourceId}:${contentId || tweetId || at}`;
  }
  const item = priorityCard(itemId, sourceId, at, payload, meta);
  if (!item) return null;
  const fav =
    card.favorite === true ||
    card.favorite === 1 ||
    card.favorite === "true" ||
    (card.channel &&
      typeof card.channel === "object" &&
      (card.channel.favorite === true || card.channel.favorite === 1));
  const auto =
    card.autotrade === true ||
    card.autotrade === 1 ||
    card.autotrade === "true" ||
    (card.channel &&
      typeof card.channel === "object" &&
      (card.channel.autotrade === true || card.channel.autotrade === 1));
  if (fav) {
    item.favorite = true;
    if (item.card && typeof item.card === "object") item.card.favorite = true;
    item.meta = {
      ...item.meta,
      favorite: true,
      lead: { ...(item.meta?.lead && typeof item.meta.lead === "object" ? item.meta.lead : {}), favorite: true },
    };
  }
  if (auto) {
    item.meta = { ...item.meta, autotrade: true };
  }
  return item;
}

export function mapCollectUiMessage(row) {
  if (!row || typeof row !== "object") return null;
  const probe = {
    channelId: row.channelId ?? row.channel_id,
    channelName: row.channelName ?? row.channel_name,
    messageId: row.messageId ?? row.message_id,
  };
  const strategyCh = matchKolvipStrategyChannel(probe);
  const ch = strategyCh ? null : matchKolvipAutotradeChannel(probe);
  if (!strategyCh && !ch) return null;
  const target = strategyCh || ch;
  const messageId = firstText(row.messageId, row.message_id, row.id);
  const at = isoOf(row.createdAt, row.created_at, row.createdAtMs, row.created_at_ms, row.at);
  const text = firstText(row.content, row.text, row.body, row.lastMessagePreview);
  return priorityCard(
    `msg:${target.sourceId}:${messageId || at}`,
    target.sourceId,
    at,
    {
      title: firstText(row.authorUsername, row.author, row.sender, "消息"),
      text: clip(text, 240) || "(无文本)",
      channel: target.name,
      messageId,
    },
    { kind: "message", via: "message", event: "ingest", messageId, channelId: row.channelId ?? row.channel_id },
  );
}

export function readJsonlFile(filePath, mapFn) {
  const items = [];
  let raw;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return items;
    throw e;
  }
  for (const line of raw.split(/\n/)) {
    if (!line.trim()) continue;
    let obj;
    try { obj = JSON.parse(line); } catch { continue; }
    const mapped = mapFn(obj);
    if (!mapped) continue;
    if (Array.isArray(mapped)) items.push(...mapped.filter(Boolean));
    else items.push(mapped);
  }
  return items;
}

export function listDayFiles(dir, prefix, ext, days = 2, now = new Date()) {
  const names = [];
  for (let i = 0; i < days; i++) {
    const day = hongKongDayOffset(-i, now);
    names.push(path.join(dir, `${prefix}${day}${ext}`));
  }
  return names;
}

export function loadRangePendingItems(filePath = defaultRangePendingPath()) {
  try {
    const obj = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const items = obj && obj.items && typeof obj.items === "object" ? Object.values(obj.items) : [];
    return items.map(mapRangePendingItem).filter(Boolean);
  } catch (e) {
    if (/** @type {NodeJS.ErrnoException} */ (e).code === "ENOENT") return [];
    return [];
  }
}

/**
 * @param {{
 *   pipelineDir?: string,
 *   tradeDir?: string,
 *   publishDir?: string,
 *   pendingPath?: string,
 *   now?: Date,
 *   days?: number,
 * }} [opts]
 */
/** run_end 缺字段时，用同 job 的 run_start 补全（历史日志兼容）。 */
export function enrichCdpItemsFromRunStart(items) {
  const list = Array.isArray(items) ? items : [];
  /** @type {Map<string, { card?: Record<string, unknown>, meta?: Record<string, unknown> }>} */
  const starts = new Map();
  for (const it of list) {
    if (!it || it.source !== AUTOSCRIPT_CDP_SOURCE.id) continue;
    const ev = String(it.meta?.event || "");
    if (ev !== "run_start") continue;
    const job = String(it.meta?.jobId || "").trim();
    if (!job) continue;
    starts.set(job, { card: it.card, meta: it.meta });
  }
  if (!starts.size) return list;
  return list.map((it) => {
    if (!it || it.source !== AUTOSCRIPT_CDP_SOURCE.id) return it;
    if (String(it.meta?.event || "") !== "run_end") return it;
    const job = String(it.meta?.jobId || "").trim();
    const start = job ? starts.get(job) : null;
    if (!start) return it;
    const card = { ...(it.card || {}) };
    const meta = { ...(it.meta || {}) };
    let touched = false;
    for (const key of ["channel", "symbol", "direction", "cardId", "cardOpenedAt", "signalOrigin"]) {
      const cur = card[key] || meta[key];
      if (cur) continue;
      const v = start.card?.[key] || start.meta?.[key];
      if (!v) continue;
      card[key] = v;
      meta[key] = v;
      touched = true;
    }
    return touched ? { ...it, card, meta } : it;
  });
}

export function loadFeedItemsFromFiles(opts = {}) {
  const days = Math.max(1, Number(opts.days) || 2);
  const now = opts.now || new Date();
  const items = [];
  for (const f of listDayFiles(opts.pipelineDir || defaultPipelineAuditDir(), "", ".jsonl", days, now)) {
    items.push(...readJsonlFile(f, mapPipelineAuditRow));
  }
  for (const f of listDayFiles(opts.tradeDir || defaultTradeAuditDir(), "", ".jsonl", days, now)) {
    items.push(...readJsonlFile(f, mapTradeAuditRow));
  }
  for (const f of listDayFiles(opts.publishDir || defaultPublishLogDir(), "publish_", ".log", days, now)) {
    items.push(...readJsonlFile(f, mapPublishLogRow));
  }
  items.push(...loadRangePendingItems(opts.pendingPath || defaultRangePendingPath()));
  return enrichCdpItemsFromRunStart(
    dedupeTelegramPriorityItems(dedupeCopyPriorityItems(mergePriorityItems(items))),
  );
}

function copyItemTimestampKey(item) {
  const at = String(item?.createdAt || "").trim();
  if (at.length >= 19) return at.slice(0, 19);
  return at;
}

/** 队列去重键：优先 content_id / 回合 id，其次 source+symbol+时间 */
export function copyPriorityLogicalKey(item) {
  if (!item || !isCopyFeedSourceId(item.source)) return "";
  const card = item.card && typeof item.card === "object" ? item.card : {};
  const meta = item.meta && typeof item.meta === "object" ? item.meta : {};
  const st = meta.copySettlement && typeof meta.copySettlement === "object" ? meta.copySettlement : {};
  const legs = meta.copyRound && typeof meta.copyRound === "object" ? meta.copyRound : {};
  const symbol = firstText(card.symbol, st.symbol, legs.symbol);
  const closeId = firstText(st.close_content_id, legs.close_content_id);
  const openId = firstText(st.open_content_id, legs.open_content_id, meta.contentId);
  const event = String(meta.event || "");
  if (closeId && (event === "copy_settled" || st.status === "settled")) {
    return `${item.source}|round|${closeId}`;
  }
  if (openId && event === "copy_open") return `${item.source}|open|${openId}`;
  const cardRef = firstText(meta.contentId, card.cardId, item.id);
  const stamp = copyItemTimestampKey(item);
  return `${item.source}|sig|${symbol}|${stamp}|${cardRef}`;
}

export function copyPriorityItemRank(item) {
  const meta = item?.meta && typeof item.meta === "object" ? item.meta : {};
  const event = String(meta.event || "");
  let tier = 0;
  if (event === "copy_settled") tier = 300;
  else if (event === "copy_close") tier = 200;
  else if (event === "copy_open") tier = 100;
  const id = String(item?.id || "");
  if (id.startsWith("copy:round:")) tier += 30;
  else if (id.startsWith("copy:open:") || id.startsWith("copy:settled:")) tier += 20;
  const t = Date.parse(item?.createdAt || "") || 0;
  return tier * 1e15 + t;
}

export function collectSettledOpenContentRefs(items) {
  const refs = new Set();
  for (const it of items || []) {
    if (!it || !isCopyFeedSourceId(it.source)) continue;
    if (String(it.meta?.event || "") !== "copy_settled") continue;
    const st = it.meta?.copySettlement && typeof it.meta.copySettlement === "object"
      ? it.meta.copySettlement
      : {};
    const legs = it.meta?.copyRound && typeof it.meta.copyRound === "object" ? it.meta.copyRound : {};
    for (const id of [
      st.open_content_id,
      legs.open_content_id,
      legs.open_tweet_id,
      st.content_id,
    ]) {
      const s = firstText(id);
      if (s) refs.add(s);
    }
    const openCard = firstText(it.card?.openCardId, it.meta?.openCardId);
    if (openCard) refs.add(openCard);
  }
  return refs;
}

export function shouldDropSupersededCopyOpen(item, settledOpenRefs) {
  if (!item || String(item.meta?.event || "") !== "copy_open") return false;
  const cardId = firstText(item.card?.cardId, item.meta?.contentId);
  if (cardId && settledOpenRefs.has(cardId)) return true;
  const st = item.meta?.copySettlement && typeof item.meta.copySettlement === "object"
    ? item.meta.copySettlement
    : {};
  const openId = firstText(st.open_content_id, st.content_id, item.meta?.contentId);
  return !!(openId && settledOpenRefs.has(openId));
}

/** 去掉跟单重复：结算折叠开仓、content_id 漂移旧 id、同槽位幽灵条 */
export function dedupeCopyPriorityItems(items) {
  const list = Array.isArray(items) ? items : [];
  const copyItems = [];
  const other = [];
  for (const it of list) {
    if (it && isCopyFeedSourceId(it.source)) copyItems.push(it);
    else if (it) other.push(it);
  }
  if (!copyItems.length) return list;

  const settledOpenRefs = collectSettledOpenContentRefs(copyItems);
  const byLogical = new Map();
  for (const it of copyItems) {
    if (shouldDropSupersededCopyOpen(it, settledOpenRefs)) continue;
    const key = copyPriorityLogicalKey(it);
    if (!key) continue;
    const prev = byLogical.get(key);
    if (!prev || copyPriorityItemRank(it) >= copyPriorityItemRank(prev)) {
      byLogical.set(key, it);
    }
  }

  const bySlot = new Map();
  for (const it of byLogical.values()) {
    const card = it.card && typeof it.card === "object" ? it.card : {};
    const symbol = firstText(card.symbol);
    const stamp = copyItemTimestampKey(it);
    const slot = `${it.source}|${symbol}|${stamp}`;
    const prev = bySlot.get(slot);
    if (!prev || copyPriorityItemRank(it) >= copyPriorityItemRank(prev)) {
      bySlot.set(slot, it);
    }
  }
  return other.concat([...bySlot.values()]);
}

function telegramPriorityTab(sourceId) {
  return String(sourceId || "").startsWith("tg_");
}

function normalizeTelegramCardBodyForDedupe(card) {
  const raw = normalizeSignalBodyForDedupe(String(card?.text ?? card?.title ?? ""));
  return raw.slice(0, 120);
}

function telegramCardDedupeKey(item) {
  if (!item || !telegramPriorityTab(item.source)) return "";
  const meta = item.meta && typeof item.meta === "object" ? item.meta : {};
  const card = item.card && typeof item.card === "object" ? item.card : {};
  const isCard = meta.kind === "card" || meta.via === "card";
  const hash = String(meta.sourceTextHash ?? meta.source_text_hash ?? "").trim();
  if (hash) return `${item.source}:hash:${hash}`;
  const sym = String(card.symbol ?? "").trim().toUpperCase();
  const dir = String(card.direction ?? "").trim();
  const body = normalizeTelegramCardBodyForDedupe(card);
  if (isCard && sym && body) return `${item.source}:sig:${sym}:${body}`;
  const msg = String(meta.messageId ?? "").trim();
  if (msg) return `${item.source}:msg:${msg}`;
  if (sym && body) return `${item.source}:sig:${sym}:${body}`;
  const internal = String(meta.internalCardId ?? "").trim();
  if (internal) return `${item.source}:id:${internal}`;
  const cid = String(card.cardId ?? meta.cardId ?? "").trim();
  if (cid) return `${item.source}:cid:${cid}`;
  return "";
}

function telegramCardItemRank(item) {
  const meta = item?.meta && typeof item.meta === "object" ? item.meta : {};
  const st = String(meta.status ?? "").toLowerCase();
  const active = st === "active" ? 4 : st === "archived" ? 1 : 2;
  const internal = Number(meta.internalCardId);
  const ts = Date.parse(String(item?.createdAt ?? "")) || 0;
  return active * 1e16 + (Number.isFinite(internal) ? internal : 0) * 1e6 + ts;
}

/** 同频道重复卡（回补多 id / 同 message）只保留一条。 */
export function dedupeTelegramPriorityItems(items) {
  const list = Array.isArray(items) ? items : [];
  const winners = new Map();
  for (const it of list) {
    const key = telegramCardDedupeKey(it);
    if (!key) continue;
    const prev = winners.get(key);
    if (!prev || telegramCardItemRank(it) >= telegramCardItemRank(prev)) winners.set(key, it);
  }
  if (!winners.size) return list;
  const used = new Set();
  const out = [];
  for (const it of list) {
    const key = telegramCardDedupeKey(it);
    if (!key) {
      out.push(it);
      continue;
    }
    if (used.has(key)) continue;
    used.add(key);
    out.push(winners.get(key) || it);
  }
  return out;
}

export function isCopyFeedSourceId(sourceId) {
  const s = String(sourceId || "");
  return s === BINANCE_COPY_SOURCE.id || s.startsWith("copy_lead_");
}

/** Copy leads keep 30d-scale history; other sources stay on the small default cap. */
export function memoryLimitForSource(sourceId) {
  return isCopyFeedSourceId(sourceId) ? COPY_QUEUE_LIMIT : QUEUE_LIMIT;
}

export function clampQueueLimit(limit, sourceId) {
  const cap = sourceId ? memoryLimitForSource(sourceId) : QUEUE_MAX_LIMIT;
  const n = Number(limit);
  if (!Number.isFinite(n) || n <= 0) return cap;
  return Math.min(Math.floor(n), cap);
}

/** 币安带单汇总源包含各 copy_lead_* 条目 */
export function itemBelongsToFeedSource(item, sourceId) {
  if (!item || !sourceId) return false;
  const s = String(item.source || "");
  const want = String(sourceId);
  if (want === BINANCE_COPY_SOURCE.id) return isCopyFeedSourceId(s);
  return s === want;
}

export function mergePriorityItems(existing, incoming) {
  const map = new Map();
  const order = [];
  function upsert(item) {
    if (!item || typeof item.id !== "string" || !item.id) return;
    if (!map.has(item.id)) {
      order.push(item.id);
      map.set(item.id, item);
      return;
    }
    const prev = map.get(item.id);
    if (item.source === AUTOSCRIPT_ORDER_SOURCE.id && prev && prev.source === AUTOSCRIPT_ORDER_SOURCE.id) {
      map.set(item.id, preferNewerPriorityItem(prev, item));
    } else {
      map.set(item.id, item);
    }
  }
  (existing || []).forEach(upsert);
  (incoming || []).forEach(upsert);
  return order.map((id) => map.get(id));
}

export function itemsForSource(items, sourceId, limit) {
  const cap = clampQueueLimit(limit, sourceId);
  const rows = (items || [])
    .filter((it) => itemBelongsToFeedSource(it, sourceId))
    .slice()
    .sort((a, b) => String(a.createdAt || "") < String(b.createdAt || "") ? -1 : 1);
  if (rows.length <= cap) return rows;
  return rows.slice(rows.length - cap);
}

export function queuePayload(items, sourceId, limit) {
  return { items: itemsForSource(items, sourceId, limit) };
}

/** @param {{ copyLeads?: Array<Record<string, unknown>> }} [opts] */
export function sourcesPayload(opts = {}) {
  return { sources: feedSourceListWithCopyLeads({ copyLeads: opts.copyLeads }) };
}

/** 从本地 rank + operate 形参合成带单员目录（无网络时仍可回退 rank） */
export function defaultCopyLeadCatalogFromDisk() {
  const rank = loadBinanceCopySigRankSync("30") || loadBinanceCopySigRankSync("all");
  let leads = [];
  try {
    leads = loadCopyTradingSignalsLeads();
  } catch {
    leads = [];
  }
  return buildCopyLeadSourceEntries({ leads, rankRows: rank?.list || [] });
}
