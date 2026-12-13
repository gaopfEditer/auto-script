/**
 * 币安带单员画像：仅从 operate 卡片、round_trip_summary、config.leads 可核对字段汇总。
 * 不编造数据；窗口与 Operate range 一致（无 last_180d）。
 */
import {
  augmentCopyRankRowFromLeadRow,
  augmentCopyStatFromLeadRow,
  floorCopyStatWith30dLeadRow,
} from "./binance-copy-stat-augment.js";
import { CARD_ARCHIVE_TZ, shanghaiYmdFromMs } from "./card-archive-mysql-time.js";
import {
  openNotionalUsdtFromCard,
  priorCalendarMonthBoundsMs,
  roundOpenNotionalU,
} from "./binance-copy-open-notional.js";
import { leadIdFromCard } from "./binance-copy-sig-range.js";

/** @type {readonly string[]} */
export const COPY_LEAD_SCALE_KEYS = Object.freeze([
  "aum",
  "AUM",
  "equity",
  "wallet_balance",
  "walletBalance",
  "leader_equity",
  "leaderEquity",
  "copy_amount",
  "copyAmount",
  "margin_u",
  "marginU",
  "position_value",
  "positionValue",
  "notional_u",
  "notionalU",
  "scale",
  "total_equity",
  "totalEquity",
]);

/** @type {Record<string, string>} */
export const COPY_API_RANGE_BY_SIG_RANGE = Object.freeze({
  7: "last_7d",
  30: "last_30d",
  180: "last_180d",
  all: "local_all",
});

/** @type {Record<string, string>} */
export const COPY_WINDOW_LABEL_BY_SIG_RANGE = Object.freeze({
  7: "近 7 天",
  30: "近 30 天",
  180: "近半年（180 天）",
  all: "全部（本地已同步数据）",
});

/** Operate 卡片常见墙钟标签时区（与 cards.db / Console 一致） */
export const COPY_TRADE_TIME_TZ = CARD_ARCHIVE_TZ;

/**
 * `MM-DD, HH:mm:ss` 或 `MM-DD HH:mm:ss`（上海墙钟；年份按当前上海日推断，超前 >2 天则用上一年）。
 * @param {unknown} raw
 * @param {number} [nowMs]
 */
export function parseCopyTradeTimeLabelMs(raw, nowMs = Date.now()) {
  const s = String(raw ?? "").trim();
  const m = s.match(/^(\d{1,2})-(\d{1,2})\s*,?\s*(\d{1,2}):(\d{2}):(\d{2})$/);
  if (!m) return NaN;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return NaN;
  let year = Number(shanghaiYmdFromMs(nowMs).slice(0, 4));
  const pad = (n) => String(n).padStart(2, "0");
  let iso = `${year}-${pad(month)}-${pad(day)}T${pad(Number(m[3]))}:${m[4]}:${m[5]}+08:00`;
  let ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return NaN;
  if (ms > nowMs + 2 * 86_400_000) {
    year -= 1;
    iso = `${year}-${pad(month)}-${pad(day)}T${pad(Number(m[3]))}:${m[4]}:${m[5]}+08:00`;
    ms = Date.parse(iso);
  }
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * @param {unknown} raw
 * @param {number} [nowMs]
 */
export function parseTradeTimeMs(raw, nowMs = Date.now()) {
  if (raw == null || raw === "") return NaN;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 0 && raw < 1e12 ? raw * 1000 : raw;
  }
  const s = String(raw).trim();
  if (/^\d{10,}$/.test(s)) {
    const n = Number(s);
    return n < 1e12 ? n * 1000 : n;
  }
  const labelMs = parseCopyTradeTimeLabelMs(s, nowMs);
  if (Number.isFinite(labelMs)) return labelMs;
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : NaN;
}

/**
 * @param {Record<string, unknown>|null|undefined} lead
 * @param {Record<string, unknown>|null|undefined} byLeadRow
 */
