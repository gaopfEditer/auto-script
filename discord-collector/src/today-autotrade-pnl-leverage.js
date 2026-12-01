/**
 * 今日盈亏页：杠杆展示覆盖（只读统计，不写库）。
 */

/** 与常见永续上限一致；本页批量/单行输入共用 */
export const TODAY_PNL_LEVERAGE_MIN = 1;
export const TODAY_PNL_LEVERAGE_MAX = 125;

/**
 * @param {unknown} raw
 * @returns {{ ok: true, value: number } | { ok: false, error: string }}
 */
export function parseTodayPnlLeverageInput(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < TODAY_PNL_LEVERAGE_MIN || n > TODAY_PNL_LEVERAGE_MAX) {
    return {
      ok: false,
      error: `杠杆须在 ${TODAY_PNL_LEVERAGE_MIN}–${TODAY_PNL_LEVERAGE_MAX} 之间`,
    };
  }
  const value = Number.isInteger(n) ? n : Math.round(n * 100) / 100;
  return { ok: true, value };
}

/**
 * @param {Record<string, unknown>} overrides cardId → leverage
 * @param {Record<string, unknown>} trade
 * @param {number} defaultLeverage
 */
export function resolveTodayPnlDisplayLeverage(overrides, trade, defaultLeverage) {
  const id = String(trade.cardId ?? "");
  const ov = overrides[id];
  if (ov != null) {
    const parsed = parseTodayPnlLeverageInput(ov);
    if (parsed.ok) return parsed.value;
  }
  const fromTrade = Number(trade.leverage);
  if (Number.isFinite(fromTrade) && fromTrade > 0) return fromTrade;
  const d = Number(defaultLeverage);
  if (Number.isFinite(d) && d > 0) return d;
  return 20;
}

/**
 * @param {Record<string, unknown>[]} filteredTrades
 * @param {Record<string, unknown>} overrides
 * @param {number} value
 */
export function applyTodayPnlLeverageBatch(filteredTrades, overrides, value) {
  const next = { ...overrides };
  for (const t of filteredTrades) {
    next[String(t.cardId)] = value;
  }
  return next;
}