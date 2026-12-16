/**
 * Binance copy lead position-history (avgCost) for copy_close bubble PnL %.
 * POST .../lead-portfolio/position-history
 */

export const LEAD_POSITION_HISTORY_URL =
  "https://www.binance.com/bapi/futures/v1/friendly/future/copy-trade/lead-portfolio/position-history";

/** @param {unknown} raw */
function positiveFinite(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** @param {unknown} ms */
function normalizeMs(ms) {
  if (ms == null || ms === "") return null;
  try {
    let n = Number(ms);
    if (!Number.isFinite(n)) return null;
    if (n < 1e12) n *= 1000;
    return n;
  } catch {
    return null;
  }
}

/** @param {Record<string, unknown>} row */
export function positionRowOpenedMs(row) {
  return normalizeMs(row.opened ?? row.openTime ?? row.openedAt ?? row.open_time);
}

/** @param {Record<string, unknown>} row */
export function positionRowClosedMs(row) {
  const c = normalizeMs(row.closed ?? row.closeTime ?? row.closedAt ?? row.close_time);
  return c;
}

/**
 * @param {Record<string, unknown>} row
 * @param {string} symbol
 * @param {string} sideToken LONG|SHORT
 */
export function positionRowMatchesSide(row, sideToken) {
  const ps = String(row.positionSide ?? row.side ?? row.holdSide ?? "").trim().toUpperCase();
  const want = String(sideToken || "").trim().toUpperCase();
  if (!want || !ps) return true;
  if (want === "SHORT") return ps === "SHORT" || ps === "SELL";
  if (want === "LONG") return ps === "LONG" || ps === "BUY";
  return ps === want;
}

/**
 * Pick avgCost for a close at closeTimeMs within opened..closed window.
 * @param {Record<string, unknown>[]} positions
 * @param {{ symbol: string, side: string, closeTimeMs: number|null }} ctx
 */
/** @param {unknown} direction */
function copyLegPnlPct(direction, openPx, closePx) {
  const o = Number(openPx);
  const c = Number(closePx);
  if (!Number.isFinite(o) || !Number.isFinite(c) || o <= 0) return null;
  const short = /空|short/i.test(String(direction || ""));
  const pct = short ? ((o - c) / o) * 100 : ((c - o) / o) * 100;
  return Number.isFinite(pct) ? pct : null;
}

export function matchPositionAvgForCloseTime(positions, ctx) {
  const sym = String(ctx.symbol || "").trim().toUpperCase();
  const side = String(ctx.side || "").trim().toUpperCase();
  const tClose = ctx.closeTimeMs;
  if (!sym || tClose == null || !Number.isFinite(tClose)) return null;
  /** @type {{ opened: number, avg: number, span: number } | null} */
  let best = null;
  for (const row of positions || []) {
    if (!row || typeof row !== "object") continue;
    const rsym = String(row.symbol ?? row.contractSymbol ?? "").trim().toUpperCase();
    if (rsym && rsym !== sym) continue;
    if (!positionRowMatchesSide(row, side)) continue;
    const opened = positionRowOpenedMs(row);
    if (opened == null || opened > tClose) continue;
    const closed = positionRowClosedMs(row);
    if (closed != null && closed < tClose) continue;
    const avg = positiveFinite(
      row.avgCost ?? row.avg_cost ?? row.entryPrice ?? row.avgEntryPrice ?? row.avgPrice,
    );
    if (avg == null) continue;
    const span = closed != null && closed >= opened ? closed - opened : Number.MAX_SAFE_INTEGER;
    if (!best || opened > best.opened || (opened === best.opened && span < best.span)) {
      best = { opened, avg, span };
    }
  }
  return best ? best.avg : null;
}

/**
 * @param {string} portfolioId
 * @param {number} pageNumber
 * @param {(url: string, init: RequestInit) => Promise<Response>} [fetchImpl]
 */
export async function fetchLeadPositionHistoryPage(portfolioId, pageNumber = 1, fetchImpl = fetch) {
  const pid = String(portfolioId || "").trim();
  if (!pid) return { list: [], total: 0 };
  const res = await fetchImpl(LEAD_POSITION_HISTORY_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      clienttype: "web",
      "User-Agent": "Mozilla/5.0",
      Origin: "https://www.binance.com",
      Referer: `https://www.binance.com/zh-CN/copy-trading/lead-details/${pid}`,
    },
    body: JSON.stringify({
      portfolioId: pid,
      pageNumber: Math.max(1, pageNumber),
      pageSize: 50,
    }),
  });
  if (!res.ok) {
    throw new Error(`position-history HTTP ${res.status}`);
  }
  const data = await res.json();
  if (!data || data.code !== "000000" && data.success !== true) {
    const msg = data?.message || data?.msg || "position-history_failed";
    throw new Error(String(msg));
  }
  const blob = data.data && typeof data.data === "object" ? data.data : {};
  const list = Array.isArray(blob.list) ? blob.list.filter((x) => x && typeof x === "object") : [];
  const total = Number(blob.total) || 0;
  return { list, total };
}

/**
 * @param {string} portfolioId
 * @param {{ maxPages?: number, fetchImpl?: typeof fetch }} [opts]
 */