export function pickCopyLeadScaleField(lead, byLeadRow) {
  /** @type {Array<{ key: string, source: string, obj: Record<string, unknown> }>} */
  const sources = [];
  if (lead && typeof lead === "object") sources.push({ key: "config.leads", source: "operate config", obj: lead });
  if (byLeadRow && typeof byLeadRow === "object") {
    sources.push({ key: "round_trip_summary", source: "round_trip_summary.by_lead", obj: byLeadRow });
  }
  for (const src of sources) {
    for (const k of COPY_LEAD_SCALE_KEYS) {
      const v = src.obj[k];
      if (v != null && v !== "" && Number.isFinite(Number(v))) {
        return {
          value: Number(v),
          field: k,
          source: src.source,
          label: "资产/规模",
        };
      }
    }
    for (const [k, v] of Object.entries(src.obj)) {
      if (v == null || v === "" || !Number.isFinite(Number(v))) continue;
      if (/aum|equity|wallet|margin|notional|scale/i.test(k)) {
        return {
          value: Number(v),
          field: k,
          source: src.source,
          label: "资产/规模",
        };
      }
    }
  }
  return null;
}

/**
 * @param {unknown} side
 */
function isLongSide(side) {
  const raw = String(side ?? "").toLowerCase();
  if (raw === "long" || raw === "1" || raw === "buy" || /多/.test(String(side ?? ""))) return true;
  if (raw === "short" || raw === "-1" || raw === "sell" || /空/.test(String(side ?? ""))) return false;
  return Number(side) > 0;
}

/**
 * @param {Record<string, unknown>} card
 */
function notionalUFromCard(card) {
  const usdt = openNotionalUsdtFromCard(card);
  return usdt != null ? roundOpenNotionalU(usdt) : null;
}

/**
 * @param {Record<string, unknown>} card
 */
function holdHoursFromCard(card) {
  const sig = card?.signal && typeof card.signal === "object" ? card.signal : {};
  const legs = sig.copy_round_legs && typeof sig.copy_round_legs === "object" ? sig.copy_round_legs : {};
  const st =
    sig.copy_settlement && typeof sig.copy_settlement === "object" ? sig.copy_settlement : {};
  const openMs = parseTradeTimeMs(
    legs.open_time ?? st.open_time ?? card.created_at ?? card.display_time,
  );
  const closeMs = parseTradeTimeMs(
    legs.close_time ?? st.close_time ?? st.settled_at ?? legs.close_at,
  );
  if (!Number.isFinite(openMs) || !Number.isFinite(closeMs) || closeMs <= openMs) return null;
  return (closeMs - openMs) / 3_600_000;
}

/** @param {string} tip1 */
export function truncateCopyLeadTip(tip1, maxLen = 80) {
  const t = String(tip1 ?? "").trim();
  if (!t) return null;
  if (t.length <= maxLen) return t;
  return `${t.slice(0, Math.max(1, maxLen - 1))}…`;
}

/** @param {string} tip1 */
export function extractScaleHintFromTip1(tip1) {
  const t = String(tip1 ?? "").trim();
  if (!t || !/(资金|本金|杠杆|滚仓|AUM|aum)/i.test(t)) return null;
  const parts = t.split(/[。；\n]/).map((s) => s.trim()).filter(Boolean);
  for (const part of parts) {
    if (/(资金|本金|杠杆|滚仓|AUM|aum)/i.test(part)) {
      const hint = part.length > 56 ? `${part.slice(0, 55)}…` : part;
      return hint;
    }
  }
  return null;
}

/**
 * 规则模板生成带单员可读画像（不调用 LLM）。
 * @param {{
 *   sigRange?: string,
 *   windowLabel?: string,
 *   winRate?: number|null,
 *   settledTrips?: number,
 *   tradeFrequency?: { per_day?: number, per_week?: number, basis_days?: number|null },
 *   performance?: { sum_r?: number, avg_r?: number|null, sum_net_u_5?: number|null, wins?: number, losses?: number },
 *   style?: { long_short_ratio?: string, avg_hold_hours?: number|null, long_count?: number, short_count?: number },
 *   scale?: { value?: number, label?: string }|null,
 *   tip1?: string|null,
 * }} input
 */
