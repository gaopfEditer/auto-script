/**
 * 币安带单 / 博主明细：开仓腿名义 USDT（1:1 展示为 U/USDT，不缩放）。
 */
import { shanghaiYmdFromMs } from "./card-archive-mysql-time.js";
import { parseKolvipSigTimeMs } from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";

/**
 * @param {unknown} usdt
 * @returns {number|null}
 */
export function roundOpenNotionalU(usdt) {
  const n = Number(usdt);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.round(n * 10) / 10;
}

/**
 * @param {unknown} raw
 * @returns {number|null} 原始 USDT，未四舍五入
 */
function positiveUsdt(raw) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * @param {unknown} text
 * @returns {number|null}
 */
export function openNotionalUsdtFromText(text) {
  const s = String(text ?? "");
  if (!s.includes("总价值")) return null;
  const m = s.match(/总价值为\s*([\d,]+(?:\.\d+)?)\s*(?:USDT|U|美元)?/iu);
  if (!m) return null;
  const n = Number(String(m[1]).replace(/,/g, ""));
  return positiveUsdt(n);
}

/**
 * @param {Record<string, unknown>} sig
 * @param {Record<string, unknown>} legs
 * @param {Record<string, unknown>} st
 * @param {boolean} settlementOpen
 * @returns {number|null}
 */
function openLegNotionalCandidates(sig, legs, st, settlementOpen) {
  /** @type {unknown[]} */
  const out = [
    legs.open_notional_usdt,
    legs.notional_usdt,
    legs.open_notional,
    legs.open_notional_u,
    sig.open_notional_usdt,
    sig.notional_usdt,
    sig.open_notional_u,
  ];
  if (settlementOpen) {
    out.push(st.open_notional_usdt, st.notional_usdt, st.open_notional_u);
  }
  const fillPx = positiveUsdt(
    legs.fill_avg_px ??
      legs.open_fill_avg_px ??
      sig.fill_avg_px ??
      legs.open_entry_px ??
      sig.entry,
  );
  const fillQty = positiveUsdt(
    legs.fill_executed_qty ?? legs.open_fill_qty ?? sig.fill_executed_qty ?? legs.executed_qty,
  );
  if (fillPx != null && fillQty != null) out.push(fillPx * fillQty);
  return out;
}

/**
 * 开仓腿名义 USDT（不用平仓 notional、不用 net_u_5）。
 * @param {unknown} card
 * @returns {number|null}
 */
export function openNotionalUsdtFromCard(card) {
  if (!card || typeof card !== "object") return null;
  const c = /** @type {Record<string, unknown>} */ (card);
  const sig = c.signal && typeof c.signal === "object" ? /** @type {Record<string, unknown>} */ (c.signal) : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_settlement)
      : {};
  const legs =
    sig.copy_round_legs && typeof sig.copy_round_legs === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_round_legs)
      : {};
  const settlementOpen = st.status === "open";

  const candidates = openLegNotionalCandidates(sig, legs, st, settlementOpen);
  for (const cnd of candidates) {
    const n = positiveUsdt(cnd);
    if (n != null) return n;
  }

  const fromText =
    openNotionalUsdtFromText(c.text) ??
    openNotionalUsdtFromText(sig.summary) ??
    openNotionalUsdtFromText(sig.text);
  return fromText;
}

/**
 * @param {Record<string, unknown>|null|undefined} row
 * @returns {number|null} 展示用 USDT（1 位小数）
 */
export function rowOpenNotionalU(row) {
  if (!row || typeof row !== "object") return null;

  const fillPx = positiveUsdt(row.fill_avg_px ?? row.entry_px ?? row.entry_price);
  const fillQty = positiveUsdt(row.fill_executed_qty ?? row.qty ?? row.size ?? row.quantity);
  const fromFill = fillPx != null && fillQty != null ? fillPx * fillQty : null;

  const candidates = [
    row.open_notional_u,
    row.open_notional_usdt,
    row.notional,
    row.qty_notional,
    row.usd_notional,
    row.notional_u,
    row.notionalU,
    fromFill,
    openNotionalUsdtFromText(row.text),
  ];
  for (const c of candidates) {
    const rounded = roundOpenNotionalU(c);
    if (rounded != null) return rounded;
  }
  return null;
}

/**
 * @param {number} [nowMs]
 */
