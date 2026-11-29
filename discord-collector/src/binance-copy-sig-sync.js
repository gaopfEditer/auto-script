/**
 * 从 python-ai-operate 拉取币安带单卡片与回合汇总，写入 data/binance-copy-sig。
 */
import { createLogger } from "./logger.js";
import { config } from "./config.js";
import {
  BINANCE_COPY_SIG_RANGES,
  saveBinanceCopySigBlogger,
  saveBinanceCopySigMeta,
  saveBinanceCopySigRank,
} from "./binance-copy-sig-store.js";

const log = createLogger("binance-copy-sig-sync");

const RANGE_TO_API = Object.freeze({
  7: "last_7d",
  30: "last_30d",
  all: "last_30d",
});

/**
 * @param {string} base
 * @param {string} path
 * @param {number} timeoutMs
 */
async function fetchJson(base, path, timeoutMs = 15000) {
  const url = `${String(base).replace(/\/$/, "")}${path}`;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      headers: { Accept: "application/json", "User-Agent": "auto-script-binance-copy-sig/1" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

/**
 * @param {string} range
 */
function leadIdFromCard(card) {
  const h = String(card?.user_handle || "").trim();
  if (h.startsWith("copy-")) return h.slice(5);
  const lid = String(card?.list_id || "");
  if (lid.startsWith("binance:copy:")) return lid.split(":").pop() || "";
  return "";
}

/**
 * @param {Record<string, unknown>} card
 */
function cardToHistoryRow(card) {
  const sig = card?.signal && typeof card.signal === "object" ? card.signal : {};
  const st = sig.copy_settlement && typeof sig.copy_settlement === "object" ? sig.copy_settlement : {};
  const path = sig.copy_path && typeof sig.copy_path === "object" ? sig.copy_path : {};
  const rt = sig.round_trip && typeof sig.round_trip === "object" ? sig.round_trip : {};
  const sym = String(st.symbol || rt.symbol || sig.symbol_pair || (sig.coins || [])[0] || "").trim();
  const coin = sym.replace(/USDT.*$/i, "").replace(/USD$/i, "").trim() || sym;
  const pnlRaw = st.pnl_pct ?? rt.actual_pnl_pct;
  const pnl = pnlRaw != null ? Number(pnlRaw) : null;
  const rRaw = st.actual_r ?? path.actual_r ?? rt.actual_r;
  const r = rRaw != null ? Number(rRaw) : null;
  const openTime =
    st.open_time ?? rt.open_time ?? st.open_time_label ?? rt.open_time_label ?? card.created_at ?? "";
  return {
    id: String(card.tweet_id || card.id || card.content_id || ""),
    coin,
    symbol: sym,
    side: String(st.side || rt.side || sig.direction || ""),
    status: st.status === "settled" ? "done" : st.status === "open" ? "open" : "signal",
    r: Number.isFinite(r) ? r : null,
    pnl_pct: Number.isFinite(pnl) ? pnl : null,
    open_time: String(openTime || ""),
    at: String(card.created_at || card.display_time || openTime || ""),
    text: String(card.text || sig.summary || "").slice(0, 200),
  };
}

/**
 * @param {unknown[]} cards
 * @param {Record<string, { name?: string }>} leadNames
 * @param {Record<string, unknown>} byLeadSummary
 */
function buildRankPayload(cards, leadNames) {
  /** @type {Map<string, { name: string, trips: number, wins: number, sumR: number, sumU: number }>} */
  const agg = new Map();
  for (const card of cards || []) {
    if (!card || typeof card !== "object") continue;
    const lid = leadIdFromCard(card);
    if (!lid) continue;
    const sig = card.signal && typeof card.signal === "object" ? card.signal : {};
    const st = sig.copy_settlement && typeof sig.copy_settlement === "object" ? sig.copy_settlement : {};
    if (st.status !== "settled") continue;
    const path = sig.copy_path && typeof sig.copy_path === "object" ? sig.copy_path : {};
    let bucket = agg.get(lid);
    if (!bucket) {
      bucket = {
        name: String(card.author || leadNames[lid] || lid),
        trips: 0,
        wins: 0,
        sumR: 0,
        sumU: 0,
      };
      agg.set(lid, bucket);
    }
    bucket.trips += 1;
    const pnl = Number(st.pnl_pct);
    const r = Number(st.actual_r ?? path.actual_r);
    if (Number.isFinite(pnl) && pnl > 0.01) bucket.wins += 1;
    else if (Number.isFinite(r) && r > 0.01) bucket.wins += 1;
    if (Number.isFinite(r)) bucket.sumR += r;
    const nu = Number(st.net_u_5 ?? path.net_u_5margin);
    if (Number.isFinite(nu)) bucket.sumU += nu;
  }
  const minCount = 3;
  const list = [...agg.entries()].map(([, v]) => {
    const count = v.trips;
    const winRate = count ? Math.round((v.wins / count) * 1000) / 10 : 0;
    return {
      name: v.name,
      sigSource: "binance_copy",
      sourceTag: "实时带单",
      count,
      win_rate: winRate,
      r: Math.round(v.sumR * 100) / 100,
      pl: v.sumU ? `${Math.round(v.sumU * 10) / 10}U` : "–",
      ranked: count >= minCount,
    };
  });
  list.sort((a, b) => (b.r || 0) - (a.r || 0));
  const open = (cards || []).filter((c) => {
    const st = c?.signal?.copy_settlement;
    return st && st.status === "open";
  }).length;
  return { list, open, min_count: minCount, source: "python-ai-operate/binance_copy_trading" };
}

/**
 * @param {string} name
 * @param {unknown[]} cards
 */
/**
 * @param {string} name
 * @param {unknown[]} cards
 * @param {Record<string, unknown>|null} [leadRow]
 */
function buildBloggerPayload(name, cards, leadRow = null) {
  const rows = (cards || []).filter((c) => String(c?.author || "").trim() === name);
  const history = rows.map(cardToHistoryRow).filter((r) => r.id);
  const settled = history.filter((h) => h.status === "done" || h.pnl_pct != null);
  const open = history.filter((h) => h.status === "open");
  const wins = settled.filter((h) => (h.pnl_pct ?? h.r ?? 0) > 0.01).length;
  const losses = settled.filter((h) => (h.pnl_pct ?? h.r ?? 0) < -0.01).length;
  const count = settled.length;
  const sumR = settled.reduce((s, h) => s + (Number(h.r) || 0), 0);
  const lr = leadRow && typeof leadRow === "object" ? leadRow : null;
  const statR = lr?.sum_actual_r != null ? Number(lr.sum_actual_r) : sumR;
  const statCount = lr?.trip_count != null ? Number(lr.trip_count) : count;
  const statWr =
    lr?.win_rate_pct != null
      ? Number(lr.win_rate_pct)
      : count
        ? Math.round((wins / count) * 1000) / 10
        : 0;
  const plU = lr?.sum_net_u != null ? Number(lr.sum_net_u) : null;
  return {
    stat: {
      name,
      count: statCount,
      win_rate: statWr,
      r: Math.round(statR * 100) / 100,
      pl: plU != null && Number.isFinite(plU) ? `${Math.round(plU * 10) / 10}U` : undefined,
      wins,
      losses,
      sourceTag: "实时带单",
    },
    history: settled,
    open,
  };
}

/**
 * @param {{ ranges?: string[] }} [opts]
 */
export async function syncBinanceCopySigLocal(opts = {}) {
  const ranges = opts.ranges?.length ? opts.ranges : [...BINANCE_COPY_SIG_RANGES];
  const base = String(
    config.operateConsoleBaseUrl || config.oiWebBaseUrl || "http://127.0.0.1:8787",
  ).replace(/\/$/, "");
  /** @type {Record<string, string>} */
  const leadNames = {};
  try {
    const cfg = await fetchJson(base, "/api/signals/binance-copy/config", 12000);
    for (const lead of cfg?.config?.leads || []) {
      if (lead?.id) leadNames[String(lead.id)] = String(lead.name || lead.id);
    }
  } catch (e) {
    log.warn(`币安带单配置读取失败: ${/** @type {Error} */ (e).message}`);
  }
  let bloggersDone = 0;
  /** @type {Record<string, string>} */
  const rankSyncedAt = {};
  const allNames = new Set();

  for (const range of ranges) {
    const apiRange = RANGE_TO_API[range] || "last_30d";
    let cards = [];
    let byLead = {};
    try {
      const data = await fetchJson(
        base,
        `/api/signals/cards?limit=500&merge=1&source_mode=binance_copy_trading&range=${encodeURIComponent(apiRange)}`,
        20000,
      );
      cards = Array.isArray(data?.items) ? data.items : [];
    } catch (e) {
      throw new Error(`Operate 带单卡片不可用 (${base}): ${/** @type {Error} */ (e).message}`);
    }
    try {
      const cfg = await fetchJson(base, "/api/signals/binance-copy/config", 12000);
      byLead = cfg?.round_trip_summary?.by_lead || {};
    } catch {
      /* optional */
    }
    for (const c of cards) {
      const lid = leadIdFromCard(c);
      if (lid && c?.author) leadNames[lid] = String(c.author);
    }
    const payload = buildRankPayload(cards, leadNames);
    await saveBinanceCopySigRank(range, payload);
    rankSyncedAt[range] = new Date().toISOString();
    for (const row of payload.list) {
      if (row?.name) allNames.add(row.name);
    }
    log.info(`币安带单 rank/${range} · ${payload.list.length} 位带单员 · ${cards.length} 张卡`);
    for (const name of payload.list.map((x) => x.name)) {
      const lidForName = Object.keys(leadNames).find((k) => leadNames[k] === name);
      const leadSummary = lidForName && byLead ? byLead[lidForName] : null;
      const blogger = buildBloggerPayload(
        name,
        cards,
        /** @type {Record<string, unknown>|null} */ (leadSummary ?? null),
      );
      await saveBinanceCopySigBlogger(name, range, blogger);
      bloggersDone += 1;
    }
  }

  const meta = await saveBinanceCopySigMeta({
    source: "python-ai-operate",
    operateBase: base,
    lastSyncAt: new Date().toISOString(),
    ranges: rankSyncedAt,
    bloggerCount: allNames.size,
    bloggersDone,
    note: "币安带单 bapi · 开平配对回合（Console enrich）",
  });

  return { ok: true, ...meta, bloggerCount: allNames.size, bloggersDone };
}