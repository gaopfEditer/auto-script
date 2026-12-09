/**
 * task-os 跟单气泡：按 auto-script 博主明细「倍数」口径，给跟单信号补一行倍数。
 *
 * 口径（与 collector-ui 博主明细一致，见 binance-copy-open-notional.js）：
 *   平均开仓价值 = 该带单员「上月日历月」(Asia/Shanghai) 各开仓腿名义 USDT 的均值
 *                 （buildBloggerPayload → open_notional_meta.default_open_notional_u）
 *   倍数 = 本笔开仓腿名义 USDT ÷ 平均开仓价值，保留 2 位小数
 */
import { loadOperateCopyCardsFromLocalDb } from "./binance-copy-operate-local.js";
import { leadIdFromCard } from "./binance-copy-sig-range.js";
import { buildBloggerPayload } from "./binance-copy-sig-sync.js";
import {
  formatOpenNotionalMultiple,
  openNotionalUsdtFromCard,
} from "./binance-copy-open-notional.js";

export const MULTIPLE_LINE_PREFIX = "倍数：";
const DEFAULT_TTL_MS = 10 * 60 * 1000;

/** @type {{ at: number, byLead: Map<string, { mean: number|null, sample: number, name: string }> }} */
let cache = { at: 0, byLead: new Map() };

function positive(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * @param {unknown[]} cards
 * @returns {Map<string, { mean: number|null, sample: number, name: string }>}
 */
export function computeCopyOpenNotionalMeansByLead(cards) {
  /** @type {Map<string, { name: string, cards: unknown[] }>} */
  const groups = new Map();
  for (const c of Array.isArray(cards) ? cards : []) {
    if (!c || typeof c !== "object") continue;
    const lid = String(leadIdFromCard(c) || "").trim();
    if (!lid) continue;
    if (!groups.has(lid)) {
      groups.set(lid, { name: String(/** @type {any} */ (c).author || "").trim(), cards: [] });
    }
    groups.get(lid).cards.push(c);
  }
  /** @type {Map<string, { mean: number|null, sample: number, name: string }>} */
  const out = new Map();
  for (const [lid, g] of groups) {
    let meta = null;
    try {
      const payload = buildBloggerPayload(g.name, g.cards, null, {}, {}, { sigRange: "all", leadId: lid });
      meta = payload?.open_notional_meta || null;
    } catch {
      meta = null;
    }
    out.set(lid, {
      mean: positive(meta?.default_open_notional_u),
      sample: Number(meta?.default_open_notional_sample) || 0,
      name: g.name,
    });
  }
  return out;
}

/**
 * @param {{ ttlMs?: number, nowMs?: number, loadCards?: () => unknown[] }} [opts]
 */
export function refreshCopyOpenNotionalMeans(opts = {}) {
  const now = opts.nowMs ?? Date.now();
  const ttl = Number(opts.ttlMs) > 0 ? Number(opts.ttlMs) : DEFAULT_TTL_MS;
  if (cache.at && now - cache.at < ttl) return cache.byLead;
  try {
    const cards = (opts.loadCards || loadOperateCopyCardsFromLocalDb)();
    cache = { at: now, byLead: computeCopyOpenNotionalMeansByLead(cards) };
  } catch {
    // 读库失败：沿用旧缓存，下次再试
    cache = { at: now, byLead: cache.byLead };
  }
  return cache.byLead;
}

/** 测试用 */
export function _resetCopyOpenNotionalMeanCache() {
  cache = { at: 0, byLead: new Map() };
}

/**
 * @param {unknown} card operate 带单卡片
 * @param {string} leadId
 * @param {{ means?: Map<string, { mean: number|null }> }} [opts]
 * @returns {{ line: string, multiple: string, notional: number, mean: number } | null}
 */
export function copyOpenNotionalMultipleForCard(card, leadId, opts = {}) {
  const means = opts.means || refreshCopyOpenNotionalMeans();
  const info = means.get(String(leadId || "").trim());
  const mean = positive(info?.mean);
  if (mean == null) return null;
  const nu = positive(openNotionalUsdtFromCard(card));
  if (nu == null) return null;
  const multiple = formatOpenNotionalMultiple({ open_notional_u: nu }, mean);
  if (!multiple || multiple === "–") return null;
  return {
    line: `${MULTIPLE_LINE_PREFIX}${multiple}（本笔开仓价值 ${round1(nu)} / 平均开仓价值 ${round1(mean)} USDT，上月日历月）`,
    multiple,
    notional: nu,
    mean,
  };
}

function round1(n) {
  return String(Math.round(n * 10) / 10);
}

/**
 * 在气泡正文末尾追加倍数行（已有则不重复）。
 * @param {string} text
 * @param {string} line
 */
export function appendMultipleLine(text, line) {
  const base = String(text ?? "");
  if (!line) return base;
  if (base.split("\n").some((l) => l.trim().startsWith(MULTIPLE_LINE_PREFIX))) return base;
  return base ? `${base}\n${line}` : line;
}
