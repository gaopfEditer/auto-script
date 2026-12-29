/**
 * 背离战法 markers（图表本地计算，不落盘）。
 *
 * 在摆动高/低点上，比较价格与 RSI、OBV、MACD、MACD 面积、量价。
 * 已确认：右侧 3 根收盘后枢轴仍成立 → 标签前缀「真-」。
 * 候选：拐点 K 收盘且左侧 4 根满足、右侧已收盘不足 3 根且未突破拐点 → 前缀「伪-」。
 * 候选与确认均与「当时已能确定的前一全确认拐点」比较（非仅左侧满足的摆动点）。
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

type Lifecycle = "candidate" | "confirmed";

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

function leftPivotHighs(highs: number[], through: number): number[] {
  const out: number[] = [];
  const last = Math.min(through, highs.length - 1);
  for (let i = PIVOT_LEFT; i <= last; i++) {
    let ok = true;
    for (let j = i - PIVOT_LEFT; j < i; j++) {
      if (highs[j] >= highs[i]) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(i);
  }
  return out;
}

function leftPivotLows(lows: number[], through: number): number[] {
  const out: number[] = [];
  const last = Math.min(through, lows.length - 1);
  for (let i = PIVOT_LEFT; i <= last; i++) {
    let ok = true;
    for (let j = i - PIVOT_LEFT; j < i; j++) {
      if (lows[j] <= lows[i]) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(i);
  }
  return out;
}

/** idx 已在全确认摆动列表中时用 */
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

/** 候选拐点不在确认列表时：取当时已确认、且落在 idx 之前的上一摆动点 */
function prevConfirmedPivotBefore(pivots: number[], idx: number): number | null {
  const before = pivots.filter((p) => p < idx);
  if (!before.length) return null;
  for (let k = before.length - 1; k >= 0; k--) {
    const gap = idx - before[k];
    if (gap < MIN_GAP) continue;
    if (gap > MAX_GAP) return null;
    return before[k];
  }
  return null;
}

