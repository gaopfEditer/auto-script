/**
 * KOLVIP 博主明细：只读现价批量查询（不写库、不下单）。
 */
import { fetchFuturesPrice } from "./card-price-fetch.js";

/**
 * @param {string[]} symbols 展示用币种名，如 BTC、SOXL
 */
export async function fetchKolvipRealtimePrices(symbols) {
  const unique = [
    ...new Set(
      (Array.isArray(symbols) ? symbols : [])
        .map((s) => String(s ?? "").trim().toUpperCase())
        .filter(Boolean),
    ),
  ];
  /** @type {Record<string, number>} */
  const prices = {};
  /** @type {Record<string, string>} */
  const errors = {};
  await Promise.all(
    unique.map(async (sym) => {
      try {
        const tick = await fetchFuturesPrice(sym);
        const px = Number(tick?.price);
        if (!Number.isFinite(px) || px <= 0) {
          errors[sym] = "price_invalid";
          return;
        }
        prices[sym] = px;
      } catch (e) {
        errors[sym] = e instanceof Error ? e.message : String(e);
      }
    }),
  );
  return { prices, errors };
}