export function buildCopyLeadPortrait(input) {
  const sigRange = String(input.sigRange ?? "30");
  const windowShort =
    sigRange === "7"
      ? "近7天"
      : sigRange === "30"
        ? "近30天"
        : sigRange === "180"
          ? "近半年"
          : sigRange === "all"
            ? "全部"
            : String(input.windowLabel ?? "近30天").replace(/\s/g, "");

  const settled = Number(input.settledTrips ?? 0) || 0;
  const wr = input.winRate;
  const clauses = [];

  if (wr != null && Number.isFinite(Number(wr)) && settled > 0) {
    clauses.push(`${windowShort}胜率 ${wr}%（${settled} 回合）`);
  } else if (settled > 0) {
    clauses.push(`${windowShort}已结算 ${settled} 回合，胜率暂无`);
  } else {
    clauses.push(`${windowShort}窗口内暂无已结算回合`);
  }

  const freq = input.tradeFrequency;
  const perDay = freq?.per_day != null ? Number(freq.per_day) : 0;
  const perWeek = freq?.per_week != null ? Number(freq.per_week) : 0;
  if (perDay > 0) {
    clauses.push(`约 ${perDay} 单/天、${perWeek} 单/周`);
  }

  const perf = input.performance ?? {};
  const sumR = Number(perf.sum_r);
  const avgR = perf.avg_r;
  if (Number.isFinite(sumR) && settled > 0) {
    const sign = sumR > 0 ? "+" : "";
    let rClause = `累计 ${sign}${sumR}R`;
    if (avgR != null && Number.isFinite(Number(avgR))) rClause += `（均 ${avgR}R）`;
    clauses.push(rClause);
  }
  if (perf.sum_net_u_5 != null && Number.isFinite(Number(perf.sum_net_u_5))) {
    const nu = Number(perf.sum_net_u_5);
    const sign = nu > 0 ? "+" : "";
    clauses.push(`净 U（5x）${sign}${nu}U`);
  }

  const scale = input.scale;
  const hasConfigScale =
    scale?.value != null &&
    Number.isFinite(Number(scale.value)) &&
    scale?.source !== "cards.open_notional_usdt 均值" &&
    scale?.field !== "open_notional_usdt";
  if (hasConfigScale) {
    const v = Math.round(Number(scale.value) * 10) / 10;
    clauses.push(`资产规模约 ${v >= 10000 ? Math.round(v) : v} U`);
  } else if (scale?.value != null && scale?.field === "open_notional_usdt") {
    clauses.push(`开仓名义均值约 ${Math.round(Number(scale.value) * 10) / 10} USDT（非带单总 AUM）`);
  } else {
    let scaleClause = "配置未提供带单资产规模";
    const hint = extractScaleHintFromTip1(input.tip1 ?? "");
    if (hint) scaleClause += `；备注提及：${hint}`;
    clauses.push(scaleClause);
  }

  const style = input.style ?? {};
  const lc = Number(style.long_count ?? 0);
  const sc = Number(style.short_count ?? 0);
  const ratio = String(style.long_short_ratio ?? "–");
  if (lc + sc > 0 && ratio !== "–") {
    let styleClause = `多空 ${ratio}`;
    if (style.avg_hold_hours != null && Number.isFinite(Number(style.avg_hold_hours))) {
      styleClause += `，均持仓 ${style.avg_hold_hours}h`;
    }
    clauses.push(styleClause);
  } else if (style.avg_hold_hours != null && Number.isFinite(Number(style.avg_hold_hours))) {
    clauses.push(`均持仓 ${style.avg_hold_hours}h`);
  }

  const w = Number(perf.wins ?? 0);
  const l = Number(perf.losses ?? 0);
  if (w + l > 0 && settled > 0) {
    clauses.push(`盈 ${w} · 亏 ${l}`);
  }

  const tipNote = truncateCopyLeadTip(input.tip1 ?? "", 80);
  if (tipNote) clauses.push(`备注：${tipNote}`);

  return clauses.join("；") + "。";
}

/**
 * @param {{
 *   name: string,
 *   sigRange?: string,
 *   cards?: unknown[],
 *   history?: Array<Record<string, unknown>>,
 *   open?: Array<Record<string, unknown>>,
 *   stat?: Record<string, unknown>|null,
 *   leadRow?: Record<string, unknown>|null,
 *   leadConfig?: Record<string, unknown>|null,
 *   syncedAt?: string,
 *   window?: Record<string, unknown>|null,
 *   allCardsPool?: unknown[],
 *   bloggerLeadId?: string,
 * }} input
 */
