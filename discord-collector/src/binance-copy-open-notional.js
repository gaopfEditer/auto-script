/**
 * 币安带单「总价值 USDT」→ 面板开仓价值 U（千 USDT，便于读 49,993 → 50 U）。
 */
import { parseTradeTimeMs } from "./copy-lead-profile.js";
import { shanghaiYmdFromMs } from "./card-archive-mysql-time.js";

const NOTIONAL_USDT_RE =
  /(?:总价值为|开单价值[：:])\s*([\d.,]+)\s*USDT/i;

/**
 * @param {unknown} raw
 */
export function parseNotionalUsdtNumber(raw) {
  if (raw == null || raw === "") return null;
  const s = String(raw).replace(/,/g, "").trim();
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

/**
 * @param {number} usdt
 */
export function notionalUsdtToOpenNotionalU(usdt) {
  const n = Number(usdt);
  if (!Number.isFinite(n) || n <= 0) return null;
  // 币安文案为 USDT 名义价值；面板 U = 千 USDT（49,993→50，750→0.8）
  if (n >= 100) return Math.round((n / 1000) * 10) / 10;
  return Math.round(n * 10) / 10;
}

/**
 * @param {unknown} text
 */
export function parseOpenNotionalUFromText(text) {
  const t = String(text || "");
  const openVal = /开单价值[：:]\s*([\d.,]+)\s*USDT/i.exec(t);
  if (openVal) {
    const usdt = parseNotionalUsdtNumber(openVal[1]);
    return usdt != null ? notionalUsdtToOpenNotionalU(usdt) : null;
  }
  if (/平多|平空|买入平|卖出平/.test(t)) {
    return null;
  }
  const m = NOTIONAL_USDT_RE.exec(t);
  if (!m) return null;
  const usdt = parseNotionalUsdtNumber(m[1]);
  return usdt != null ? notionalUsdtToOpenNotionalU(usdt) : null;
}

/**
 * @param {Record<string, unknown>} card
 */
function sigBlock(card) {
  return card?.signal && typeof card.signal === "object"
    ? /** @type {Record<string, unknown>} */ (card.signal)
    : {};
}

/**
 * @param {Record<string, unknown>} card
 */
export function openNotionalUFromCopyCard(card) {
  if (!card || typeof card !== "object") return null;
  const sig = sigBlock(card);
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_settlement)
      : {};
  const legs =
    sig.copy_round_legs && typeof sig.copy_round_legs === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_round_legs)
      : {};

  const role = String(st.role || "");
  const isCloseLeg = role === "close" || /平多|平空|买入平|卖出平/.test(String(sig.raw_action || ""));
  /** @type {unknown[]} */
  const candidates = isCloseLeg
    ? [legs.open_notional_usdt, legs.open_notional_u, st.open_notional_usdt]
    : [
        legs.open_notional_usdt,
        legs.open_notional_u,
        st.open_notional_usdt,
        sig.notional_usdt,
        sig.notional_u,
        st.notional_usdt,
        st.notional_u,
        legs.notional_usdt,
      ];
  for (const c of candidates) {
    const usdt = parseNotionalUsdtNumber(c);
    if (usdt != null) {
      const ku = notionalUsdtToOpenNotionalU(usdt);
      if (ku != null) return ku;
    }
    const n = Number(c);
    if (Number.isFinite(n) && n > 0 && n < 500) return Math.round(n * 10) / 10;
  }

  const body = [card.text, sig.summary, sig.raw_action].filter(Boolean).join("\n");
  const fromText = parseOpenNotionalUFromText(body);
  if (fromText != null) return fromText;

  const action = String(sig.raw_action || st.raw_action || "");
  if (!/开多|开空|卖出开空|买入开多/.test(action) && st.status !== "open") {
    return null;
  }
  return parseOpenNotionalUFromText(String(card.text || ""));
}

/**
 * @param {Record<string, unknown>} card
 */
export function isCopyCardEligibleForOpenNotional(card) {
  if (!card || typeof card !== "object") return false;
  const sig = sigBlock(card);
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object"
      ? /** @type {Record<string, unknown>} */ (sig.copy_settlement)
      : {};
  const role = String(st.role || "");
  const status = String(st.status || "");
  if (status === "open") return true;
  if (status === "settled" && role === "round") return true;
  if (status === "settled" && role === "close") {
    const legs =
      sig.copy_round_legs && typeof sig.copy_round_legs === "object"
        ? /** @type {Record<string, unknown>} */ (sig.copy_round_legs)
        : {};
    return legs.open_notional_usdt != null && String(legs.open_notional_usdt).trim() !== "";
  }
  const action = String(sig.raw_action || "");
  if (/开多|开空|卖出开空|买入开多/.test(action)) return true;
  return openNotionalUFromCopyCard(card) != null;
}

/**
 * @param {unknown[]} cards
 * @param {number} [nowMs]
 */
export function shanghaiPriorCalendarMonthBoundsMs(nowMs = Date.now()) {
  const ymd = shanghaiYmdFromMs(nowMs);
  const parts = ymd.split("-").map(Number);
  const y = parts[0];
  const m = parts[1];
  const prevM = m === 1 ? 12 : m - 1;
  const prevY = m === 1 ? y - 1 : y;
  const pad = (n) => String(n).padStart(2, "0");
  const start = Date.parse(`${prevY}-${pad(prevM)}-01T00:00:00+08:00`);
  const end = Date.parse(`${y}-${pad(m)}-01T00:00:00+08:00`);
  return { start, end };
}

/**
 * 上月整月（上海时区）内卡片，用于默认开仓价值均值。
 * @param {unknown[]} cards
 * @param {(card: Record<string, unknown>) => boolean} [belongs]
 * @param {number} [nowMs]
 */
export function filterCopyCardsPriorCalendarMonth(cards, belongs, nowMs = Date.now()) {
  const { start, end } = shanghaiPriorCalendarMonthBoundsMs(nowMs);
  const out = [];
  for (const c of cards || []) {
    if (!c || typeof c !== "object") continue;
    const card = /** @type {Record<string, unknown>} */ (c);
    if (typeof belongs === "function" && !belongs(card)) continue;
    const sig = sigBlock(card);
    const st =
      sig.copy_settlement && typeof sig.copy_settlement === "object"
        ? /** @type {Record<string, unknown>} */ (sig.copy_settlement)
        : null;
    const ms = parseTradeTimeMs(
      card.created_at ?? card.display_time ?? st?.open_time ?? st?.open_time_label,
      nowMs,
    );
    if (!Number.isFinite(ms) || ms < start || ms >= end) continue;
    out.push(card);
  }
  return out;
}

/**
 * @param {unknown[]} cards
 */
export function meanOpenNotionalUFromCopyCards(cards) {
  /** @type {number[]} */
  const vals = [];
  for (const c of cards || []) {
    if (!c || typeof c !== "object") continue;
    if (!isCopyCardEligibleForOpenNotional(/** @type {Record<string, unknown>} */ (c))) continue;
    const nu = openNotionalUFromCopyCard(/** @type {Record<string, unknown>} */ (c));
    if (nu != null && nu > 0) vals.push(nu);
  }
  if (!vals.length) return { mean: null, total: null, sampleSize: 0 };
  const total = vals.reduce((s, v) => s + v, 0);
  return {
    mean: Math.round((total / vals.length) * 10) / 10,
    total: Math.round(total * 10) / 10,
    sampleSize: vals.length,
  };
}