function candidatePivotBroken(
  highs: number[],
  lows: number[],
  pivotI: number,
  side: "top" | "bottom",
  through: number,
): boolean {
  if (through <= pivotI) return false;
  for (let j = pivotI + 1; j <= through; j++) {
    if (side === "top" && highs[j] > highs[pivotI]) return true;
    if (side === "bottom" && lows[j] < lows[pivotI]) return true;
  }
  return false;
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

function barStepMs(barDurationMs?: number): number {
  return barDurationMs != null && barDurationMs > 0 ? barDurationMs : 3_600_000;
}

function pivotBarCloseMs(candles: PatternCandle[], pivotI: number, barDurationMs?: number): number {
  const step = barStepMs(barDurationMs);
  return candles[pivotI].time * 1000 + step - 1;
}

function confirmCloseMs(
  candles: PatternCandle[],
  pivotI: number,
  barDurationMs?: number,
): number {
  const ci = pivotI + PIVOT_RIGHT;
  const step = barStepMs(barDurationMs);
  if (ci < candles.length) {
    return candles[ci].time * 1000 + step - 1;
  }
  return candles[pivotI].time * 1000 + step * (PIVOT_RIGHT + 1) - 1;
}

function fmtBjMs(ms: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
    .format(new Date(ms))
    .replace(/\//g, "-");
}

function fmtBjOpenSec(openSec: number): string {
  return fmtBjMs(openSec * 1000);
}

function lifecyclePrefix(lifecycle: Lifecycle): string {
  return lifecycle === "candidate" ? "伪-" : "真-";
}

function timeSuffix(
  candles: PatternCandle[],
  pivotI: number,
  lifecycle: Lifecycle,
  barDurationMs?: number,
): string {
  const pivotOpen = fmtBjOpenSec(candles[pivotI].time);
  if (lifecycle === "candidate") {
    const candAt = fmtBjMs(pivotBarCloseMs(candles, pivotI, barDurationMs));
    const estConfirm = fmtBjMs(confirmCloseMs(candles, pivotI, barDurationMs));
    return `拐${pivotOpen} 候选${candAt} 确预计${estConfirm}`;
  }
  const confirmAt = fmtBjMs(confirmCloseMs(candles, pivotI, barDurationMs));
  return `拐${pivotOpen} 确${confirmAt}`;
}

export function buildDivergenceStrategyMarkers(
  candles: PatternCandle[],
  opts?: { barDurationMs?: number; nowMs?: number },
): PatternChartMarker[] {
  const through = closedThroughIndex(candles, opts?.barDurationMs, opts?.nowMs);
  if (through < PIVOT_LEFT + MIN_GAP) return [];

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

  const confirmedHighs = pivotHighs(highs, through);
  const confirmedLows = pivotLows(lows, through);
  const markers: PatternChartMarker[] = [];
  const confirmedPivotKeys = new Set<number>();

  const emit = (
    i: number,
    side: "top" | "bottom",
    regular: IndName[],
    lifecycle: Lifecycle,
  ) => {
    const c = candles[i];
    const env = environmentAt(emaFast, emaSlow, i);
    const prefix = lifecyclePrefix(lifecycle);
    const times = timeSuffix(candles, i, lifecycle, opts?.barDurationMs);
    if (regular.length) {
      const n = regular.length;
      const names = joinNames(regular);
      const plus = n >= 2 ? " +" + n : "";
      const kindWord = side === "top" ? "顶背离" : "底背离";
      const text = prefix + names + plus + " " + kindWord + " · " + env + " | " + times;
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
          text: prefix + "强 | " + times,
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
          text: prefix + "逆 | " + times,
          price: side === "top" ? c.high : c.low,
          kind: "div_strategy_counter",
        });
      }
    }
  };

  const regularAt = (
    i: number,
    p: number,
    side: "top" | "bottom",
  ): IndName[] => {
    const now = indicatorsAt(i);
    const prev = indicatorsAt(p);
    const regular: IndName[] = [];
    if (side === "top" && highs[i] > highs[p]) {
      for (const name of IND_ORDER) {
        const a = now[name];
        const b = prev[name];
        if (!finite(a) || !finite(b)) continue;
        if (a < b) regular.push(name);
      }
    }
    if (side === "bottom" && lows[i] < lows[p]) {
      for (const name of IND_ORDER) {
        const a = now[name];
        const b = prev[name];
        if (!finite(a) || !finite(b)) continue;
        if (a > b) regular.push(name);
      }
    }
    return regular;
  };

  for (const i of confirmedHighs) {
    const p = prevPivot(confirmedHighs, i);
    if (p == null) continue;
    if (through < i + PIVOT_RIGHT) continue;
    const regular = regularAt(i, p, "top");
    if (!regular.length) continue;
    confirmedPivotKeys.add(i);
    emit(i, "top", regular, "confirmed");
  }

  for (const i of confirmedLows) {
    const p = prevPivot(confirmedLows, i);
    if (p == null) continue;
    if (through < i + PIVOT_RIGHT) continue;
    const regular = regularAt(i, p, "bottom");
    if (!regular.length) continue;
    confirmedPivotKeys.add(i);
    emit(i, "bottom", regular, "confirmed");
  }

  for (const i of leftPivotHighs(highs, through)) {
    if (confirmedPivotKeys.has(i)) continue;
    if (through < i) continue;
    if (through >= i + PIVOT_RIGHT) continue;
    if (candidatePivotBroken(highs, lows, i, "top", through)) continue;
    const p = prevConfirmedPivotBefore(confirmedHighs, i);
    if (p == null) continue;
    const regular = regularAt(i, p, "top");
    if (!regular.length) continue;
    emit(i, "top", regular, "candidate");
  }

  for (const i of leftPivotLows(lows, through)) {
    if (confirmedPivotKeys.has(i)) continue;
    if (through < i) continue;
    if (through >= i + PIVOT_RIGHT) continue;
    if (candidatePivotBroken(highs, lows, i, "bottom", through)) continue;
    const p = prevConfirmedPivotBefore(confirmedLows, i);
    if (p == null) continue;
    const regular = regularAt(i, p, "bottom");
    if (!regular.length) continue;
    emit(i, "bottom", regular, "candidate");
  }

  return markers;
}