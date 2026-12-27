/**
 * 背离战法 markers（图表本地计算，不落盘）。
 *
 * 在已收盘 K 线的摆动高/低点上，比较价格与 RSI、OBV、MACD、MACD 面积、量价。
 * 常规顶背离：价格更高高点，指标更低高点 → 高点上方红色向下箭头。
 * 常规底背离：价格更低低点，指标更高低点 → 低点下方绿色向上箭头。
 * 同一摆动点上多个指标同时常规背离时合并成一条标签，+N 为同意的指标个数（N>=2 才写 +N）。
 * 「强」：同一点常规背离指标数 >= 3。
 * 环境：用该摆动点当时的 EMA34 / EMA89 判断上涨环境、下跌环境或震荡。
 * 逆（常规背离旁）：底背离出现在下跌环境，或顶背离出现在上涨环境，视为逆势。
 */
import type { PatternCandle, PatternChartMarker } from "../types";
import { closedThroughIndex } from "./confluenceChartMarkers";

export const DIVERGENCE_STRATEGY_KINDS = new Set([
  "div_strategy_top",
  "div_strategy_bottom",
  "div_strategy_strong",
  "div_strategy_counter",
]);

const TOP_COLOR = "#ff5252";
const BOTTOM_COLOR = "#00e676";
const STRONG_COLOR = "#ff1744";
const COUNTER_COLOR = "#69f0ae";

const PIVOT_LEFT = 4;
const PIVOT_RIGHT = 3;
const MIN_GAP = 5;
const MAX_GAP = 60;

type IndName = "RSI" | "OBV" | "MACD" | "MACD 面积" | "量价";
const IND_ORDER: IndName[] = ["RSI", "OBV", "MACD", "MACD 面积", "量价"];

