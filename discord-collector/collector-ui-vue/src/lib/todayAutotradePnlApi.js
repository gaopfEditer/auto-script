/**
 * @param {string} [dayYmd] `YYYY-MM-DD` Asia/Shanghai；省略=今日
 */
export async function fetchTodayAutotradePnl(dayYmd, opts = {}) {
  const d = String(dayYmd ?? "").trim();
  const qs = new URLSearchParams();
  if (d) qs.set("day", d);
  if (opts.timePrices === "skip") qs.set("timePrices", "skip");
  const tail = qs.toString() ? `?${qs.toString()}` : "?timePrices=skip";
  const res = await fetch(`/api/local/today-autotrade-pnl${tail}`, { cache: "no-store" });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j?.ok === false) {
    throw new Error(j?.error || `HTTP ${res.status}`);
  }
  return j;
}

/**
 * @param {{
 *   dayLabel?: string,
 *   sumPnlUsdt?: number,
 *   rows: Record<string, unknown>[],
 *   platforms?: string[],
 * }} payload
 */
/**
 * @param {number} cardId
 * @param {string | { day?: string, leverage?: number, entryPrice?: string|number }} [dayOrOpts]
 *   `YYYY-MM-DD` 或 `{ day, leverage, entryPrice }`（实时带单合成 id / 列表入场价覆盖）
 */
export async function markTodayPnlOpenCard(cardId, dayOrOpts) {
  const opts =
    dayOrOpts != null && typeof dayOrOpts === "object" ? dayOrOpts : { day: dayOrOpts };
  const d = String(opts.day ?? "").trim();
  const lev = Number(opts.leverage);
  const entryPrice = opts.entryPrice;
  const res = await fetch("/api/local/today-autotrade-pnl/mark-open", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      cardId,
      ...(d ? { day: d } : {}),
      ...(Number.isFinite(lev) && lev > 0 ? { leverage: lev } : {}),
      ...(entryPrice != null && entryPrice !== "" ? { entryPrice } : {}),
    }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok && j?.ok !== false && !j?.skipped) {
    throw new Error(j?.error || `HTTP ${res.status}`);
  }
  return j;
}

export async function publishTodayPnlSelection(payload) {
  const res = await fetch("/api/local/today-autotrade-pnl/publish", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j?.ok === false) {
    throw new Error(j?.error || `HTTP ${res.status}`);
  }
  return j;
}