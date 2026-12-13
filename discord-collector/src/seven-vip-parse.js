/**
 * Seven VIP Telegram 正文解析（市價進多/空、计划止盈止损）。
 */
import { isShortDirection, isLongDirection } from "./card-direction.js";
import { SEVEN_VIP_REENTRY_STOP_CAP_PCT } from "./seven-vip-constants.js";

const NUM = String.raw`([0-9][0-9,]*(?:\.[0-9]+)?)`;

/** @param {unknown} text */
export function parseSevenVipPlanLevels(text) {
  const t = String(text ?? "");
  const num = (re) => {
    const m = t.match(re);
    if (!m) return null;
    const n = Number(String(m[1]).replace(/,/g, ""));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const tp1 = num(new RegExp(`第一止盈[：:]\\s*${NUM}`, "i"));
  const tp2 = num(new RegExp(`第二止盈[：:]\\s*${NUM}`, "i"));
  let stopLoss = num(new RegExp(`止[损損][：:]\\s*${NUM}`, "i"));
  const slDeferred =
    /止[损損][：:][^\n]*先不帶|止损[：:][^\n]*先不带|止[损損][：:][^\n]*不帶|止损[：:][^\n]*不带/i.test(t);
  if (slDeferred) stopLoss = null;
  return { tp1, tp2, stopLoss, slDeferred };
}

/** @param {unknown} text */
export function parseSevenVipStopUpdate(text) {
  const t = String(text ?? "");
  if (!/止[损損]/i.test(t) && !/移[动動].*止[损損]/i.test(t)) return null;
  let m = t.match(new RegExp(`止[损損][：:]\\s*${NUM}`, "i"));
  if (!m) {
    m = t.match(new RegExp(`止[损損]\\s*移[动動][到至][^\\d]*${NUM}`, "i"));
  }
  if (!m) {
    m = t.match(new RegExp(`移[动動][到至][^\\d]*${NUM}`, "i"));
  }
  if (!m) return null;
  const n = Number(String(m[1]).replace(/,/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** @param {unknown} text */
export function parseSevenVipMarketEntry(text) {
  const t = String(text ?? "").replace(/\s+/g, " ");
  const dirMatch = t.match(/市[价價]進(多|空)|市[价價]进(多|空)/i);
  if (!dirMatch) return null;
  const rawDir = dirMatch[1] || dirMatch[2] || "";
  const direction = /空/.test(rawDir) ? "做空" : "做多";
  let symbol = "";
  const hash = [...t.matchAll(/#([A-Za-z][A-Za-z0-9]{0,20})\b/g)]
    .map((m) => String(m[1]).toUpperCase())
    .filter((s) => s !== "PROM");
  if (hash.length) symbol = hash[0];
  if (!symbol) {
    const arrow = t.match(/➡️?\s*#?([A-Za-z][A-Za-z0-9]{0,20})\b/);
    if (arrow) symbol = String(arrow[1]).toUpperCase();
  }
  if (!symbol) return null;
  return { symbol, direction, orderMode: "market" };
}

/**
 * @param {unknown} text
 * @returns {"open"|"plan"|"stop_update"|"ignore"}
 */
export function classifySevenVipMessage(text) {
  const t = String(text ?? "").trim();
  if (!t) return "ignore";
  const entry = parseSevenVipMarketEntry(t);
  if (entry && /市[价價]進[多空]|市[价價]进[多空]/i.test(t)) {
    const plan = parseSevenVipPlanLevels(t);
    if (plan.tp1 && /第一止盈/.test(t)) return "plan";
    return "open";
  }
  if (/第一止盈/.test(t)) return "plan";
  const stopOnly = parseSevenVipStopUpdate(t);
  if (
    stopOnly != null &&
    !/市[价價]進/.test(t) &&
    !/第一止盈/.test(t)
  ) {
    return "stop_update";
  }
  return "ignore";
}

/** @param {number} entry @param {string} direction @param {number|null} channelStop @param {boolean} slDeferred */
export function resolveSevenVipReentryStop(entry, direction, channelStop, slDeferred) {
  if (!(entry > 0)) return null;
  const cap = SEVEN_VIP_REENTRY_STOP_CAP_PCT / 100;
  let capPx;
  if (isLongDirection(direction)) capPx = entry * (1 - cap);
  else if (isShortDirection(direction)) capPx = entry * (1 + cap);
  else return null;
  if (slDeferred || channelStop == null || !(channelStop > 0)) {
    return capPx;
  }
  if (isLongDirection(direction)) return Math.max(channelStop, capPx);
  return Math.min(channelStop, capPx);
}