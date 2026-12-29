import type { PatternCandle, PatternChartData, PatternState } from "../types";
import { fetchBinanceFuturesKlines } from "./binanceKlines";
import { buildChartFromCandles } from "./chartIndicators";
import { type ChartEmaKey } from "./chartLayers";

export const CHART_TIMEFRAMES = ["5m", "15m", "30m", "1h", "4h", "1d"] as const;
export type ChartTimeframe = (typeof CHART_TIMEFRAMES)[number];

/** 把信号 interval 规范成图表可用周期；无法识别则 null */
export function coerceChartTimeframe(raw?: string | null): ChartTimeframe | null {
  const s = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "");
  if ((CHART_TIMEFRAMES as readonly string[]).includes(s)) {
    return s as ChartTimeframe;
  }
  // 常见别名
  if (s === "60m" || s === "60") return "1h";
  if (s === "240m" || s === "240") return "4h";
  if (s === "1day" || s === "d1") return "1d";
  return null;
}

/** 首屏 K 线数（Vegas 676 / EMA144 需足够预热；对齐币安单页上限 1500） */
export const CHART_DEFAULT_LIMIT = 900;
export const CHART_LOAD_CHUNK = 500;
export const CHART_REFRESH_TAIL = 120;
export const CHART_VISIBLE_BARS = 160;
/** 最新 K 线右侧留白（像素），用于切换周期后贴右对齐 */
export const CHART_RIGHT_GAP_PX_MIN = 30;
export const CHART_RIGHT_GAP_PX_MAX = 100;

export interface ChartVisibleLogicalRange {
  from: number;
  to: number;
}

export function chartRightGapLogicalBars(barSpacing: number): number {
  const sp = barSpacing > 0 ? barSpacing : 7;
  const minBars = Math.ceil(CHART_RIGHT_GAP_PX_MIN / sp);
  const maxBars = Math.ceil(CHART_RIGHT_GAP_PX_MAX / sp);
  const targetBars = Math.round(((CHART_RIGHT_GAP_PX_MIN + CHART_RIGHT_GAP_PX_MAX) / 2) / sp);
  return Math.min(maxBars, Math.max(minBars, targetBars));
}

/** 将视口定在序列最新处，右侧保留约 30–100px 空白 */
export function visibleLogicalRangeAtLatest(
  len: number,
  barSpacing: number,
  visibleBars: number = CHART_VISIBLE_BARS,
): ChartVisibleLogicalRange {
  const n = Math.max(0, len);
  const gap = chartRightGapLogicalBars(barSpacing);
  const to = n + gap;
  const from = Math.max(0, to - visibleBars);
  return { from, to };
}

export function chartBarDurationMs(tf: ChartTimeframe): number {
  switch (tf) {
    case "5m":
      return 5 * 60_000;
    case "15m":
      return 15 * 60_000;
    case "30m":
      return 30 * 60_000;
    case "1h":
      return 60 * 60_000;
    case "4h":
      return 4 * 60 * 60_000;
    case "1d":
      return 24 * 60 * 60_000;
    default:
      return 15 * 60_000;
  }
}

/** 为覆盖历史入场点，首屏多拉一些 K 线（上限对齐币安单页）。 */
export function chartLimitForSignalTime(signalAt: number, tf: ChartTimeframe): number {
  const ms = signalAt > 1e12 ? signalAt : signalAt * 1000;
  if (!(ms > 0)) return CHART_DEFAULT_LIMIT;
  const age = Math.max(0, Date.now() - ms);
  const bars = Math.ceil(age / chartBarDurationMs(tf)) + 120;
  return Math.min(1500, Math.max(CHART_DEFAULT_LIMIT, bars));
}

/** 默认 client：浏览器直连币安；设 VITE_CHART_KLINES_SOURCE=backend 可回退服务端代拉 */
export function chartKlinesSource(): "client" | "backend" {
  const v = (import.meta.env.VITE_CHART_KLINES_SOURCE as string | undefined)?.trim().toLowerCase();
  return v === "backend" ? "backend" : "client";
}

/** 形态标注 / BB 等元数据 REST 补刷间隔（与 K 线周期对齐）。 */
export function chartMetaRefreshMs(tf: ChartTimeframe): number {
  switch (tf) {
    case "5m":
      return 5 * 60_000;
    case "15m":
      return 15 * 60_000;
    case "30m":
      return 30 * 60_000;
    case "1h":
      return 60 * 60_000;
    case "4h":
      return 4 * 60 * 60_000;
    case "1d":
      return 24 * 60 * 60_000;
    default:
      return 15 * 60_000;
  }
}

export function mergeCandlesByTime(
  existing: PatternCandle[],
  incoming: PatternCandle[],
): PatternCandle[] {
  const map = new Map<number, PatternCandle>();
  for (const c of incoming) map.set(c.time, c);
  for (const c of existing) map.set(c.time, c);
  return [...map.values()].sort((a, b) => a.time - b.time);
}

