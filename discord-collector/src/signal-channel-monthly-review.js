/**
 * 跟单 / Telegram 信号频道月度评估（30 天窗口，与 show/rank 本地镜像一致）。
 * 只从可核对的 history 行与 stat 汇总；不编造杠杆等缺失字段。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { loadBinanceCopySigBlogger } from "./binance-copy-sig-store.js";
import { loadCopyTradingSignalsLeads } from "./binance-copy-signals-config.js";
import { parseTradeTimeMs } from "./copy-lead-profile.js";
import { readTelegramChannelProfiles } from "./telegram-channel-profiles.js";
import { loadTelegramSigBlogger } from "./telegram-sig-store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SIGNAL_CHANNEL_REVIEWS_DIR = path.join(
  __dirname,
  "..",
  "data",
  "signal-channel-reviews",
);
export const REVIEW_RANGE_DAYS = 30;
export const REVIEW_SIG_RANGE = "30";

/** @param {unknown} row */
function rowR(row) {
  if (!row || typeof row !== "object") return null;
  const r = Number(/** @type {Record<string, unknown>} */ (row).r);
  if (Number.isFinite(r)) return r;
  const pnl = Number(
    /** @type {Record<string, unknown>} */ (row).pnl_pct ??
      /** @type {Record<string, unknown>} */ (row).pnl_pct_leveraged,
  );
  return Number.isFinite(pnl) ? pnl : null;
}

/** @param {unknown} row */
function isSettledTradeRow(row) {
  if (!row || typeof row !== "object") return false;
  const o = /** @type {Record<string, unknown>} */ (row);
  if (o.settled === true) return true;
  const outcome = String(o.outcome ?? o.status ?? "").toLowerCase();
  if (/take_profit|stop_loss|closed|win|loss|tp|sl/.test(outcome)) return true;
  if (outcome === "止盈" || outcome === "止损") return true;
  return false;
}

/** @param {unknown} row @param {number} [nowMs] */
function holdHoursFromRow(row, nowMs = Date.now()) {
  if (!row || typeof row !== "object") return null;
  const o = /** @type {Record<string, unknown>} */ (row);
  const openMs = parseTradeTimeMs(o.open_time ?? o.at, nowMs);
  const closeMs = parseTradeTimeMs(o.close_time ?? o.at, nowMs);
  if (!Number.isFinite(openMs) || !Number.isFinite(closeMs) || closeMs <= openMs) return null;
  return (closeMs - openMs) / 3_600_000;
}

/** @param {unknown} side */
function isLongSide(side) {
  const raw = String(side ?? "").toLowerCase();
  if (raw === "long" || raw === "1" || raw === "buy" || /多/.test(String(side ?? ""))) return true;
  if (raw === "short" || raw === "-1" || raw === "sell" || /空/.test(String(side ?? ""))) return false;
  return Number(side) > 0;
}

/**
 * @param {number[]} rs
 * @returns {{ maxDrawdownPct: number, curveEndPct: number }}
 */
export function equityCurveDrawdown(rs) {
  let peak = 0;
  let cum = 0;
  let maxDd = 0;
  for (const r of rs) {
    if (!Number.isFinite(r)) continue;
    cum += r;
    if (cum > peak) peak = cum;
    const dd = peak - cum;
    if (dd > maxDd) maxDd = dd;
  }
  return {
    maxDrawdownPct: Math.round(maxDd * 100) / 100,
    curveEndPct: Math.round(cum * 100) / 100,
  };
}

/**
 * @param {Array<Record<string, unknown>>} history
 */
