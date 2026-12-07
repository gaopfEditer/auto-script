/**
 * python-ai-operate `config/binance_copy_trading_signals.yaml` 只读镜像（无 PyYAML 依赖）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const _dir = path.dirname(fileURLToPath(import.meta.url));
const _collectorRoot = path.resolve(_dir, "..");

/** @returns {string} */
export function defaultCopyTradingSignalsYamlPath() {
  const fromEnv = String(process.env.BINANCE_COPY_TRADING_SIGNALS_YAML ?? "").trim();
  if (fromEnv) return path.resolve(fromEnv);
  return path.resolve(_collectorRoot, "..", "..", "python-ai-operate", "config", "binance_copy_trading_signals.yaml");
}

/** @param {unknown} v */
export function truthyYamlFlag(v) {
  if (v === true || v === 1) return true;
  const s = String(v ?? "").trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes";
}

/**
 * @param {string} text
 * @returns {Array<Record<string, unknown>>}
 */
export function parseCopyLeadsYaml(text) {
  const lines = String(text || "").split(/\r?\n/);
  /** @type {Array<Record<string, unknown>>} */
  const leads = [];
  /** @type {Record<string, unknown> | null} */
  let current = null;
  let inLeads = false;
  const fieldRe = /^\s+(id|name|enabled|url|favorite|autotrade|tip1):\s*(.*)$/;
  for (const line of lines) {
    const raw = line.replace(/\s+$/, "");
    if (/^leads:\s*$/.test(raw)) {
      inLeads = true;
      continue;
    }
    if (inLeads && raw && !/^\s/.test(raw) && !raw.startsWith("-")) break;
    if (!inLeads) continue;
    const idInline = raw.match(/^\s*-\s+id:\s*['"]?([^'"]+)/);
    if (idInline) {
      if (current) leads.push(current);
      current = { id: idInline[1].trim(), name: "", enabled: true, favorite: false, autotrade: false };
      continue;
    }
    if (!current) continue;
    const m = raw.match(fieldRe);
    if (!m) continue;
    const key = m[1];
    const val = m[2].trim().replace(/^['"]|['"]$/g, "");
    if (key === "enabled" || key === "favorite" || key === "autotrade") {
      current[key] = truthyYamlFlag(val);
    } else {
      current[key] = val;
    }
  }
  if (current) leads.push(current);
  return leads;
}

let cached = { path: "", mtimeMs: 0, leads: /** @type {Array<Record<string, unknown>>} */ ([]) };

/**
 * @param {{ includeDisabled?: boolean, yamlPath?: string }} [opts]
 */
export function loadCopyTradingSignalsLeads(opts = {}) {
  const yamlPath = opts.yamlPath || defaultCopyTradingSignalsYamlPath();
  let st;
  try {
    st = fs.statSync(yamlPath);
  } catch {
    return [];
  }
  if (cached.path === yamlPath && cached.mtimeMs === st.mtimeMs && cached.leads.length) {
    return filterLeads(cached.leads, opts.includeDisabled === true);
  }
  const text = fs.readFileSync(yamlPath, "utf8");
  const leads = parseCopyLeadsYaml(text);
  cached = { path: yamlPath, mtimeMs: st.mtimeMs, leads };
  return filterLeads(leads, opts.includeDisabled === true);
}

/** @param {Array<Record<string, unknown>>} leads @param {boolean} includeDisabled */
function filterLeads(leads, includeDisabled) {
  if (includeDisabled) return leads.slice();
  return leads.filter((l) => l?.enabled !== false);
}

/** @param {string} leadId */
export function copyLeadAutotradeChannelId(leadId) {
  const id = String(leadId || "").trim();
  return id ? `copy_lead_${id}` : "";
}

/**
 * @param {{ includeDisabled?: boolean }} [opts]
 * @returns {Map<string, Record<string, unknown>>}
 */
export function loadCopyTradingLeadsById(opts = {}) {
  const map = new Map();
  for (const row of loadCopyTradingSignalsLeads(opts)) {
    const id = String(row.id ?? "").trim();
    if (id) map.set(id, row);
  }
  return map;
}

/** @param {string} leadId @param {Map<string, Record<string, unknown>>} [byId] */
export function isCopyLeadAutotradeEnabled(leadId, byId) {
  const id = String(leadId || "").trim();
  if (!id) return false;
  const row = byId?.get(id) || loadCopyTradingLeadsById().get(id);
  return truthyYamlFlag(row?.autotrade);
}

/** @param {string} leadId @param {Map<string, Record<string, unknown>>} [byId] */
export function isCopyLeadFavoriteEnabled(leadId, byId) {
  const id = String(leadId || "").trim();
  if (!id) return false;
  const row = byId?.get(id) || loadCopyTradingLeadsById().get(id);
  return truthyYamlFlag(row?.favorite);
}