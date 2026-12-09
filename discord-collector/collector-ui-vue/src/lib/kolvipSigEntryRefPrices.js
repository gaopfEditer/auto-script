/**
 * 开仓价回填参考表（前端内置，只读）。
 *
 * 规则：有开仓/开单时间的行必须有开仓价。
 * - source_card：同一条源卡片上的入场价（Telegram 卡片 planned.entryPrice / 正文「市价多 <价格>」）
 * - mark_at_open：源卡片为市价、无成交价时，取开仓时刻所在 1m K 线开盘价（展示时标「参考」）
 *
 * 键：
 *   copy:<cardId>
 *   kolvip:<encodeURIComponent(blogger)>:<id>:<coin>:<entry_time>
 *   telegram:<cardId>
 */
import table from "./kolvipSigEntryRefPrices.json" with { type: "json" };

/** @type {Record<string, { px: number, kind: "source_card" | "mark_at_open", how?: string }>} */
const TABLE = /** @type {any} */ (table);

/** @param {unknown} v */
function coinOf(v) {
  return String(v ?? "")
    .trim()
    .toUpperCase()
    .replace(/USDT$/, "");
}

/**
 * @param {string} src  sigSource: kolvip | binance_copy | telegram
 * @param {string} name blogger name (decoded)
 * @param {Record<string, unknown>} row
 */
export function lookupEntryRefPrice(src, name, row) {
  if (!row) return null;
  const s = String(src || "").trim();
  const id = row.id != null ? String(row.id) : "";
  /** @type {string[]} */
  const keys = [];
  if (s === "binance_copy") keys.push(`copy:${id}`);
  else if (s === "telegram") keys.push(`telegram:${id}`);
  else if (s === "kolvip") {
    const et = Number(row.entry_time);
    if (!(et > 0)) return null;
    const coin = coinOf(row.coin || String(row.symbol || "").split(" ")[0]);
    keys.push(`kolvip:${encodeURIComponent(name)}:${id}:${coin}:${et}`);
    // 少数行 coin 字段带 USDT 后缀（如 VVVUSDT），键按原样生成
    const rawCoin = String(row.coin ?? "").trim().toUpperCase();
    if (rawCoin && rawCoin !== coin) keys.push(`kolvip:${encodeURIComponent(name)}:${id}:${rawCoin}:${et}`);
  }
  for (const k of keys) {
    const hit = TABLE[k];
    if (hit && Number(hit.px) > 0) return hit;
  }
  return null;
}