export function priorCalendarMonthBoundsMs(nowMs = Date.now()) {
  const ymd = shanghaiYmdFromMs(nowMs);
  const y = Number(ymd.slice(0, 4));
  const m = Number(ymd.slice(5, 7));
  let py = y;
  let pm = m - 1;
  if (pm < 1) {
    pm = 12;
    py -= 1;
  }
  const pad = (n) => String(n).padStart(2, "0");
  const startMs = Date.parse(`${py}-${pad(pm)}-01T00:00:00+08:00`);
  const endMs = Date.parse(`${y}-${pad(m)}-01T00:00:00+08:00`);
  return { startMs, endMs };
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {number} [nowMs]
 */
export function computePriorCalendarMonthOpenNotionalMean(rows, nowMs = Date.now()) {
  const { startMs, endMs } = priorCalendarMonthBoundsMs(nowMs);
  /** @type {number[]} */
  const vals = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const openMs = parseKolvipSigTimeMs(r.open_time ?? r.at ?? r.entry_time);
    if (!Number.isFinite(openMs) || openMs < startMs || openMs >= endMs) continue;
    const nu = rowOpenNotionalU(r);
    if (nu != null && nu > 0) vals.push(nu);
  }
  if (!vals.length) return { mean: null, sampleSize: 0 };
  const mean = vals.reduce((s, v) => s + v, 0) / vals.length;
  return { mean: roundOpenNotionalU(mean), sampleSize: vals.length };
}

/**
 * @param {Array<Record<string, unknown>>} open
 * @param {Array<Record<string, unknown>>} history
 */
export function computeWindowOpenNotionalTotalU(open, history) {
  let sum = 0;
  let rowCount = 0;
  for (const r of [...(Array.isArray(open) ? open : []), ...(Array.isArray(history) ? history : [])]) {
    const nu = rowOpenNotionalU(r);
    if (nu == null) continue;
    sum += nu;
    rowCount += 1;
  }
  return {
    total: rowCount ? roundOpenNotionalU(sum) : null,
    rowCount,
  };
}

/**
 * @param {Array<Record<string, unknown>>} open
 * @param {Array<Record<string, unknown>>} history
 */
export function computeDefaultOpenNotionalMean(open, history) {
  return computePriorCalendarMonthOpenNotionalMean(
    [...(Array.isArray(open) ? open : []), ...(Array.isArray(history) ? history : [])],
  );
}

/**
 * @param {{
 *   open?: Array<Record<string, unknown>>,
 *   history?: Array<Record<string, unknown>>,
 *   priorMonthRows?: Array<Record<string, unknown>>,
 *   profile?: Record<string, unknown>|null,
 *   preset?: Record<string, unknown>|null,
 *   nowMs?: number,
 * }} input
 */
export function buildOpenNotionalMeta(input = {}) {
  const open = Array.isArray(input.open) ? input.open : [];
  const history = Array.isArray(input.history) ? input.history : [];
  const priorPool = Array.isArray(input.priorMonthRows)
    ? input.priorMonthRows
    : [...open, ...history];
  const nowMs = input.nowMs ?? Date.now();
  const prior = computePriorCalendarMonthOpenNotionalMean(priorPool, nowMs);
  const windowTotals = computeWindowOpenNotionalTotalU(open, history);

  const profile =
    input.profile && typeof input.profile === "object"
      ? /** @type {Record<string, unknown>} */ (input.profile)
      : null;
  const style =
    profile?.style && typeof profile.style === "object"
      ? /** @type {Record<string, unknown>} */ (profile.style)
      : null;
  const profileMean = roundOpenNotionalU(style?.avg_open_notional_u);

  const preset =
    input.preset && typeof input.preset === "object"
      ? /** @type {Record<string, unknown>} */ (input.preset)
      : null;

  let defaultMean = prior.mean;
  let defaultSample = prior.sampleSize;
  if (defaultMean == null && preset?.default_open_notional_u != null) {
    defaultMean = roundOpenNotionalU(preset.default_open_notional_u);
    const ps = Number(preset.default_open_notional_sample);
    if (Number.isFinite(ps) && ps > 0) defaultSample = ps;
  }
  if (defaultMean == null && profileMean != null) defaultMean = profileMean;

  return {
    default_open_notional_u: defaultMean,
    default_open_notional_sample: defaultSample,
    default_open_notional_basis: "prior_calendar_month",
    default_open_notional_basis_label: "上月日历月",
    window_open_notional_total_u: windowTotals.total,
    window_open_notional_row_count: windowTotals.rowCount,
    profile_open_notional_u: profileMean,
  };
}

/**
 * @param {Record<string, unknown>|null|undefined} row
 * @param {number|null|undefined} meanU
 */
export function formatOpenNotionalMultiple(row, meanU) {
  const mean = Number(meanU);
  if (!Number.isFinite(mean) || mean <= 0) return "–";
  const nu = rowOpenNotionalU(row);
  if (nu == null || !Number.isFinite(nu) || nu <= 0) return "–";
  const mult = Math.round((nu / mean) * 100) / 100;
  return String(mult);
}

/**
 * @param {Record<string, unknown>|null|undefined} row
 */
export function formatOpenNotionalDisplay(row) {
  const nu = rowOpenNotionalU(row);
  return nu == null ? "–" : String(nu);
}