function emaSeries(values: number[], span: number): number[] {
  const out = new Array<number>(values.length);
  if (!values.length) return out;
  const k = 2 / (span + 1);
  let prev = values[0];
  out[0] = prev;
  for (let i = 1; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function rsiSeries(closes: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    const g = d > 0 ? d : 0;
    const l = d < 0 ? -d : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function obvSeries(closes: number[], volumes: number[]): number[] {
  const out = new Array<number>(closes.length).fill(0);
  for (let i = 1; i < closes.length; i++) {
    const v = volumes[i] || 0;
    if (closes[i] > closes[i - 1]) out[i] = out[i - 1] + v;
    else if (closes[i] < closes[i - 1]) out[i] = out[i - 1] - v;
    else out[i] = out[i - 1];
  }
  return out;
}

function macdDifHist(closes: number[]): { dif: number[]; hist: number[] } {
  const e12 = emaSeries(closes, 12);
  const e26 = emaSeries(closes, 26);
  const dif = closes.map((_, i) => e12[i] - e26[i]);
  const dea = emaSeries(dif, 9);
  const hist = dif.map((v, i) => v - dea[i]);
  return { dif, hist };
}

/** 当前柱所在的同号 MACD 柱波段面积，累计到该摆动点。 */
function macdAreaAt(hist: number[], i: number): number {
  if (i < 0 || i >= hist.length) return 0;
  const sign = hist[i] >= 0 ? 1 : -1;
  let sum = 0;
  for (let j = i; j >= 0; j--) {
    const s = hist[j] >= 0 ? 1 : -1;
    if (hist[j] !== 0 && s !== sign) break;
    sum += hist[j];
  }
  return sum;
}

function pivotHighs(highs: number[], through: number): number[] {
  const out: number[] = [];
  const last = Math.min(through, highs.length - 1);
  for (let i = PIVOT_LEFT; i + PIVOT_RIGHT <= last; i++) {
    let ok = true;
    for (let j = i - PIVOT_LEFT; j < i; j++) {
      if (highs[j] >= highs[i]) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    for (let j = i + 1; j <= i + PIVOT_RIGHT; j++) {
      if (highs[j] > highs[i]) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(i);
  }
  return out;
}

function pivotLows(lows: number[], through: number): number[] {
  const out: number[] = [];
  const last = Math.min(through, lows.length - 1);
  for (let i = PIVOT_LEFT; i + PIVOT_RIGHT <= last; i++) {
    let ok = true;
    for (let j = i - PIVOT_LEFT; j < i; j++) {
      if (lows[j] <= lows[i]) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    for (let j = i + 1; j <= i + PIVOT_RIGHT; j++) {
      if (lows[j] < lows[i]) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(i);
  }
  return out;
}

function prevPivot(pivots: number[], idx: number): number | null {
  const at = pivots.indexOf(idx);
  if (at <= 0) return null;
  for (let k = at - 1; k >= 0; k--) {
    const gap = idx - pivots[k];
    if (gap < MIN_GAP) continue;
    if (gap > MAX_GAP) return null;
    return pivots[k];
  }
  return null;
}

type Env = "上涨环境" | "下跌环境" | "震荡";

function environmentAt(emaFast: number[], emaSlow: number[], i: number): Env {
  const back = Math.max(0, i - 5);
  const fast = emaFast[i];
  const slow = emaSlow[i];
  const rising = emaFast[i] > emaFast[back];
  const falling = emaFast[i] < emaFast[back];
  if (fast > slow && rising) return "上涨环境";
  if (fast < slow && falling) return "下跌环境";
  return "震荡";
}

function finite(v: number | null | undefined): v is number {
  return v != null && Number.isFinite(v);
}

function joinNames(names: IndName[]): string {
  return IND_ORDER.filter((n) => names.includes(n)).join("·");
}

export function buildDivergenceStrategyMarkers(
  candles: PatternCandle[],
  opts?: { barDurationMs?: number; nowMs?: number },
): PatternChartMarker[] {
  const through = closedThroughIndex(candles, opts?.barDurationMs, opts?.nowMs);
  if (through < PIVOT_LEFT + PIVOT_RIGHT + MIN_GAP) return [];

  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const closes = candles.map((c) => c.close);
  const volumes = candles.map((c) => c.volume ?? 0);
  const rsi = rsiSeries(closes, 14);
  const obv = obvSeries(closes, volumes);
  const { dif, hist } = macdDifHist(closes);
  const area = candles.map((_, i) => macdAreaAt(hist, i));
  const emaFast = emaSeries(closes, 34);
  const emaSlow = emaSeries(closes, 89);
  const volOk = volumes.some((v) => v > 0);

  const indicatorsAt = (i: number): Record<IndName, number | null> => ({
    RSI: rsi[i],
    OBV: obv[i],
    MACD: dif[i],
    "MACD 面积": area[i],
    量价: volOk ? volumes[i] : null,
  });

  const markers: PatternChartMarker[] = [];
  const highsP = pivotHighs(highs, through);
  const lowsP = pivotLows(lows, through);

  const emit = (
    i: number,
    side: "top" | "bottom",
    regular: IndName[],
  ) => {
    const c = candles[i];
    const env = environmentAt(emaFast, emaSlow, i);
    if (regular.length) {
      const n = regular.length;
      const names = joinNames(regular);
      const plus = n >= 2 ? " +" + n : "";
      const kindWord = side === "top" ? "顶背离" : "底背离";
      const text = names + plus + " " + kindWord + " · " + env;
      markers.push({
        time: c.time,
        position: side === "top" ? "aboveBar" : "belowBar",
        color: side === "top" ? TOP_COLOR : BOTTOM_COLOR,
        shape: side === "top" ? "arrowDown" : "arrowUp",
        text,
        price: side === "top" ? c.high : c.low,
        kind: side === "top" ? "div_strategy_top" : "div_strategy_bottom",
      });
      if (n >= 3) {
        markers.push({
          time: c.time,
          position: side === "top" ? "aboveBar" : "belowBar",
          color: side === "top" ? STRONG_COLOR : BOTTOM_COLOR,
          shape: side === "top" ? "arrowDown" : "arrowUp",
          text: "强",
          price: side === "top" ? c.high : c.low,
          kind: "div_strategy_strong",
        });
      }
      const counter =
        (side === "bottom" && env === "下跌环境") ||
        (side === "top" && env === "上涨环境");
      if (counter) {
        markers.push({
          time: c.time,
          position: side === "top" ? "aboveBar" : "belowBar",
          color: COUNTER_COLOR,
          shape: side === "top" ? "arrowDown" : "arrowUp",
          text: "逆",
          price: side === "top" ? c.high : c.low,
          kind: "div_strategy_counter",
        });
      }
    }
  };

  for (const i of highsP) {
    const p = prevPivot(highsP, i);
    if (p == null) continue;
    const now = indicatorsAt(i);
    const prev = indicatorsAt(p);
    const regular: IndName[] = [];
    const priceHH = highs[i] > highs[p];
    for (const name of IND_ORDER) {
      const a = now[name];
      const b = prev[name];
      if (!finite(a) || !finite(b)) continue;
      if (priceHH && a < b) regular.push(name);
    }
    emit(i, "top", regular);
  }

  for (const i of lowsP) {
    const p = prevPivot(lowsP, i);
    if (p == null) continue;
    const now = indicatorsAt(i);
    const prev = indicatorsAt(p);
    const regular: IndName[] = [];
    const priceLL = lows[i] < lows[p];
    for (const name of IND_ORDER) {
      const a = now[name];
      const b = prev[name];
      if (!finite(a) || !finite(b)) continue;
      if (priceLL && a > b) regular.push(name);
    }
    emit(i, "bottom", regular);
  }

  return markers;
}
