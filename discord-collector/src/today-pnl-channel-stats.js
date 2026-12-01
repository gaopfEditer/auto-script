/**
 * 今日盈亏：按频道聚合统计（一次性市价结算后的展示快照，只读）。
 */

/** @readonly 排行依据：各频道已纳入场景内交易的 effectivePnlUsdt 之和 */
export const TODAY_PNL_CHANNEL_RANK_BY = "totalPnlUsdt";

/**
 * @param {Record<string, unknown>} t
 */
export function channelKeyForTodayPnlTrade(t) {
  const id = String(t.channelId ?? "").trim();
  if (id) return id;
  const name = String(t.channelName ?? "").trim();
  return name || "_unknown";
}

/**
 * 纳入「当前场景」统计的单：路径已结，或已锁定一次性市价结算。
 * @param {Record<string, unknown>} t
 */
export function isTodayPnlScenarioSettled(t) {
  if (Boolean(t.closed)) return true;
  if (Boolean(t.mtmLocked) && String(t.mtmStatus ?? "") === "ok") return true;
  return false;
}

/**
 * @param {Record<string, unknown>[]} rows enriched 行（含 effectivePnlUsdt）
 * @param {{ topN?: number, channelLabel?: (t: Record<string, unknown>) => string }} [opts]
 */
export function buildTodayPnlChannelTopN(rows, opts = {}) {
  const topN = Number(opts.topN) > 0 ? Number(opts.topN) : 5;
  const channelLabel = opts.channelLabel ?? ((t) => String(t.channelName ?? t.channelId ?? "—"));

  const settled = (rows || []).filter(isTodayPnlScenarioSettled);
  /** @type {Map<string, { channelKey: string, channelName: string, tradeCount: number, winCount: number, totalPnlUsdt: number, bestWin: null | { symbol: string, direction: string, pnlUsdt: number } }>} */
  const byChannel = new Map();

  for (const t of settled) {
    const key = channelKeyForTodayPnlTrade(t);
    let agg = byChannel.get(key);
    if (!agg) {
      agg = {
        channelKey: key,
        channelName: channelLabel(t),
        tradeCount: 0,
        winCount: 0,
        totalPnlUsdt: 0,
        bestWin: null,
      };
      byChannel.set(key, agg);
    }
    agg.tradeCount += 1;
    const lbl = channelLabel(t);
    if (lbl && lbl !== "—") agg.channelName = lbl;

    const pnl = Number(t.effectivePnlUsdt);
    if (!Number.isFinite(pnl)) continue;
    agg.totalPnlUsdt += pnl;
    if (pnl > 0) {
      agg.winCount += 1;
      if (!agg.bestWin || pnl > agg.bestWin.pnlUsdt) {
        agg.bestWin = {
          symbol: String(t.symbol ?? "").trim() || "—",
          direction: String(t.direction ?? "").trim() || "—",
          pnlUsdt: Math.round(pnl * 100) / 100,
        };
      }
    }
  }

  const channels = [...byChannel.values()].map((agg) => ({
    channelKey: agg.channelKey,
    channelName: agg.channelName,
    tradeCount: agg.tradeCount,
    winCount: agg.winCount,
    winRatePct:
      agg.tradeCount > 0 ? Math.round((agg.winCount / agg.tradeCount) * 1000) / 10 : 0,
    totalPnlUsdt: Math.round(agg.totalPnlUsdt * 100) / 100,
    bestWin: agg.bestWin,
  }));

  channels.sort((a, b) => {
    const d = b.totalPnlUsdt - a.totalPnlUsdt;
    if (d !== 0) return d;
    return b.winRatePct - a.winRatePct;
  });

  return {
    rankBy: TODAY_PNL_CHANNEL_RANK_BY,
    settledCount: settled.length,
    channels: channels.slice(0, topN),
  };
}