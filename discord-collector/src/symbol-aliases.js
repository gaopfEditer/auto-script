/**
 * 币安等所常见「千倍/百万倍」合约命名：
 * 1000PEPEUSDT → 展示/跨所查找用 PEPE；币安本所仍用 1000PEPEUSDT。
 */

const QUOTE_RE = /(?:USDT|USDC|BUSD|USD)$/i;
/** 较长前缀优先 */
const MULTIPLIER_PREFIX_RE = /^(1000000|100000|10000|1000|1M)/i;

/** @param {string} symbol */
export function stripQuote(symbol) {
  return String(symbol ?? "")
    .trim()
    .toUpperCase()
    .replace(QUOTE_RE, "");
}

/**
 * 去掉千倍前缀后的基础资产名：1000PEPE → PEPE，1MBABYDOGE → BABYDOGE
 * @param {string} symbol
 */
export function humanBaseAsset(symbol) {
  let base = stripQuote(symbol);
  if (!base) return "";
  const m = base.match(MULTIPLIER_PREFIX_RE);
  if (m && base.length > m[1].length) {
    base = base.slice(m[1].length);
  }
  return base;
}

/** @param {string} symbol @returns {string} 如 PEPEUSDT */
export function humanUsdtSymbol(symbol) {
  const base = humanBaseAsset(symbol);
  return base ? `${base}USDT` : "";
}

/** @param {string} symbol @returns {string} 规范为 *USDT */
export function toUsdtSymbol(symbol) {
  const raw = String(symbol ?? "").trim();
  if (!raw) return "";
  const asciiCore = raw.replace(/[^A-Za-z0-9]/g, "");
  const hasCjk = /[\u4e00-\u9fff]/.test(raw);
  // 中文币名（如 龍蝦）：保留标签本身，不剥成空串、不臆造 USDT 后缀
  if (!asciiCore && hasCjk) return raw.replace(/\s+/g, "");
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!s) return "";
  if (/USDT$|USDC$|BUSD$/.test(s)) return s.replace(/USDC$|BUSD$/, "USDT");
  return `${s}USDT`;
}

/**
 * 跨所 K 线/行情查找候选。
 * OKX/Bitget/Gate 常用人类名 PEPEUSDT；币安/Bybit 常用 1000PEPEUSDT。
 * 人类名会额外尝试 1000/1M 前缀（KORU → 1000KORUSDT）。
 * @param {string} symbol
 * @param {"binance"|"bybit"|"okx"|"bitget"|"gate"|string} [venue]
 */
/** @param {string} symbol */
function isGoldProxySymbol(symbol) {
  const bare = humanBaseAsset(symbol);
  return /^(XAU|XAG|GOLD)$/i.test(bare);
}

export function symbolLookupCandidates(symbol, venue = "binance") {
  const raw = toUsdtSymbol(symbol);
  const human = humanUsdtSymbol(raw);
  const preferHuman = venue === "okx" || venue === "bitget" || venue === "gate";
  /** @type {string[]} */
  const multis = [];
  const base = humanBaseAsset(raw);
  const alreadyMulti = MULTIPLIER_PREFIX_RE.test(stripQuote(raw));
  if (base && !alreadyMulti) {
    for (const p of ["1000", "10000", "100000", "1000000", "1M"]) {
      multis.push(`${p}${base}USDT`);
    }
  }
  /** @type {string[]} */
  let ordered = preferHuman ? [human, raw, ...multis] : [raw, human, ...multis];
  if (isGoldProxySymbol(symbol)) {
    ordered = ["PAXGUSDT", "XAUUSDT", ...ordered];
  }
  /** @type {string[]} */
  const out = [];
  for (const s of ordered) {
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * Telegram TP/SL-only 占位币种。空字符串不算占位（调用方另判缺币种）。
 * @param {unknown} symbol
 */
export function isPlaceholderTradeSymbol(symbol) {
  const s = String(symbol ?? "").trim();
  if (!s) return false;
  const bare = s.replace(/USDT$/i, "").trim();
  return bare === "待补充" || s === "待补充";
}