export function analyzeChannelHistory(history, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const rows = Array.isArray(history) ? history.filter(isSettledTradeRow) : [];
  const rs = [];
  let wins = 0;
  let longN = 0;
  let shortN = 0;
  /** @type {Map<string, number>} */
  const symCount = new Map();
  let addonTrades = 0;
  const holdHours = [];

  for (const row of rows) {
    const r = rowR(row);
    if (r != null) {
      rs.push(r);
      if (r > 0) wins += 1;
    }
    const side = row.side ?? row.side_display;
    if (side != null) {
      if (isLongSide(side)) longN += 1;
      else shortN += 1;
    }
    const sym = String(row.symbol ?? row.coin ?? "").trim().toUpperCase();
    if (sym) symCount.set(sym, (symCount.get(sym) || 0) + 1);
    const legs = Number(row.merged_leg_count);
    if (Number.isFinite(legs) && legs > 1) addonTrades += 1;
    const h = holdHoursFromRow(row, nowMs);
    if (h != null) holdHours.push(h);
  }

  const n = rows.length;
  const winRate = n ? Math.round((wins / n) * 1000) / 10 : null;
  let sumWin = 0;
  let sumLoss = 0;
  for (const r of rs) {
    if (r > 0) sumWin += r;
    else if (r < 0) sumLoss += Math.abs(r);
  }
  const profitFactor =
    sumLoss > 0 ? Math.round((sumWin / sumLoss) * 100) / 100 : sumWin > 0 ? null : null;
  const expectancy = rs.length
    ? Math.round((rs.reduce((a, b) => a + b, 0) / rs.length) * 100) / 100
    : null;
  const { maxDrawdownPct, curveEndPct } = equityCurveDrawdown(rs);
  const avgHold =
    holdHours.length > 0
      ? Math.round((holdHours.reduce((a, b) => a + b, 0) / holdHours.length) * 10) / 10
      : null;

  const topSymbols = [...symCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([sym]) => sym.replace(/USDT$/i, ""));

  let bias = "均衡";
  const sideTotal = longN + shortN;
  if (sideTotal >= 5) {
    const longPct = longN / sideTotal;
    if (longPct >= 0.62) bias = "偏多";
    else if (longPct <= 0.38) bias = "偏空";
  }

  let style = "未知";
  if (avgHold != null) {
    if (avgHold <= 6) style = "超短线";
    else if (avgHold <= 24) style = "短线";
    else if (avgHold <= 72) style = "波段";
    else style = "中长线";
  }

  let addonHabit = "未知";
  if (n >= 5) {
    const ratio = addonTrades / n;
    if (ratio >= 0.25) addonHabit = "较常加仓";
    else if (ratio >= 0.08) addonHabit = "偶尔";
    else addonHabit = "少见";
  }

  let tailRisk = "样本不足";
  if (rs.length >= 10) {
    const losses = rs.filter((r) => r < 0).sort((a, b) => a - b);
    const worst = losses[0];
    const lossShare = losses.length / rs.length;
    if (worst != null && worst <= -8) tailRisk = "少量大亏损";
    else if (lossShare >= 0.55) tailRisk = "胜率偏低、回撤需盯";
    else tailRisk = "回撤相对分散";
  }

  return {
    sampleSize: n,
    winRatePct: winRate,
    profitFactor,
    maxDrawdownPct,
    cumulativePct: curveEndPct,
    expectancyPct: expectancy,
    avgHoldHours: avgHold,
    longShortBias: bias,
    tradingStyle: style,
    topSymbols,
    addonHabit: addonHabit,
    riskTail: tailRisk,
    wins,
    losses: n - wins,
  };
}

/**
 * @param {ReturnType<typeof analyzeChannelHistory>} m
 * @param {{ minSamples?: number }} [opts]
 */
export function compositeScoreFromMetrics(m, opts = {}) {
  const minSamples = opts.minSamples ?? 15;
  const n = m.sampleSize ?? 0;
  if (n < 5) {
    return { score: null, riskLevel: "未知", verdict: "样本过少", factors: [] };
  }

  let score = 50;
  const factors = [];

  const wr = m.winRatePct;
  if (wr != null) {
    const wrPts = Math.max(-15, Math.min(15, (wr - 50) * 0.45));
    score += wrPts;
    factors.push(`胜率 ${wr}% → ${wrPts >= 0 ? "+" : ""}${Math.round(wrPts)}`);
  }

  const pf = m.profitFactor;
  if (pf != null) {
    const pfPts = Math.max(-12, Math.min(12, (pf - 1.2) * 8));
    score += pfPts;
    factors.push(`盈利因子 ${pf} → ${pfPts >= 0 ? "+" : ""}${Math.round(pfPts)}`);
  } else if (n >= minSamples && (m.cumulativePct ?? 0) > 0) {
    score += 4;
    factors.push("累计为正（无亏损样本比）→ +4");
  }

  const dd = m.maxDrawdownPct ?? 0;
  const ddPts = Math.max(-20, Math.min(8, 8 - dd * 0.35));
  score += ddPts;
  factors.push(`最大回撤 ${dd}% → ${ddPts >= 0 ? "+" : ""}${Math.round(ddPts)}`);

  const exp = m.expectancyPct;
  if (exp != null) {
    const expPts = Math.max(-10, Math.min(10, exp * 2.5));
    score += expPts;
    factors.push(`单笔期望 ${exp}% → ${expPts >= 0 ? "+" : ""}${Math.round(expPts)}`);
  }

  if (n < minSamples) {
    score -= 8;
    factors.push(`样本 ${n}<${minSamples} → -8`);
  }

  score = Math.round(Math.max(0, Math.min(100, score)));

  let riskLevel = "中等";
  if (dd >= 25 || (exp != null && exp < -0.5)) riskLevel = "较高";
  else if (dd <= 12 && (pf == null || pf >= 1.3) && (exp == null || exp >= 0)) riskLevel = "较低";

  let verdict = "持续观察";
  if (score >= 72 && n >= minSamples) verdict = "可重点参考";
  else if (score < 45 || (exp != null && exp < -0.3)) verdict = "谨慎或降权";
  else if (n < minSamples) verdict = "持续观察（样本偏少）";

  return { score, riskLevel, verdict, factors };
}