export function mergeBbSeries(
  existing: { time: number; value: number }[],
  incoming: { time: number; value: number }[],
): { time: number; value: number }[] {
  const map = new Map<number, { time: number; value: number }>();
  for (const p of incoming) map.set(p.time, p);
  for (const p of existing) map.set(p.time, p);
  return [...map.values()].sort((a, b) => a.time - b.time);
}

export type VegasKey = "filter" | "a1" | "a2" | "b1" | "b2";

/** 维加斯主图线宽（a1=蓝色 EMA144，为默认 1 的 2 倍） */
export function vegasSeriesLineWidth(key: VegasKey): number {
  if (key === "filter") return 2;
  if (key === "a1") return 2;
  return 1;
}

export function mergeVegasMap(
  existing: Partial<Record<VegasKey, { time: number; value: number }[]>> | undefined,
  incoming: Partial<Record<VegasKey, { time: number; value: number }[]>> | undefined,
): Record<VegasKey, { time: number; value: number }[]> {
  const keys: VegasKey[] = ["filter", "a1", "a2", "b1", "b2"];
  const out = {} as Record<VegasKey, { time: number; value: number }[]>;
  for (const k of keys) {
    out[k] = mergeBbSeries(existing?.[k] ?? [], incoming?.[k] ?? []);
  }
  return out;
}

export function mergeEmaMap(
  existing: Partial<Record<ChartEmaKey, { time: number; value: number }[]>> | undefined,
  incoming: Partial<Record<ChartEmaKey, { time: number; value: number }[]>> | undefined,
): Record<ChartEmaKey, { time: number; value: number }[]> {
  const keys: ChartEmaKey[] = ["e13", "e33", "e99", "e144"];
  const out = {} as Record<ChartEmaKey, { time: number; value: number }[]>;
  for (const k of keys) {
    out[k] = mergeBbSeries(existing?.[k] ?? [], incoming?.[k] ?? []);
  }
  return out;
}

export type MacdKey = "line" | "signal" | "hist";

export function mergeMacdMap(
  existing: Partial<Record<MacdKey, { time: number; value: number }[]>> | undefined,
  incoming: Partial<Record<MacdKey, { time: number; value: number }[]>> | undefined,
): Record<MacdKey, { time: number; value: number }[]> {
  const keys: MacdKey[] = ["line", "signal", "hist"];
  const out = {} as Record<MacdKey, { time: number; value: number }[]>;
  for (const k of keys) {
    out[k] = mergeBbSeries(existing?.[k] ?? [], incoming?.[k] ?? []);
  }
  return out;
}

export function mergeOiSeries(
  existing: { time: number; value: number }[] | undefined,
  incoming: { time: number; value: number }[] | undefined,
): { time: number; value: number }[] {
  return mergeBbSeries(existing ?? [], incoming ?? []);
}

/**
 * 是否还有更早 K 线可续载。
 * 备选所单页常卡在 200~300，即使 has_more=false / 未拉满 limit 也应继续试。
 */
export function resolveChartHasMore(
  payload: { has_more?: boolean; candles?: { length: number } | null },
  requestedLimit: number,
): boolean {
  const n = payload.candles?.length ?? 0;
  if (n <= 0) return false;
  const fullHint = Math.min(Math.max(requestedLimit, 1), 200);
  if (n >= fullHint) return true;
  return payload.has_more !== false;
}

export function chartApiUrl(
  symbol: string,
  interval: ChartTimeframe,
  opts?: { limit?: number; endTimeMs?: number },
): string {
  const params = new URLSearchParams({
    symbol,
    interval,
    limit: String(opts?.limit ?? CHART_DEFAULT_LIMIT),
  });
  if (opts?.endTimeMs != null && opts.endTimeMs > 0) {
    params.set("endTime", String(opts.endTimeMs));
  }
  return `/api/patterns/chart?${params.toString()}`;
}

export function chartCandlesApiUrl(
  symbol: string,
  interval: ChartTimeframe,
  opts?: { limit?: number; endTimeMs?: number },
): string {
  const params = new URLSearchParams({
    symbol,
    interval,
    limit: String(opts?.limit ?? CHART_DEFAULT_LIMIT),
  });
  if (opts?.endTimeMs != null && opts.endTimeMs > 0) {
    params.set("endTime", String(opts.endTimeMs));
  }
  return `/api/patterns/chart-candles?${params.toString()}`;
}

export function chartMetaApiUrl(symbol: string, interval: ChartTimeframe): string {
  const params = new URLSearchParams({ symbol, interval });
  return `/api/patterns/chart-meta?${params.toString()}`;
}

