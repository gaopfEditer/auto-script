/** 判定「有利波动 / 不利波动」谁先达到（默认阈值 0.05%，与路径 MFE/MAE 展示一致） */
export const PATH_FIRST_TOUCH_EPS_PCT = 0.05;

/** MFE/MAE 与谁先触阈：统一用 5m K 线，降低拉取成本 */
export const PATH_MFE_MAE_KLINE_INTERVAL = "5m";
export const PATH_MFE_MAE_BAR_MS = 5 * 60_000;
export const PATH_MFE_MAE_BASIS = "5m";

/**
 * 将更细 K 线合成 PATH_MFE_MAE_BAR_MS 桶（仅用于路径 MFE/MAE，结算仍可用 1m）。
 * @param {Array<[number,number,number,number,number]>|Array<{ ts?: number, open?: number, high?: number, low?: number, close?: number }>} klines
 */
export function aggregateKlinesToBarMs(klines, barMs = PATH_MFE_MAE_BAR_MS) {
  if (!Array.isArray(klines) || !klines.length || !Number.isFinite(barMs) || barMs <= 60_000) {
    return klines;
  }
  /** @type {Map<number, { o: number, h: number, l: number, c: number }>} */
  const byBucket = new Map();
  for (const k of klines) {
    let ts;
    let o;
    let h;
    let l;
    let c;
    if (Array.isArray(k)) {
      ts = k[0];
      o = k[1];
      h = k[2];
      l = k[3];
      c = k[4];
    } else {
      ts = k.ts ?? 0;
      o = k.open;
      h = k.high;
      l = k.low;
      c = k.close;
    }
    if (!Number.isFinite(ts)) continue;
    const oN = Number(o);
    const hN = Number(h);
    const lN = Number(l);
    const cN = Number(c);
    const bucket = Math.floor(ts / barMs) * barMs;
    const cur = byBucket.get(bucket);
    if (!cur) {
      byBucket.set(bucket, {
        o: Number.isFinite(oN) ? oN : cN,
        h: hN,
        l: lN,
        c: cN,
      });
    } else {
      if (Number.isFinite(hN) && hN > cur.h) cur.h = hN;
      if (Number.isFinite(lN) && lN < cur.l) cur.l = lN;
      if (Number.isFinite(cN)) cur.c = cN;
    }
  }
  return [...byBucket.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ts, v]) => [ts, v.o, v.h, v.l, v.c]);
}

/**
 * @param {number|null} firstMfeMs
 * @param {number|null} firstMaeMs
 * @returns {boolean|null} true=MFE先，false=MAE先，null=未形成或同根K线同时
 */
export function resolveMfeBeforeMae(firstMfeMs, firstMaeMs) {
  if (firstMfeMs == null && firstMaeMs == null) return null;
  if (firstMfeMs != null && firstMaeMs == null) return true;
  if (firstMfeMs == null && firstMaeMs != null) return false;
  if (firstMfeMs < firstMaeMs) return true;
  if (firstMaeMs < firstMfeMs) return false;
  return null;
}

/**
 * @param {number} entry
 * @param {boolean} isLong
 * @param {number} high
 * @param {number} low
 */
function barTouches(entry, isLong, high, low, eps) {
  const fav = isLong ? ((high - entry) / entry) * 100 : ((entry - low) / entry) * 100;
  const adv = isLong ? ((low - entry) / entry) * 100 : ((entry - high) / entry) * 100;
  return {
    mfe: fav >= eps,
    mae: adv <= -eps,
  };
}

/**
 * K 线路径（通常 5m）：何时首次达到有利/不利阈值。
 * @param {Array<{ ts?: number, high?: number, low?: number }>|Array<[number,number,number,number,number]>} klines
 */
export function pathFirstTouchFromKlines(entry, isLong, klines, openMs, closeMs, eps = PATH_FIRST_TOUCH_EPS_PCT) {
  const e = Number(entry);
  if (!Number.isFinite(e) || e <= 0 || !Array.isArray(klines) || !klines.length) {
    return { first_mfe_ms: null, first_mae_ms: null, mfe_before_mae: null };
  }
  const lo = Number.isFinite(openMs) ? openMs : -Infinity;
  const hi = Number.isFinite(closeMs) ? closeMs : Infinity;
  let firstMfeMs = null;
  let firstMaeMs = null;
  for (const k of klines) {
    let ts;
    let high;
    let low;
    if (Array.isArray(k)) {
      ts = k[0];
      high = k[2];
      low = k[3];
    } else {
      ts = k.ts ?? 0;
      high = k.high;
      low = k.low;
    }
    if (!Number.isFinite(ts) || ts < lo || ts > hi) continue;
    const h = Number(high);
    const l = Number(low);
    if (!Number.isFinite(h) || !Number.isFinite(l)) continue;
    const t = barTouches(e, isLong, h, l, eps);
    if (firstMfeMs == null && t.mfe) firstMfeMs = ts;
    if (firstMaeMs == null && t.mae) firstMaeMs = ts;
    if (firstMfeMs != null && firstMaeMs != null) break;
  }
  return {
    first_mfe_ms: firstMfeMs,
    first_mae_ms: firstMaeMs,
    mfe_before_mae: resolveMfeBeforeMae(firstMfeMs, firstMaeMs),
  };
}

/**
 * 与 simulate 内循环一致的逐根更新（k 为 [ts,o,h,l,c]）。
 * @param {{ first_mfe_ms: number|null, first_mae_ms: number|null }} state
 */
export function pathFirstTouchStep(state, entry, isShort, k, eps = PATH_FIRST_TOUCH_EPS_PCT) {
  const ts = k[0];
  const high = k[2];
  const low = k[3];
  if (!Number.isFinite(ts) || !Number.isFinite(high) || !Number.isFinite(low)) return state;
  const isLong = !isShort;
  const t = barTouches(entry, isLong, high, low, eps);
  if (state.first_mfe_ms == null && t.mfe) state.first_mfe_ms = ts;
  if (state.first_mae_ms == null && t.mae) state.first_mae_ms = ts;
  return state;
}

export function pathFirstTouchFinalize(state) {
  return {
    ...state,
    mfe_before_mae: resolveMfeBeforeMae(state.first_mfe_ms, state.first_mae_ms),
  };
}