export function buildCopyLeadProfile(input) {
  const sigRange = String(input.sigRange ?? "30");
  const apiRange = COPY_API_RANGE_BY_SIG_RANGE[sigRange] || "last_30d";
  const windowLabel = COPY_WINDOW_LABEL_BY_SIG_RANGE[sigRange] || "近 30 天";
  const windowOverride =
    input.window && typeof input.window === "object" ? /** @type {Record<string, unknown>} */ (input.window) : null;

  const history = Array.isArray(input.history) ? input.history : [];
  const open = Array.isArray(input.open) ? input.open : [];
  const stat = input.stat && typeof input.stat === "object" ? input.stat : {};
  const leadRow = input.leadRow && typeof input.leadRow === "object" ? input.leadRow : null;
  const leadConfig =
    input.leadConfig && typeof input.leadConfig === "object" ? input.leadConfig : null;

  const allTimes = [];
  for (const h of [...history, ...open]) {
    const ms = parseTradeTimeMs(h.open_time ?? h.at ?? h.entry_time);
    if (Number.isFinite(ms)) allTimes.push(ms);
  }
  for (const c of input.cards || []) {
    if (!c || typeof c !== "object") continue;
    const ms = parseTradeTimeMs(
      /** @type {Record<string, unknown>} */ (c).created_at ??
        /** @type {Record<string, unknown>} */ (c).display_time,
    );
    if (Number.isFinite(ms)) allTimes.push(ms);
  }

  let coverageFrom =
    windowOverride?.coverage_from != null ? String(windowOverride.coverage_from) : null;
  let coverageTo = windowOverride?.coverage_to != null ? String(windowOverride.coverage_to) : null;
  let coverageDays =
    windowOverride?.coverage_days != null ? Number(windowOverride.coverage_days) : null;
  if ((!coverageFrom || !coverageTo) && allTimes.length) {
    const min = Math.min(...allTimes);
    const max = Math.max(...allTimes);
    coverageFrom = new Date(min).toISOString();
    coverageTo = new Date(max).toISOString();
    coverageDays = Math.max(1, Math.round((max - min) / 86_400_000) + 1);
  }

  const cardSettledCount = history.filter((h) => h.status === "done" || h.settled === true).length || history.length;
  const statCountRaw = stat.count != null ? Number(stat.count) : NaN;
  let augmentedStats = null;
  if (leadRow) {
    augmentedStats = augmentCopyStatFromLeadRow(sigRange, {
      count: cardSettledCount,
      wins: Number(stat.wins) || 0,
      losses: Number(stat.losses) || 0,
      sumR: history.reduce((s, h) => s + (Number(h.r) || 0), 0),
      sumU: null,
      winRate:
        stat.win_rate != null && Number.isFinite(Number(stat.win_rate)) ? Number(stat.win_rate) : 0,
    }, leadRow);
    const leadRow30 =
      input.leadRow30 && typeof input.leadRow30 === "object" ? input.leadRow30 : null;
    if (sigRange === "all" && leadRow30) {
      augmentedStats = floorCopyStatWith30dLeadRow(augmentedStats, leadRow30);
    }
  }
  const settledCount = Number.isFinite(statCountRaw)
    ? statCountRaw
    : augmentedStats
      ? augmentedStats.count
      : cardSettledCount;
  const useLeadAugment = Boolean(augmentedStats && augmentedStats.count > cardSettledCount);

  const hasSettled = settledCount > 0;
  const winRate =
    useLeadAugment && augmentedStats
      ? augmentedStats.winRate
      : stat.win_rate != null && Number.isFinite(Number(stat.win_rate)) && hasSettled
        ? Number(stat.win_rate)
        : null;

  const sumR =
    useLeadAugment && augmentedStats
      ? augmentedStats.sumR
      : history.reduce((s, h) => s + (Number(h.r) || 0), 0);
  const avgR = settledCount > 0 ? Math.round((sumR / settledCount) * 1000) / 1000 : null;

  let longCount = 0;
  let shortCount = 0;
  for (const h of history) {
    if (isLongSide(h.side)) longCount += 1;
    else shortCount += 1;
  }

  /** @type {number[]} */
  const notionals = [];
  /** @type {number[]} */
  const holdHours = [];
  for (const c of input.cards || []) {
    if (!c || typeof c !== "object") continue;
    const nu = notionalUFromCard(/** @type {Record<string, unknown>} */ (c));
    if (nu != null) notionals.push(nu);
    const hh = holdHoursFromCard(/** @type {Record<string, unknown>} */ (c));
    if (hh != null) holdHours.push(hh);
  }

  const signalCount = (input.cards || []).length || history.length + open.length;
  const spanDays = coverageDays ?? (sigRange === "7" ? 7 : sigRange === "30" ? 30 : 30);
  const freqPerDay = signalCount > 0 ? Math.round((signalCount / Math.max(1, spanDays)) * 100) / 100 : 0;
  const freqPerWeek = Math.round(freqPerDay * 7 * 100) / 100;

  const scale = pickCopyLeadScaleField(leadConfig, leadRow);
  let avgNotional = null;
  let typicalNotional = null;
  if (notionals.length) {
    avgNotional = Math.round((notionals.reduce((a, b) => a + b, 0) / notionals.length) * 10) / 10;
    const sorted = [...notionals].sort((a, b) => a - b);
    typicalNotional = sorted[Math.floor(sorted.length / 2)];
  }

  const pool = Array.isArray(input.allCardsPool) ? input.allCardsPool : input.cards || [];
  const leadId = String(input.bloggerLeadId ?? "").trim();
  const belongs = (card) => {
    if (!leadId) return true;
    return leadIdFromCard(card) === leadId;
  };
  const { startMs, endMs } = priorCalendarMonthBoundsMs();
  /** @type {number[]} */
  const priorVals = [];
  for (const c of pool) {
    if (!c || typeof c !== "object") continue;
    if (!belongs(c)) continue;
    const card = /** @type {Record<string, unknown>} */ (c);
    const sig = card.signal && typeof card.signal === "object" ? card.signal : {};
    const st =
      sig.copy_settlement && typeof sig.copy_settlement === "object" ? sig.copy_settlement : {};
    const legs =
      sig.copy_round_legs && typeof sig.copy_round_legs === "object" ? sig.copy_round_legs : {};
    const ms = parseTradeTimeMs(
      legs.open_time ?? st.open_time ?? card.created_at ?? card.display_time,
    );
    if (!Number.isFinite(ms) || ms < startMs || ms >= endMs) continue;
    const nu = notionalUFromCard(card);
    if (nu != null && nu > 0) priorVals.push(nu);
  }
  const priorMonth = {
    mean:
      priorVals.length > 0
        ? roundOpenNotionalU(priorVals.reduce((a, b) => a + b, 0) / priorVals.length)
        : null,
    sampleSize: priorVals.length,
  };
  const defaultMeanU =
    priorMonth.mean != null && priorMonth.sampleSize >= 1
      ? priorMonth.mean
      : avgNotional;
  const defaultMeanSample = priorMonth.sampleSize > 0 ? priorMonth.sampleSize : notionals.length;

  const scaleDisplay =
    scale ??
    (avgNotional != null
      ? {
          value: avgNotional,
          field: "open_notional_usdt",
          source: "cards.open_notional_usdt 均值",
          label: "开仓名义（USDT）",
        }
      : null);

  const plU =
    useLeadAugment && leadRow?.sum_net_u != null && Number.isFinite(Number(leadRow.sum_net_u))
      ? Number(leadRow.sum_net_u)
      : null;

  const avgHoldHours =
    holdHours.length > 0
      ? Math.round((holdHours.reduce((a, b) => a + b, 0) / holdHours.length) * 10) / 10
      : null;

  let wins = Number(stat.wins) || 0;
  let losses = Number(stat.losses) || 0;
  if (useLeadAugment && leadRow) {
    const lw = leadRow.wins ?? leadRow.win_count;
    const ll = leadRow.losses ?? leadRow.loss_count;
    if (lw != null && Number.isFinite(Number(lw))) wins = Number(lw);
    if (ll != null && Number.isFinite(Number(ll))) losses = Number(ll);
    if (wins + losses === 0 && settledCount > 0 && winRate != null && Number.isFinite(Number(winRate))) {
      wins = Math.round((settledCount * Number(winRate)) / 100);
      wins = Math.min(wins, settledCount);
      losses = Math.max(0, settledCount - wins);
    }
  }

  const tip1Raw =
    leadConfig?.tip1 != null && String(leadConfig.tip1).trim()
      ? String(leadConfig.tip1).trim()
      : null;
  const urlRaw =
    leadConfig?.url != null && String(leadConfig.url).trim() ? String(leadConfig.url).trim() : null;

  const portraitDraft = {
    name: input.name,
    sigSource: "binance_copy",
    window: {
      sig_range: sigRange,
      api_range: apiRange,
      label: windowOverride?.label ? String(windowOverride.label) : windowLabel,
    },
    win_rate_pct: winRate,
    settled_trips: settledCount,
    trade_frequency: {
      per_day: freqPerDay,
      per_week: freqPerWeek,
      basis_days: coverageDays ?? spanDays,
    },
    performance: {
      sum_r: Math.round(sumR * 100) / 100,
      avg_r: avgR,
      sum_net_u_5: plU != null ? Math.round(plU * 10) / 10 : null,
      wins,
      losses,
    },
    style: {
      long_short_ratio:
        shortCount > 0
          ? `${longCount}:${shortCount}`
          : longCount > 0
            ? `${longCount}:0`
            : "–",
      avg_hold_hours: avgHoldHours,
      long_count: longCount,
      short_count: shortCount,
    },
    scale: scaleDisplay,
    tip1: tip1Raw,
    url: urlRaw,
  };

  const portraitText = buildCopyLeadPortrait({
    sigRange,
    windowLabel: portraitDraft.window.label,
    winRate,
    settledTrips: settledCount,
    tradeFrequency: portraitDraft.trade_frequency,
    performance: portraitDraft.performance,
    style: portraitDraft.style,
    scale: scaleDisplay,
    tip1: tip1Raw,
  });

  return {
    name: input.name,
    sigSource: "binance_copy",
    window: {
      sig_range: sigRange,
      api_range: apiRange,
      label: windowOverride?.label ? String(windowOverride.label) : windowLabel,
      local_all: sigRange === "all",
      coverage_from: coverageFrom,
      coverage_to: coverageTo,
      coverage_days: coverageDays,
      api_note: windowOverride?.api_note ? String(windowOverride.api_note) : null,
      synced_at: input.syncedAt || null,
    },
    scale: scaleDisplay,
    win_rate_pct: winRate,
    win_rate_label: winRate == null ? "暂无（窗口内无已结算回合）" : `${winRate}%`,
    settled_trips: settledCount,
    open_positions: open.length,
    signal_count: signalCount,
    trade_frequency: {
      trips_settled: settledCount,
      signals_in_window: signalCount,
      per_day: freqPerDay,
      per_week: freqPerWeek,
      basis_days: coverageDays ?? spanDays,
    },
    performance: {
      sum_r: Math.round(sumR * 100) / 100,
      avg_r: avgR,
      sum_net_u_5: plU != null ? Math.round(plU * 10) / 10 : null,
      wins,
      losses,
    },
    tip1: tip1Raw,
    url: urlRaw,
    portrait: portraitText,
    summary: portraitText,
    style: {
      long_count: longCount,
      short_count: shortCount,
      long_short_ratio:
        shortCount > 0
          ? `${longCount}:${shortCount}`
          : longCount > 0
            ? `${longCount}:0`
            : "–",
      avg_hold_hours: avgHoldHours,
      avg_open_notional_u: defaultMeanU,
      typical_open_notional_u: typicalNotional,
      notional_sample_size: defaultMeanSample,
      window_avg_open_notional_u: avgNotional,
      window_notional_sample_size: notionals.length,
      prior_month_avg_open_notional_u: priorMonth.mean,
      prior_month_notional_sample_size: priorMonth.sampleSize,
    },
    sources: {
      cards: "GET /api/signals/cards?source_mode=binance_copy_trading",
      summary: "GET /api/signals/binance-copy/config → round_trip_summary.by_lead",
      leads: "GET /api/signals/binance-copy/config → config.leads",
    },
  };
}