type ChartMetaPayload = {
  ok?: boolean;
  error?: string;
  state?: PatternState;
  ticker?: PatternChartData["ticker"];
  mcapTier?: PatternChartData["mcapTier"];
  price_lines?: PatternChartData["price_lines"];
  derivatives?: PatternChartData["analysis"]["derivatives"];
  analysis?: PatternChartData["analysis"];
};

async function fetchChartMeta(
  symbol: string,
  interval: ChartTimeframe,
): Promise<ChartMetaPayload> {
  try {
    const res = await fetch(chartMetaApiUrl(symbol, interval));
    return (await res.json()) as ChartMetaPayload;
  } catch {
    return { ok: false, error: "meta 网络错误" };
  }
}

async function fetchPatternChartFromBackend(
  symbol: string,
  interval: ChartTimeframe,
  opts?: { limit?: number; endTimeMs?: number },
): Promise<PatternChartData> {
  const res = await fetch(chartApiUrl(symbol, interval, opts));
  return res.json() as Promise<PatternChartData>;
}

async function fetchPatternChartFromClient(
  symbol: string,
  interval: ChartTimeframe,
  opts?: { limit?: number; endTimeMs?: number },
): Promise<PatternChartData> {
  const partial = opts?.endTimeMs != null && opts.endTimeMs > 0;
  const { candles, rawCount } = await fetchBinanceFuturesKlines(symbol, interval, {
    limit: opts?.limit,
    endTimeMs: opts?.endTimeMs,
  });
  if (!candles.length) {
    return {
      ok: false,
      symbol,
      interval,
      candles: [],
      markers: [],
      price_lines: [],
      bb: { upper: [], lower: [] },
      analysis: {},
      state: {} as PatternState,
      error: "K线数据为空",
    };
  }

  let meta: ChartMetaPayload = {};
  if (!partial) {
    meta = await fetchChartMeta(symbol, interval);
  }

  const built = buildChartFromCandles(
    candles,
    meta.state as unknown as Record<string, unknown> | undefined,
    { symbol: symbol.toUpperCase() },
  );
  const markers = built.markers;
  // 清算区图层已下线：不合并 meta 里的 liq 价线
  const metaLines = (meta.price_lines || []).filter(
    (l) => l.kind !== "liq_short" && l.kind !== "liq_long",
  );
  const price_lines = [
    ...built.price_lines,
    ...metaLines.filter(
      (l) => !built.price_lines.some((b) => b.kind === l.kind && b.price === l.price),
    ),
  ];
  const derivatives = meta.derivatives || meta.analysis?.derivatives;

  const last = candles[candles.length - 1];
  const ticker = meta.ticker || { last_price: last.close };

  return {
    ok: true,
    symbol: symbol.toUpperCase(),
    interval,
    partial,
    has_more: rawCount >= Math.min(opts?.limit ?? CHART_DEFAULT_LIMIT, 200),
    candles,
    markers,
    price_lines,
    bb: built.bb,
    vegas: built.vegas,
    ema: built.ema,
    macd: built.macd,
    oi: [],
    analysis: {
      ...built.analysis,
      ...(derivatives ? { derivatives } : {}),
      ...(meta.state
        ? {
            status: meta.state.status,
            status_label: meta.state.status_label,
            message: meta.state.message,
          }
        : {}),
    },
    state: (meta.state || {}) as PatternState,
    ticker,
    mcapTier: meta.mcapTier,
  };
}

/**
 * 拉取形态图表数据。
 * 默认：浏览器 → 币安 K 线 + 本地指标；状态/沙盒标记仍走本机轻量 API。
 * `VITE_CHART_KLINES_SOURCE=backend` 时整包走服务端（兼容内网无法直连币安）。
 * 左侧历史分页（带 endTimeMs）默认走服务端，避免浏览器直连币安失败后误判无更多。
 */
export async function fetchPatternChart(
  symbol: string,
  interval: ChartTimeframe,
  opts?: { limit?: number; endTimeMs?: number; forceBackend?: boolean },
): Promise<PatternChartData> {
  const wantBackend =
    opts?.forceBackend ||
    chartKlinesSource() === "backend" ||
    (opts?.endTimeMs != null && opts.endTimeMs > 0);
  if (wantBackend) {
    return fetchPatternChartFromBackend(symbol, interval, opts);
  }
  try {
    return await fetchPatternChartFromClient(symbol, interval, opts);
  } catch (err) {
    console.warn("[chart] 直连币安失败，回退服务端代拉", err);
    return fetchPatternChartFromBackend(symbol, interval, opts);
  }
}

/** 最早一根 K 线的 open_time（毫秒），用于向左分页。 */
export function oldestCandleOpenMs(candles: PatternCandle[]): number | null {
  if (!candles.length) return null;
  let minSec = candles[0].time;
  for (let i = 1; i < candles.length; i++) {
    if (candles[i].time < minSec) minSec = candles[i].time;
  }
  return minSec * 1000;
}
