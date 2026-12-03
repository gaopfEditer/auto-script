/**
 * 币安跟单带单员 favorite / autotrade 标志：
 * - 优先读 python-ai-operate config/binance_copy_trading_signals.yaml（可配置路径）
 * - 卡片/接口字段可覆盖（便于 re-ingest 前也生效）
 * 缺省：favorite=false、autotrade=false。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { config } from "./config.js";

const _dir = path.dirname(fileURLToPath(import.meta.url));

/** @returns {string} */
export function defaultBinanceCopyTradingSignalsYamlPath() {
  return path.resolve(_dir, "..", "..", "..", "python-ai-operate", "config", "binance_copy_trading_signals.yaml");
}

/** @param {unknown} v */
export function parseCopyLeadBoolFlag(v) {
  if (v === true || v === 1) return true;
  if (v === false || v === 0 || v == null) return false;
  const s = String(v).trim().toLowerCase();
  if (!s) return false;
  if (["1", "true", "yes", "on", "y"].includes(s)) return true;
  if (["0", "false", "no", "off", "n"].includes(s)) return false;
  return false;
}

/** @param {string} leadId */
export function copyLeadChannelId(leadId) {
  const id = String(leadId ?? "").trim();
  return id ? `copy_lead_${id}` : "binance_copy_trading";
}

/** @param {unknown} channelId */
export function leadIdFromCopyChannelId(channelId) {
  const cid = String(channelId ?? "").trim();
  if (!cid.startsWith("copy_lead_")) return "";
  return cid.slice("copy_lead_".length);
}

/** @param {unknown} channelId */
export function isCopyLeadChannelId(channelId) {
  return leadIdFromCopyChannelId(channelId) !== "";
}

/**
 * 从 operate YAML 文本解析 leads[]（仅处理常见键，无第三方 yaml 依赖）。
 * @param {string} text
 * @returns {Array<Record<string, unknown>>}
 */
export function parseCopyLeadEntriesFromYaml(text) {
  /** @type {Array<Record<string, unknown>>} */
  const out = [];
  if (!String(text ?? "").trim()) return out;
  let inLeads = false;
  /** @type {Record<string, unknown> | null} */
  let cur = null;

  const flush = () => {
    if (cur && String(cur.id ?? "").trim()) out.push(cur);
    cur = null;
  };

  for (const rawLine of String(text).split(/\n/)) {
    const line = rawLine.replace(/\t/g, "  ");
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/^leads\s*:/.test(trimmed)) {
      flush();
      inLeads = true;
      continue;
    }
    if (!inLeads) continue;
    if (/^\S/.test(line) && !/^-\s/.test(trimmed)) {
      flush();
      inLeads = false;
      continue;
    }
    if (/^-\s+/.test(trimmed)) {
      flush();
      cur = {};
      const rest = trimmed.replace(/^-\s+/, "");
      const kv = rest.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/);
      if (kv) cur[kv[1]] = unquoteYamlScalar(kv[2]);
      continue;
    }
    const kv = trimmed.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/);
    if (!kv || !cur) continue;
    cur[kv[1]] = unquoteYamlScalar(kv[2]);
  }
  flush();
  return out;
}

/** @param {string} raw */
function unquoteYamlScalar(raw) {
  let s = String(raw ?? "").trim();
  if (!s) return "";
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1);
  }
  return s;
}

/** @type {{ map: Map<string, { favorite: boolean, autotrade: boolean, name?: string }>, mtimeMs: number, path: string }} */
let _cache = { map: new Map(), mtimeMs: 0, path: "" };

/**
 * @param {{ filePath?: string, force?: boolean }} [opts]
 * @returns {Map<string, { favorite: boolean, autotrade: boolean, name?: string }>}
 */
export function loadCopyLeadFlagMap(opts = {}) {
  const p = path.resolve(String(opts.filePath ?? config.binanceCopyTradingSignalsYaml ?? "").trim()
    || defaultBinanceCopyTradingSignalsYamlPath());
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(p).mtimeMs;
  } catch {
    if (!opts.force && _cache.path === p) return _cache.map;
    _cache = { map: new Map(), mtimeMs: 0, path: p };
    return _cache.map;
  }
  if (!opts.force && _cache.path === p && _cache.mtimeMs === mtimeMs) return _cache.map;

  /** @type {Map<string, { favorite: boolean, autotrade: boolean, name?: string }>} */
  const map = new Map();
  try {
    const text = fs.readFileSync(p, "utf8");
    for (const row of parseCopyLeadEntriesFromYaml(text)) {
      const id = String(row.id ?? "").trim();
      if (!id) continue;
      map.set(id, {
        favorite: parseCopyLeadBoolFlag(row.favorite),
        autotrade: parseCopyLeadBoolFlag(row.autotrade),
        name: String(row.name ?? "").trim() || undefined,
      });
    }
  } catch {
    /* unreadable yaml */
  }
  _cache = { map, mtimeMs, path: p };
  return map;
}

/**
 * @param {unknown} leadId
 * @param {Record<string, unknown>} [hints] 卡片或 API 行上的字段
 */
export function resolveCopyLeadFlags(leadId, hints = {}) {
  const id = String(leadId ?? "").trim();
  const fromFile = id ? loadCopyLeadFlagMap().get(id) : undefined;
  const favorite = parseCopyLeadBoolFlag(
    hints.favorite ?? hints.is_favorite ?? fromFile?.favorite,
  );
  const autotrade = parseCopyLeadBoolFlag(
    hints.autotrade ?? hints.auto_trade ?? fromFile?.autotrade,
  );
  const name = firstText(hints.name, hints.author, fromFile?.name);
  return { leadId: id, favorite, autotrade, name: name || undefined };
}

/** @param {unknown} channelId */
export function isCopyLeadAutoTradeChannel(channelId, hints = {}) {
  const leadId = leadIdFromCopyChannelId(channelId);
  if (!leadId) return false;
  const flags = resolveCopyLeadFlags(leadId, hints);
  return flags.autotrade === true;
}

/** @param {unknown} card operate 卡片行 */
export function copyLeadHintsFromOperateCard(card) {
  if (!card || typeof card !== "object") return {};
  const c = /** @type {Record<string, unknown>} */ (card);
  /** @type {Record<string, unknown>} */
  const hints = {
    name: c.author ?? c.channel?.channelName,
    favorite: c.favorite,
    autotrade: c.autotrade,
  };
  const lead =
    c.lead && typeof c.lead === "object"
      ? /** @type {Record<string, unknown>} */ (c.lead)
      : c.lead_config && typeof c.lead_config === "object"
        ? /** @type {Record<string, unknown>} */ (c.lead_config)
        : null;
  if (lead) {
    if (lead.favorite != null) hints.favorite = lead.favorite;
    if (lead.autotrade != null) hints.autotrade = lead.autotrade;
    if (lead.name != null) hints.name = lead.name;
  }
  const meta = c.meta && typeof c.meta === "object" ? /** @type {Record<string, unknown>} */ (c.meta) : null;
  if (meta) {
    if (meta.favorite != null) hints.favorite = meta.favorite;
    if (meta.autotrade != null) hints.autotrade = meta.autotrade;
  }
  return hints;
}

/** @param {...unknown} parts */
function firstText(...parts) {
  for (const p of parts) {
    const s = String(p ?? "").trim();
    if (s) return s;
  }
  return "";
}