/**
 * @param {Array<Record<string, unknown>>} list
 * @param {Array<Record<string, unknown>>} enabledLeads
 * @param {Record<string, Record<string, unknown>>} byLead
 * @param {Record<string, string>} idToName
 */
/**
 * @param {Record<string, unknown>} row
 * @param {Array<Record<string, unknown>>} enabledLeads
 * @param {Record<string, string>} idToName
 */
function resolveCopyLeadIdFromRankRow(row, enabledLeads, idToName) {
  const explicit = String(row.leadId ?? "").trim();
  if (explicit) return explicit;
  const name = String(row.name ?? "").trim();
  if (!name) return "";
  for (const lead of enabledLeads || []) {
    if (String(lead?.name ?? "").trim() === name) return String(lead.id ?? "").trim();
  }
  for (const [id, n] of Object.entries(idToName || {})) {
    if (String(n).trim() === name) return String(id).trim();
  }
  return "";
}

export function mergeEnabledCopyLeadsIntoRankList(list, enabledLeads, byLead, idToName, opts = {}) {
  const sigRange = String(opts.sigRange ?? "30");
  const minRankCount = 3;
  /** @type {Record<string, Record<string, unknown>>} */
  const byLead30 =
    opts.byLead30 && typeof opts.byLead30 === "object"
      ? /** @type {Record<string, Record<string, unknown>>} */ (opts.byLead30)
      : sigRange === "all" && byLead && typeof byLead === "object"
        ? /** @type {Record<string, Record<string, unknown>>} */ (byLead)
        : {};
  const skip30dStampOn7d =
    sigRange === "7" && opts.byLeadFetchAborted === true && !Object.keys(byLead || {}).length;

  /** @type {Array<Record<string, unknown>>} */
  const out = (Array.isArray(list) ? list : []).map((row) => {
    const lid = resolveCopyLeadIdFromRankRow(row, enabledLeads, idToName);
    if (!lid) return row;
    const lr = byLead?.[lid];
    if (sigRange === "7" && skip30dStampOn7d) return row;
    return augmentCopyRankRowFromLeadRow(sigRange, row, lr ?? null, {
      byLead30: byLead30[lid] ?? null,
      minRankCount,
    });
  });

  const names = new Set(out.map((r) => String(r.name ?? "").trim()).filter(Boolean));
  const leadIds = new Set(
    out.map((r) => String(r.leadId ?? "").trim()).filter(Boolean),
  );
  for (const lead of enabledLeads || []) {
    if (lead?.enabled === false) continue;
    const lid = String(lead.id ?? "").trim();
    if (!lid) continue;
    const name = String(lead.name ?? idToName[lid] ?? "").trim() || lid;
    if (leadIds.has(lid)) continue;
    if (names.has(name)) continue;
    const lr = byLead?.[lid];
    const stub = {
      name,
      sigSource: "binance_copy",
      sourceTag: "实时带单",
      leadId: lid,
      count: 0,
      win_rate: null,
      r: 0,
      pl: "–",
      ranked: false,
    };
    const merged = augmentCopyRankRowFromLeadRow(
      sigRange,
      stub,
      sigRange === "7" && skip30dStampOn7d ? null : lr ?? null,
      { byLead30: byLead30[lid] ?? null, minRankCount },
    );
    out.push(merged);
    names.add(name);
    leadIds.add(lid);
  }
  return out;
}

/**
 * @param {unknown} lead
 */
export function sanitizeCopyLeadConfig(lead) {
  if (!lead || typeof lead !== "object") return null;
  const o = /** @type {Record<string, unknown>} */ (lead);
  /** @type {Record<string, unknown>} */
  const out = {
    id: o.id,
    name: o.name,
    enabled: o.enabled !== false,
  };
  for (const k of COPY_LEAD_SCALE_KEYS) {
    if (o[k] != null) out[k] = o[k];
  }
  for (const [k, v] of Object.entries(o)) {
    if (out[k] != null) continue;
    if (/aum|equity|wallet|margin|notional|scale/i.test(k) && v != null) out[k] = v;
  }
  if (o.tip1 != null && String(o.tip1).trim()) out.tip1 = String(o.tip1).trim();
  if (o.url != null && String(o.url).trim()) out.url = String(o.url).trim();
  return out;
}