/**
 * @param {ReturnType<typeof analyzeChannelHistory>} m
 * @param {{ score: number|null, verdict: string }} scoring
 */
export function systemAssessmentBullets(m, scoring) {
  /** @type {string[]} */
  const out = [];
  const pf = m.profitFactor;
  if (pf != null && pf >= 1.5) out.push("盈利结构较好");
  else if ((m.cumulativePct ?? 0) > 0 && m.sampleSize >= 10) out.push("窗口内累计收益为正");
  if ((m.maxDrawdownPct ?? 99) <= 15) out.push("回撤相对可控");
  else if ((m.maxDrawdownPct ?? 0) >= 25) out.push("回撤偏大，需控制跟单仓位");
  if (m.sampleSize >= 20) out.push("样本数量满足初步观察要求");
  else if (m.sampleSize >= 8) out.push("样本偏少，指标波动大");
  else out.push("样本过少，评分仅供参考");
  if (scoring.verdict.includes("谨慎")) out.push("综合评分偏低，建议降权或暂停自动跟");
  out.push("跟单延迟、滑点与手续费须单独验证（本报告不含实盘执行层）");
  return out.slice(0, 6);
}

/**
 * @returns {Promise<Array<{ kind: "copy"|"telegram", id: string, name: string, favorite?: boolean }>>}
 */
export async function listChannelsForMonthlyReview() {
  /** @type {Map<string, { kind: "copy"|"telegram", id: string, name: string, favorite?: boolean }>} */
  const map = new Map();

  for (const lead of loadCopyTradingSignalsLeads({ includeDisabled: false })) {
    const name = String(lead.name ?? "").trim();
    const id = String(lead.id ?? "").trim();
    if (!name) continue;
    map.set(`copy:${id}`, {
      kind: "copy",
      id,
      name,
      favorite: lead.favorite === true,
    });
  }

  const { channels } = readTelegramChannelProfiles();
  for (const ch of channels) {
    const key = `tg:${ch.chatId}`;
    if (!map.has(key)) {
      map.set(key, {
        kind: "telegram",
        id: ch.chatId,
        name: ch.name,
        favorite: ch.favorite === true,
      });
    }
  }

  return [...map.values()].sort((a, b) => {
    const af = a.favorite ? 1 : 0;
    const bf = b.favorite ? 1 : 0;
    if (bf !== af) return bf - af;
    return a.name.localeCompare(b.name, "zh-Hans");
  });
}

/**
 * @param {{ kind: string, name: string, id: string }} ch
 */
async function loadBloggerPayload(ch) {
  if (ch.kind === "telegram") {
    const raw = await loadTelegramSigBlogger(ch.name, REVIEW_SIG_RANGE);
    return raw?.data ?? raw;
  }
  const raw = await loadBinanceCopySigBlogger(ch.name, REVIEW_SIG_RANGE);
  return raw?.data ?? raw;
}

/**
 * @param {{ kind: string, id: string, name: string, favorite?: boolean }} ch
 * @param {unknown} payload
 * @param {{ nowMs?: number }} [opts]
 */
export function buildChannelReviewRow(ch, payload, opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const history = payload && typeof payload === "object" ? /** @type {Record<string, unknown>} */ (payload).history : null;
  const metrics = analyzeChannelHistory(history, { nowMs });
  const scoring = compositeScoreFromMetrics(metrics);
  const assessment = systemAssessmentBullets(metrics, scoring);
  const p = payload && typeof payload === "object" ? /** @type {Record<string, unknown>} */ (payload) : {};
  return {
    kind: ch.kind,
    id: ch.id,
    name: ch.name,
    favorite: ch.favorite === true,
    ...metrics,
    score: scoring.score,
    riskLevel: scoring.riskLevel,
    verdict: scoring.verdict,
    scoreFactors: scoring.factors,
    assessment,
    statMirror: p.stat ?? null,
    syncedAt: p.syncedAt ?? null,
  };
}