export async function fetchLeadPositionHistory(portfolioId, opts = {}) {
  const maxPages = Math.min(80, Math.max(1, Number(opts.maxPages) || 40));
  const fetchImpl = opts.fetchImpl || fetch;
  const merged = [];
  let total = 0;
  for (let page = 1; page <= maxPages; page++) {
    const chunk = await fetchLeadPositionHistoryPage(portfolioId, page, fetchImpl);
    total = chunk.total || total;
    if (chunk.list.length) merged.push(...chunk.list);
    if (!chunk.list.length || chunk.list.length < 50) break;
    if (total > 0 && merged.length >= total) break;
  }
  return merged;
}

/** @param {string} source e.g. copy_lead_4532994172262753536 */
export function leadPortfolioIdFromFeedSource(source) {
  const m = String(source || "").match(/^copy_lead_(\d+)$/);
  return m ? m[1] : "";
}

/** @param {unknown} item */
function copyCloseNeedsPositionAvg(item) {
  if (!item || typeof item !== "object") return false;
  const meta = item.meta && typeof item.meta === "object" ? item.meta : {};
  if (meta.via !== "copy_trading") return false;
  if (meta.event !== "copy_close") return false;
  if (meta.avgCost != null || meta.positionAvgEntryPx != null) return false;
  const card = item.card && typeof item.card === "object" ? item.card : {};
  if (card.avg_cost != null || card.position_avg_entry_px != null) return false;
  if (card.avg_entry_px != null) return false;
  return true;
}

function sideTokenFromItem(item) {
  const card = item.card && typeof item.card === "object" ? item.card : {};
  const d = String(card.direction || "").toLowerCase();
  if (/空|short/.test(d)) return "SHORT";
  if (/多|long/.test(d)) return "LONG";
  return "";
}

function symbolFromItem(item) {
  const card = item.card && typeof item.card === "object" ? item.card : {};
  let sym = String(card.symbol || "").trim().toUpperCase();
  if (sym && !sym.endsWith("USDT")) sym = `${sym.replace(/USD$/i, "")}USDT`;
  return sym;
}

function closeTimeMsFromItem(item) {
  const t = Date.parse(String(item.createdAt || ""));
  return Number.isFinite(t) ? t : null;
}

function exitPxFromItem(item) {
  const meta = item.meta && typeof item.meta === "object" ? item.meta : {};
  const card = item.card && typeof item.card === "object" ? item.card : {};
  return (
    positiveFinite(meta.closePx) ??
    positiveFinite(card.close_px) ??
    positiveFinite(card.entry) ??
    null
  );
}

/**
 * 对已存储的 priority_card 就地补充 meta.avgCost（不丢队列其他字段）。
 * @param {unknown[]} items
 * @param {{ historyByLead?: Map<string, Record<string, unknown>[]>, loadHistory?: (portfolioId: string) => Promise<Record<string, unknown>[]>, fetchImpl?: typeof fetch }} [opts]
 */
export async function enrichCopyClosePriorityItemsWithPositionHistory(items, opts = {}) {
  const list = Array.isArray(items) ? items : [];
  const needs = list.filter(copyCloseNeedsPositionAvg);
  if (!needs.length) return list;
  const byLead = new Map();
  for (const it of needs) {
    const pid = leadPortfolioIdFromFeedSource(it.source);
    if (!pid) continue;
    if (!byLead.has(pid)) byLead.set(pid, []);
    byLead.get(pid).push(it);
  }
  if (!byLead.size) return list;

  const historyByLead = opts.historyByLead || new Map();
  const loadHistory =
    opts.loadHistory ||
    (async (pid) => {
      if (historyByLead.has(pid)) return historyByLead.get(pid) || [];
      const rows = await fetchLeadPositionHistory(pid, { fetchImpl: opts.fetchImpl });
      historyByLead.set(pid, rows);
      return rows;
    });

  const out = list.map((it) => (it && typeof it === "object" ? { ...it } : it));
  for (const [pid, group] of byLead) {
    let positions;
    try {
      positions = await loadHistory(pid);
    } catch {
      continue;
    }
    if (!positions?.length) continue;
    const idSet = new Set(group.map((g) => g.id));
    for (let i = 0; i < out.length; i++) {
      const it = out[i];
      if (!it || !idSet.has(it.id)) continue;
      const sym = symbolFromItem(it);
      const side = sideTokenFromItem(it);
      const closeMs = closeTimeMsFromItem(it);
      const avg = matchPositionAvgForCloseTime(positions, {
        symbol: sym,
        side,
        closeTimeMs: closeMs,
      });
      if (avg == null) continue;
      const exitPx = exitPxFromItem(it);
      const card = { ...(it.card || {}) };
      const meta = { ...(it.meta || {}) };
      meta.avgCost = avg;
      meta.positionAvgEntryPx = avg;
      card.avg_cost = avg;
      card.position_avg_entry_px = avg;
      const direction = String(card.direction || "");
      const yieldPct = exitPx != null ? copyLegPnlPct(direction, avg, exitPx) : null;
      if (yieldPct != null) {
        meta.yield_pct = yieldPct;
        card.yield_pct = yieldPct;
      }
      out[i] = { ...it, card, meta };
    }
  }
  return out;
}