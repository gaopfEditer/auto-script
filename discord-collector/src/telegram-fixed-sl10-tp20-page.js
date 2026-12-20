/**
 * /show/rank：除「核動力鈔級玩家」外的 Telegram 频道，临时改按固定 止损 10% / 止盈 20% 核算。
 *
 * 交易集合沿用页面原有的回填明细行（同一批单子、同一开仓价与开仓时间），只替换结算规则：
 *   多：止损 = 开仓价 ×0.90，止盈 = 开仓价 ×1.20；空：止损 = 开仓价 ×1.10，止盈 = 开仓价 ×0.80。
 *   单档止盈，全仓一次平掉；不再使用默认 5% 止损与 5/8/12% 分批止盈。
 *   用 1m K 线从开仓走到现在；同一根 K 线同时触及止盈与止损时按止损计（保守）。
 *   开仓后超过 TELEGRAM_SHOW_RANK_MAX_HOLD_HOURS（默认 48h）仍未触及 → 按该时刻 1m 末价强制结案（与卡片 eval 待结算一致）。
 *   未超时的单子仍未触及则记未结束。
 *   不含杠杆，收益为 1x 价格涨跌幅 %。
 * MFE/MAE：开仓到该笔平仓（未结束则到最新 K 线）之间 1m K 线的最大有利 / 最大不利波动 %。
 * 「核動力鈔級玩家」不在此处处理，仍按频道止盈止损（telegram-channel-tpsl-page.js）。
 * K 线只读本地缓存 data/telegram-sig/fixed-sl10-tp20/_kline_cache，不在页面请求里联网。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isChannelTpslPageChat, isChannelTpslPageName } from "./telegram-channel-tpsl-page.js";
import {
  findTelegramChannelProfileByBloggerName,
  normalizeTelegramChatIdKey,
} from "./telegram-channel-profiles.js";
import {
  enrichBloggerPayloadForClient,
  rowDisplayYieldPct,
} from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import {
  isTelegramShowRankHoldExpired,
  telegramShowRankMaxHoldMs,
  telegramShowRankPathEndMs,
} from "./telegram-show-rank-hold.js";
import {
  PATH_MFE_MAE_BASIS,
  aggregateKlinesToBarMs,
  pathFirstTouchFromKlines,
} from "./path-mfe-mae-first.js";

/** @param {unknown[]} history */
export function fixedSl10HistoryNeedsPathRebuild(history) {
  if (!Array.isArray(history) || !history.length) return true;
  const sl10 = history.filter((r) => r && typeof r === "object" && r.settle_method === SETTLE_METHOD);
  if (!sl10.length) return true;
  return sl10.some((r) => {
    if (r.path_mfe_mae_basis !== PATH_MFE_MAE_BASIS) return true;
    if (r.mfe_pct != null && !Object.prototype.hasOwnProperty.call(r, "mfe_before_mae")) {
      return true;
    }
    return false;
  });
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KLINE_DIR = path.join(__dirname, "..", "data", "telegram-sig", "fixed-sl10-tp20", "_kline_cache");

export const FIXED_SL_PCT = 10;
export const FIXED_TP_PCT = 20;
const SETTLE_METHOD = "fixed_sl10_tp20";
const ENTRY_MISMATCH_TOL = 0.05;
const SETTLE_LABEL = "固定止损10%/止盈20%";

const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

/** @type {Map<string, { mtime: number, rows: number[][] }> } */
const klineMemo = new Map();

function loadKlines(symbol) {
  const sym = String(symbol ?? "").trim().replace(/USDT$/i, "").toUpperCase();
  if (!sym) return [];
  const f = path.join(KLINE_DIR, `${sym}.json`);
  let st;
  try {
    st = fs.statSync(f);
  } catch {
    return [];
  }
  const hit = klineMemo.get(sym);
  if (hit && hit.mtime === st.mtimeMs) return hit.rows;
  let rows = [];
  try {
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    rows = Array.isArray(j.rows) ? j.rows : [];
  } catch {
    rows = [];
  }
  klineMemo.set(sym, { mtime: st.mtimeMs, rows });
  return rows;
}

function lowerBound(rows, ts) {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rows[mid][0] < ts) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function sideOf(row) {
  const s = String(row?.side_display ?? row?.side ?? "").trim();
  if (/空|short/i.test(s)) return "空";
  if (/多|long/i.test(s)) return "多";
  return null;
}

/** 价格量级对齐（如消息价与 1000XXX 合约价相差 1000 倍） */
function alignScale(entry, px) {
  if (!Number.isFinite(px) || px <= 0) return 1;
  let best = 1;
  let bestErr = Infinity;
  for (const f of [1, 10, 100, 1000, 10000, 0.1, 0.01, 0.001, 0.0001]) {
    const err = Math.abs(Math.log((entry * f) / px));
    if (err < bestErr) {
      bestErr = err;
      best = f;
    }
  }
  return best;
}

function simulateRow(row) {
  const side = sideOf(row);
  const entryRaw = Number(row?.entry_px);
  const openMs = Date.parse(String(row?.open_time || row?.at || ""));
  if (!side || !Number.isFinite(entryRaw) || entryRaw <= 0 || !Number.isFinite(openMs)) {
    return { skip: "缺少方向/开仓价/开仓时间" };
  }
  const rows = loadKlines(row.symbol ?? row.coin);
  if (!rows.length) return { skip: "无K线" };
  // 回填明细的 open_time 多数把香港时间标成了 +00:00（也有真 UTC 的）：
  // 在「按标注时刻」与「往前 8 小时」两个候选里，取 K 线开盘价最接近记录开仓价的那个。
  const cands = [];
  for (const shiftH of [0, -8]) {
    const sb = Math.floor((openMs + shiftH * 3_600_000) / 60_000) * 60_000;
    const idx = lowerBound(rows, sb);
    if (idx >= rows.length) continue;
    if (rows[idx][0] - sb > 30 * 60_000) continue;
    cands.push({ shiftH, idx });
  }
  if (!cands.length) return { skip: "开仓时间晚于K线末端" };
  let pick = cands[0];
  let pickErr = Infinity;
  for (const c of cands) {
    const px = rows[c.idx][1];
    const sc = alignScale(entryRaw, px);
    const err = Math.abs(Math.log((entryRaw * sc) / px));
    if (err < pickErr - 1e-12) {
      pickErr = err;
      pick = c;
    }
  }
  let i = pick.idx;
  const scale = alignScale(entryRaw, rows[i][1]);
  let entry = entryRaw * scale;
  // 记录开仓价与该时刻市价偏差过大（多为「TP1觸發」等回报消息被当成开仓）：按该时刻 1m 开盘价入场
  let entryAdjusted = false;
  if (Math.abs(entry / rows[i][1] - 1) > ENTRY_MISMATCH_TOL) {
    entry = rows[i][1];
    entryAdjusted = true;
  }
  const isShort = side === "空";
  const sl = isShort ? entry * (1 + FIXED_SL_PCT / 100) : entry * (1 - FIXED_SL_PCT / 100);
  const tp = isShort ? entry * (1 - FIXED_TP_PCT / 100) : entry * (1 + FIXED_TP_PCT / 100);
  const pathEndMs = telegramShowRankPathEndMs(openMs, rows[rows.length - 1][0] + 60_000);
  const holdExpired = isTelegramShowRankHoldExpired(openMs);
  let status = "open";
  let closeIdx = -1;
  let hi = -Infinity;
  let lo = Infinity;
  for (; i < rows.length; i++) {
    const k = rows[i];
    if (k[0] > pathEndMs) break;
    if (k[2] > hi) hi = k[2];
    if (k[3] < lo) lo = k[3];
    const slTouch = isShort ? k[2] >= sl : k[3] <= sl;
    const tpTouch = isShort ? k[3] <= tp : k[2] >= tp;
    if (slTouch) {
      status = "closed_sl";
      closeIdx = i;
      break;
    }
    if (tpTouch) {
      status = "closed_tp";
      closeIdx = i;
      break;
    }
  }
  const pathSlice = [];
  for (let j = pick.idx; j < rows.length; j++) {
    const k = rows[j];
    if (k[0] > pathEndMs) break;
    pathSlice.push(k);
  }
  const bars5 = aggregateKlinesToBarMs(pathSlice);
  let hi5 = -Infinity;
  let lo5 = Infinity;
  for (const k of bars5) {
    if (k[2] > hi5) hi5 = k[2];
    if (k[3] < lo5) lo5 = k[3];
  }
  const pathOpenMs = rows[pick.idx][0];
  const pathFirst = pathFirstTouchFromKlines(entry, !isShort, bars5, pathOpenMs, pathEndMs);
  const mfeRaw = Number.isFinite(hi5)
    ? isShort
      ? ((entry - lo5) / entry) * 100
      : ((hi5 - entry) / entry) * 100
    : null;
  const maeRaw = Number.isFinite(lo5)
    ? isShort
      ? ((entry - hi5) / entry) * 100
      : ((lo5 - entry) / entry) * 100
    : null;
  let settled = closeIdx >= 0;
  const barIdx = closeIdx >= 0 ? closeIdx : Math.max(pick.idx, Math.min(i, rows.length - 1));
  const markClose = rows[barIdx][4];
  const mark = isShort ? ((entry - markClose) / entry) * 100 : ((markClose - entry) / entry) * 100;
  let pnl = settled ? (status === "closed_tp" ? FIXED_TP_PCT : -FIXED_SL_PCT) : null;
  if (!settled && holdExpired) {
    settled = true;
    status = "closed_window";
    pnl = r2(mark);
  }
  return {
    settled,
    status,
    pnl_pct: pnl,
    mark_pnl_pct: settled ? null : r2(mark),
    exit_px: settled
      ? status === "closed_tp"
        ? tp / scale
        : status === "closed_sl"
          ? sl / scale
          : markClose / scale
      : null,
    close_ms: settled ? rows[barIdx][0] + 60_000 : null,
    window_settle: status === "closed_window",
    window_hold_h: Math.round(telegramShowRankMaxHoldMs() / 3_600_000),
    mfe_pct: r2(mfeRaw == null ? null : Math.max(0, mfeRaw)),
    mae_pct: r2(maeRaw == null ? null : Math.min(0, maeRaw)),
    mfe_before_mae: pathFirst.mfe_before_mae,
    path_mfe_mae_basis: PATH_MFE_MAE_BASIS,
    price_scale: scale,
    time_shift_h: pick.shiftH,
    entry_used: entry / scale,
    entry_adjusted: entryAdjusted,
    sl_px: sl / scale,
    tp_px: tp / scale,
  };
}

function stripOldYield(row) {
  const out = { ...row };
  for (const k of [
    "pnl_pct_leveraged",
    "yield_missing_exit",
    "r_from_prices",
    "ref_entry_px",
    "entry_px_kind",
    "entry_from_kline",
    "capture_ratio",
    "path_accurate",
    "yield_anomaly",
    "yield_anomaly_excluded",
    "yield_anomaly_note",
  ]) {
    delete out[k];
  }
  return out;
}

/**
 * 把原明细 payload 换成固定 10/20 口径。
 * @param {{ stat?: Record<string, unknown>, history?: Record<string, unknown>[], open?: Record<string, unknown>[] }} payload
 */
export function buildFixedSl10Tp20Payload(payload) {
  const history = [];
  const open = [];
  const skipped = [];
  const sourceRows = [
    ...(Array.isArray(payload?.history) ? payload.history : []),
    ...(Array.isArray(payload?.open) ? payload.open : []),
  ];
  const seenIds = new Set();
  for (const row of sourceRows) {
    const rid = String(row?.id ?? "");
    if (rid) {
      if (seenIds.has(rid)) continue;
      seenIds.add(rid);
    }
    const openMs = Date.parse(String(row?.open_time || row?.at || ""));
    const sim = simulateRow(row);
    const base = stripOldYield(row);
    if (sim.skip) {
      if (Number.isFinite(openMs) && isTelegramShowRankHoldExpired(openMs)) {
        skipped.push({
          id: row.id,
          symbol: row.symbol,
          reason: `${sim.skip};超过${Math.round(telegramShowRankMaxHoldMs() / 3_600_000)}h已移出未结`,
        });
        continue;
      }
      skipped.push({ id: row.id, symbol: row.symbol, reason: sim.skip });
      open.push({
        ...base,
        status: "open",
        settlement_state: "unsettled",
        settled: false,
        r: null,
        pnl_pct: null,
        exit_px: null,
        close_time: "",
        settle_method: SETTLE_METHOD,
        settle_skip: sim.skip,
        mfe_pct: null,
        mae_pct: null,
      });
      continue;
    }
    const common = {
      ...base,
      settle_method: SETTLE_METHOD,
      fixed_sl_px: sim.sl_px,
      fixed_tp_px: sim.tp_px,
      mfe_pct: sim.mfe_pct,
      mae_pct: sim.mae_pct,
      mfe_before_mae: sim.mfe_before_mae ?? null,
      path_mfe_mae_basis: sim.path_mfe_mae_basis ?? null,
      side_locked: true,
      entry_used: sim.entry_used,
      entry_adjusted: sim.entry_adjusted || undefined,
      time_shift_h: sim.time_shift_h,
    };
    if (sim.entry_adjusted) {
      // 展示层会按「开仓价→平仓价」重算收益，开仓价要换成实际用于结算的价格
      common.ref_entry_px = row.entry_px;
      common.entry_px = sim.entry_used;
    }
    if (sim.settled) {
      const pnl = sim.pnl_pct;
      history.push({
        ...common,
        outcome: pnl > 0 ? "take_profit" : "stop_loss",
        status: "done",
        settled: true,
        r: pnl,
        pnl_pct: pnl,
        exit_px: sim.exit_px,
        close_time: new Date(sim.close_ms).toISOString(),
        capture_ratio: sim.mfe_pct > 0 ? r2(pnl / sim.mfe_pct) : null,
        yield_basis: "price_move_1x_fixed_sl10_tp20",
      });
    } else {
      open.push({
        ...common,
        status: "open",
        settlement_state: "unsettled",
        settled: false,
        pnl_kind: "snapshot",
        outcome: null,
        r: null,
        pnl_pct: null,
        mark_pnl_pct: sim.mark_pnl_pct,
        exit_px: null,
        close_time: "",
      });
    }
  }
  const openWithinHold = open.filter((r) => {
    const ms = Date.parse(String(r?.open_time || r?.at || ""));
    return !Number.isFinite(ms) || !isTelegramShowRankHoldExpired(ms);
  });
  history.sort((a, b) => Date.parse(b.open_time || 0) - Date.parse(a.open_time || 0));
  // 与明细接口同一套展示合并/统计口径，保证榜单行与明细 KPI 一致
  const shown = enrichBloggerPayloadForClient({
    stat: { sourceTag: "Telegram" },
    history,
    open: openWithinHold,
  });
  const shownHistory = (Array.isArray(shown?.history) ? shown.history : history).filter(
    (h) => String(h?.status ?? "") === "done",
  );
  const pnls = shownHistory
    .map((h) => rowDisplayYieldPct(h))
    .filter((x) => x != null && Number.isFinite(x));
  const wins = pnls.filter((x) => x > 0.01).length;
  const total = pnls.reduce((s, x) => s + x, 0);
  const avg = (a) => (a.length ? r2(a.reduce((s, x) => s + x, 0) / a.length) : null);
  const count = pnls.length;
  return {
    stat: {
      ...(payload?.stat && typeof payload.stat === "object" ? payload.stat : {}),
      count,
      win_rate: count ? Math.round((wins / count) * 1000) / 10 : 0,
      r: r2(total),
      pl: `${Math.round(total * 10) / 10}%`,
      sourceTag: "Telegram",
      wins,
      losses: count - wins,
      max_lose: count - wins ? FIXED_SL_PCT : 0,
      total_pnl_pct: r2(total),
      avg_mfe_pct: avg(shownHistory.map((h) => h.mfe_pct).filter((x) => x != null)),
      avg_mae_pct: avg(shownHistory.map((h) => h.mae_pct).filter((x) => x != null)),
      settle_method: SETTLE_METHOD,
      settle_method_label: SETTLE_LABEL,
      unsettled: openWithinHold.length,
      skipped,
      prev_settle: payload?.stat
        ? { count: payload.stat.count, win_rate: payload.stat.win_rate, r: payload.stat.r }
        : null,
    },
    history,
    open: openWithinHold,
  };
}

function chatIdForName(name) {
  try {
    const ch = findTelegramChannelProfileByBloggerName(name);
    return normalizeTelegramChatIdKey(ch?.chatId);
  } catch {
    return "";
  }
}

/** 是否为「其它 Telegram 频道」（排除核動力鈔級玩家） */
export function isFixedSl10Tp20TelegramTarget(name, chatId = "") {
  if (isChannelTpslPageName(name)) return false;
  const id = normalizeTelegramChatIdKey(chatId) || chatIdForName(name);
  if (id && isChannelTpslPageChat(id)) return false;
  return true;
}

/** 博主明细：其它 Telegram 频道换成固定 10/20 口径 */
export function applyFixedSl10Tp20Blogger(data, name) {
  if (!data || typeof data !== "object") return data;
  if (!isFixedSl10Tp20TelegramTarget(name)) return data;
  if (!Array.isArray(data.history) || !data.history.length) return data;
  if (!fixedSl10HistoryNeedsPathRebuild(data.history)) return data;
  try {
    return buildFixedSl10Tp20Payload(data);
  } catch {
    return data;
  }
}

/**
 * 榜单：其它 Telegram 频道行换成固定 10/20 口径。
 * @param {Record<string, unknown>|null} data telegram 榜单
 * @param {(name: string) => Promise<Record<string, unknown>|null>} loadOriginalBlogger 原口径明细
 */
export async function applyFixedSl10Tp20Rank(data, loadOriginalBlogger) {
  if (!data || typeof data !== "object" || !Array.isArray(data.list)) return data;
  const list = [];
  for (const row of data.list) {
    if (
      !row ||
      !isFixedSl10Tp20TelegramTarget(row.name, row.chatId) ||
      !(Number(row.count) > 0)
    ) {
      list.push(row);
      continue;
    }
    try {
      const orig = await loadOriginalBlogger(String(row.name));
      const already = orig?.stat?.settle_method === SETTLE_METHOD;
      if (!orig || !Array.isArray(orig.history) || (!orig.history.length && !already)) {
        list.push(row);
        continue;
      }
      const p = fixedSl10HistoryNeedsPathRebuild(orig?.history)
        ? buildFixedSl10Tp20Payload(orig)
        : { stat: orig.stat };
      list.push({
        ...row,
        count: p.stat.count,
        win_rate: p.stat.win_rate,
        r: p.stat.r,
        pl: p.stat.pl,
        ranked: p.stat.count >= 5,
        avg_mfe_pct: p.stat.avg_mfe_pct,
        avg_mae_pct: p.stat.avg_mae_pct,
        unsettled: p.stat.unsettled,
        settle_method: SETTLE_METHOD,
      });
    } catch {
      list.push(row);
    }
  }
  list.sort((a, b) => (Number(b?.r) || 0) - (Number(a?.r) || 0));
  return { ...data, list };
}