/**
 * 在线计算全体频道画像（不写盘）。
 * @param {{ period?: string, nowMs?: number }} [opts]
 */
export async function buildSignalChannelProfilesReport(opts = {}) {
  const nowMs = opts.nowMs ?? Date.now();
  const now = new Date(nowMs);
  const period =
    opts.period ?? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const channels = await listChannelsForMonthlyReview();
  /** @type {Array<Record<string, unknown>>} */
  const rows = [];
  for (const ch of channels) {
    const payload = await loadBloggerPayload(ch);
    rows.push(buildChannelReviewRow(ch, payload, { nowMs }));
  }
  return {
    version: 1,
    period,
    periodLabel: `${period}（近30天）`,
    range: REVIEW_SIG_RANGE,
    generatedAt: new Date(nowMs).toISOString(),
    channelCount: rows.length,
    source: "live",
    channels: rows,
  };
}

/**
 * @param {Record<string, unknown>|null} prev
 * @param {Record<string, unknown>} curr
 */
export function diffReviewSnapshots(prev, curr) {
  if (!prev?.channels || !curr?.channels) return { summary: "无上月快照，本次为基线。", perChannel: [] };
  /** @type {Map<string, Record<string, unknown>>} */
  const prevMap = new Map();
  for (const row of /** @type {Array<Record<string, unknown>>} */ (prev.channels)) {
    const k = `${row.kind}:${row.id}`;
    prevMap.set(k, row);
  }
  /** @type {Array<Record<string, unknown>>} */
  const perChannel = [];
  for (const row of /** @type {Array<Record<string, unknown>>} */ (curr.channels)) {
    const k = `${row.kind}:${row.id}`;
    const p = prevMap.get(k);
    if (!p) {
      perChannel.push({ name: row.name, note: "本月新纳入评估" });
      continue;
    }
    const deltas = [];
    const scoreD = Number(row.score) - Number(p.score);
    if (Number.isFinite(scoreD) && scoreD !== 0) {
      deltas.push(`评分 ${scoreD > 0 ? "+" : ""}${Math.round(scoreD)}`);
    }
    const wrD = Number(row.winRatePct) - Number(p.winRatePct);
    if (Number.isFinite(wrD) && Math.abs(wrD) >= 0.5) {
      deltas.push(`胜率 ${wrD > 0 ? "+" : ""}${Math.round(wrD * 10) / 10}pp`);
    }
    const cumD = Number(row.cumulativePct) - Number(p.cumulativePct);
    if (Number.isFinite(cumD) && Math.abs(cumD) >= 2) {
      deltas.push(`窗口累计 ${cumD > 0 ? "+" : ""}${Math.round(cumD * 10) / 10}%`);
    }
    if (row.riskLevel !== p.riskLevel) deltas.push(`风险 ${p.riskLevel}→${row.riskLevel}`);
    if (row.verdict !== p.verdict) deltas.push(`结论 ${p.verdict}→${row.verdict}`);
    if (deltas.length) perChannel.push({ name: row.name, deltas });
  }
  const summary =
    perChannel.length === 0
      ? "与上月相比整体变化不大。"
      : `${perChannel.length} 个频道指标有可见变化（见各频道「环比」）。`;
  return { summary, perChannel };
}

/**
 * @param {Record<string, unknown>} channelRow
 */
export function formatChannelReviewMarkdown(channelRow) {
  const name = String(channelRow.name ?? "");
  const score = channelRow.score != null ? `${channelRow.score} / 100` : "—";
  const lines = [
    `## ${name}`,
    ``,
    `**综合评分** ${score} · **风险** ${channelRow.riskLevel ?? "—"} · **系统结论** ${channelRow.verdict ?? "—"}`,
    ``,
    `| 指标 | 数值 |`,
    `| --- | --- |`,
    `| 30天胜率 | ${channelRow.winRatePct != null ? `${channelRow.winRatePct}%` : "—"} |`,
    `| 盈利因子 | ${channelRow.profitFactor ?? "—"} |`,
    `| 最大回撤 | ${channelRow.maxDrawdownPct != null ? `${channelRow.maxDrawdownPct}%` : "—"} |`,
    `| 单笔期望 | ${channelRow.expectancyPct != null ? `${channelRow.expectancyPct > 0 ? "+" : ""}${channelRow.expectancyPct}%` : "—"} |`,
    `| 平均持仓 | ${channelRow.avgHoldHours != null ? `${channelRow.avgHoldHours}小时` : "—"} |`,
    `| 样本笔数 | ${channelRow.sampleSize ?? "—"} |`,
    ``,
    `**交易行为**`,
    `- 多空偏好：${channelRow.longShortBias ?? "—"}`,
    `- 交易风格：${channelRow.tradingStyle ?? "—"}`,
    `- 主要币种：${Array.isArray(channelRow.topSymbols) && channelRow.topSymbols.length ? channelRow.topSymbols.join("、") : "—"}`,
    `- 加仓习惯：${channelRow.addonHabit ?? "—"}`,
    `- 风险特征：${channelRow.riskTail ?? "—"}`,
    ``,
    `**系统评估**`,
  ];
  const bullets = Array.isArray(channelRow.assessment) ? channelRow.assessment : [];
  for (const b of bullets) lines.push(`- ${b}`);
  const mom = channelRow.monthOverMonth;
  if (mom && String(mom).trim()) {
    lines.push(``, `**环比** ${mom}`);
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * @param {Record<string, unknown>} report
 */
export function formatFullReviewMarkdown(report) {
  const period = String(report.periodLabel ?? report.period ?? "");
  const lines = [
    `# 信号频道月度评估`,
    ``,
    `评估周期：${period}（近 ${REVIEW_RANGE_DAYS} 天，本地 eval / 带单镜像）`,
    `生成时间：${report.generatedAt ?? ""}`,
    ``,
    `## 总览`,
    report.monthOverMonthSummary ?? "",
    ``,
  ];
  for (const ch of /** @type {Array<Record<string, unknown>>} */ (report.channels ?? [])) {
    lines.push(formatChannelReviewMarkdown(ch));
  }
  return lines.join("\n");
}

/**
 * @param {{ period?: string, outDir?: string }} [opts]
 */
export async function runSignalChannelMonthlyReview(opts = {}) {
  const now = new Date();
  const period =
    opts.period ??
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const outDir = opts.outDir ?? SIGNAL_CHANNEL_REVIEWS_DIR;
  await fs.mkdir(path.join(outDir, "snapshots"), { recursive: true });
  await fs.mkdir(path.join(outDir, "reports"), { recursive: true });

  const live = await buildSignalChannelProfilesReport({
    period,
    nowMs: now.getTime(),
  });
  const rows = live.channels;

  const snapPath = path.join(outDir, "snapshots", `${period}.json`);
  let prev = null;
  try {
    const prevPeriod = previousCalendarMonth(period);
    prev = JSON.parse(await fs.readFile(path.join(outDir, "snapshots", `${prevPeriod}.json`), "utf8"));
  } catch {
  }
  if (!prev) {
    try {
      prev = JSON.parse(await fs.readFile(path.join(outDir, "latest.json"), "utf8"));
      if (prev?.period === period) prev = null;
    } catch {
    }
  }

  const diff = diffReviewSnapshots(prev, { channels: rows, period });
  /** @type {Map<string, string>} */
  const momByName = new Map();
  for (const item of diff.perChannel) {
    if (item.deltas) momByName.set(String(item.name), item.deltas.join("；"));
    else if (item.note) momByName.set(String(item.name), item.note);
  }
  for (const row of rows) {
    const mom = momByName.get(String(row.name));
    if (mom) row.monthOverMonth = mom;
  }

  const report = {
    version: 1,
    period,
    periodLabel: `${period}（近30天）`,
    range: REVIEW_SIG_RANGE,
    generatedAt: now.toISOString(),
    channelCount: rows.length,
    monthOverMonthSummary: diff.summary,
    channels: rows,
  };

  await fs.writeFile(snapPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  await fs.writeFile(path.join(outDir, "latest.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  const md = formatFullReviewMarkdown(report);
  await fs.writeFile(path.join(outDir, "reports", `${period}.md`), md, "utf8");
  await fs.writeFile(path.join(outDir, "latest.md"), md, "utf8");

  return { report, paths: { snapPath, mdPath: path.join(outDir, "reports", `${period}.md`) } };
}

/** @param {string} period YYYY-MM */
function previousCalendarMonth(period) {
  const [y, m] = period.split("-").map(Number);
  const d = new Date(y, m - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}