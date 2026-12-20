/**
 * /show/rank：Telegram 频道「核動力鈔級玩家」按频道消息里的止盈止损价核算（channel_tpsl）。
 *
 * 复用离线脚本 scripts/telegram-channel-settle-methods.mjs 的配对与模拟：
 *   原始消息按时间配对开仓与频道止盈止损 → 用 1m K 线价格路径对频道价位结算
 *   → 分批 3 档 30/30/40、2 档 50/50、1 档全平；不移动止损到成本；不含杠杆，按价格涨跌幅 %。
 * 只作用于 chatId -1006046756625，其它频道不变。
 * 未决最长 48h（TELEGRAM_SHOW_RANK_MAX_HOLD_HOURS），超时按路径末价强制结案。
 * 页面请求只读本地 K 线缓存（已有缓存直接用），缓存里没有的币种才去拉取。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resolveTelegramGroupEvalWindows } from "./card-eval-api.js";
import { telegramWindowKeyForSigRange } from "./kolvip-sig-sources.js";
import { normalizeTelegramChatIdKey } from "./telegram-channel-profiles.js";
import { isTelegramShowRankHoldExpired } from "./telegram-show-rank-hold.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const CHANNEL_TPSL_PAGE_CHAT_ID = "-1006046756625";
export const CHANNEL_TPSL_PAGE_NAME = "核動力鈔級玩家";
const SETTLE_METHOD = "channel_tpsl";
const MEMO_TTL_MS = 5 * 60_000;
/** 路径 MFE/MAE 格着色口径变更时递增，避免旧 memo 缺 mfe_before_mae */
const CHANNEL_TPSL_MEMO_VERSION = "path5m-cell-v1";

/** @type {Map<string, { at: number, promise: Promise<any> }>} */
const memo = new Map();

/** Show/rank refresh=1 或消息库更新后清缓存 */
export function invalidateChannelTpslPageMemo(range) {
  if (range != null && String(range).trim()) {
    memo.delete(`${CHANNEL_TPSL_MEMO_VERSION}:${String(range)}`);
  } else memo.clear();
}

export function isChannelTpslPageChat(chatId) {
  const id = normalizeTelegramChatIdKey(chatId);
  if (!id) return false;
  return id === CHANNEL_TPSL_PAGE_CHAT_ID || id === CHANNEL_TPSL_PAGE_CHAT_ID.replace(/^-100/, "");
}

export function isChannelTpslPageName(name) {
  return String(name ?? "").trim() === CHANNEL_TPSL_PAGE_NAME;
}

function windowForRange(range) {
  const windows = resolveTelegramGroupEvalWindows();
  const winKey = telegramWindowKeyForSigRange(String(range ?? "30"));
  const win = windows[/** @type {"month"|"week"|"halfYear"|"all"} */ (winKey)];
  if (!win) return null;
  const toMs = Number(win.toMs) || Date.now();
  const fromMs = win.allTime ? 0 : Number(win.fromMs) || 0;
  return { fromMs, toMs };
}

async function compute(range) {
  const w = windowForRange(range);
  if (!w) return null;
  const scriptPath = path.join(__dirname, "..", "scripts", "telegram-channel-settle-methods.mjs");
  const mod = await import(scriptPath);
  return mod.computeChannelSettleMethods({
    channel: CHANNEL_TPSL_PAGE_CHAT_ID,
    fromMs: w.fromMs,
    endMs: w.toMs,
    write: false,
    cacheOnlyIfPresent: true,
  });
}

function computeMemo(range) {
  const key = `${CHANNEL_TPSL_MEMO_VERSION}:${String(range ?? "30")}`;
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < MEMO_TTL_MS) return hit.promise;
  const promise = compute(key).catch((e) => {
    memo.delete(key);
    throw e;
  });
  memo.set(key, { at: Date.now(), promise });
  return promise;
}

const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

function cstToIso(cst) {
  const s = String(cst ?? "").trim();
  if (!s) return "";
  const ms = Date.parse(s.replace(" ", "T") + "+08:00");
  return Number.isFinite(ms) ? new Date(ms).toISOString() : "";
}

/** 有效平仓价：使「开仓价→平仓价」的 1x 涨跌幅等于分批结算后的 pnl（展示层会按开平价重算收益） */
function effectiveExit(entry, pnl, isShort) {
  if (!Number.isFinite(entry) || entry <= 0 || pnl == null || !Number.isFinite(pnl)) return null;
  const px = isShort ? entry * (1 - pnl / 100) : entry * (1 + pnl / 100);
  return px > 0 ? Number(px.toPrecision(10)) : null;
}

function baseRow(t) {
  const openIso = cstToIso(t.entry_at || t.signal_at);
  return {
    id: "tpsl-" + t.open_msg,
    coin: t.symbol,
    symbol: t.symbol,
    side: t.side,
    side_display: t.side,
    side_locked: true,
    at: cstToIso(t.signal_at),
    open_time: openIso,
    text: t.open_text,
    entry_px: t.entry_px ?? null,
    channel_tps: t.channel_tps ?? [],
    channel_sl: t.channel_sl ?? null,
    settle_method: SETTLE_METHOD,
    source: "channel-tpsl/messages_db",
  };
}

export function buildChannelTpslBloggerPayload(result) {
  const history = [];
  const open = [];
  for (const t of result.trades ?? []) {
    if (t.skip) continue;
    const c = t.channel_tpsl ?? {};
    const isShort = t.side === "空";
    const row = baseRow(t);
    if (c.settled && c.pnl_pct != null) {
      const pnl = Number(c.pnl_pct);
      const outcome = pnl > 0.01 ? "take_profit" : "stop_loss";
      history.push({
        ...row,
        outcome,
        status: "done",
        settled: true,
        r: pnl,
        pnl_pct: pnl,
        close_time: cstToIso(c.close_at) || row.open_time,
        exit_px: effectiveExit(Number(t.entry_px), pnl, isShort),
        channel_exit_px: c.exit_px ?? null,
        channel_exit_status: c.status,
        tp_hits: c.tp_hits ?? [],
        sl_hit_at: c.sl_hit_at || "",
        mfe_pct: c.mfe_pct ?? null,
        mae_pct: c.mae_pct ?? null,
        mfe_before_mae: c.mfe_before_mae ?? null,
        path_mfe_mae_basis: c.path_mfe_mae_basis ?? null,
        yield_basis: "price_move_1x_channel_tpsl",
      });
    } else {
      const openMs = Date.parse(row.open_time || "");
      if (Number.isFinite(openMs) && isTelegramShowRankHoldExpired(openMs)) {
        const pnl =
          c.mark_pnl_pct != null && Number.isFinite(Number(c.mark_pnl_pct))
            ? Number(c.mark_pnl_pct)
            : 0;
        history.push({
          ...row,
          outcome: pnl > 0.01 ? "take_profit" : "stop_loss",
          status: "done",
          settled: true,
          r: pnl,
          pnl_pct: pnl,
          close_time: c.close_at ? cstToIso(c.close_at) : row.open_time,
          exit_px: c.exit_px ?? effectiveExit(Number(t.entry_px), pnl, isShort),
          channel_exit_status: c.status ?? "closed_window",
          mfe_pct: c.mfe_pct ?? null,
          mae_pct: c.mae_pct ?? null,
          mfe_before_mae: c.mfe_before_mae ?? null,
          path_mfe_mae_basis: c.path_mfe_mae_basis ?? null,
          yield_basis: "price_move_1x_channel_tpsl_window",
          window_settle: true,
        });
        continue;
      }
      open.push({
        ...row,
        status: "open",
        settlement_state: "unsettled",
        settled: false,
        pnl_kind: "snapshot",
        r: null,
        // 未结束的单子不带浮动盈亏，避免明细「累计收益」把浮动盈亏加进去
        pnl_pct: null,
        mark_pnl_pct: c.mark_pnl_pct ?? null,
        close_time: "",
        exit_px: null,
        channel_exit_status: c.status ?? "",
        mfe_pct: c.mfe_pct ?? null,
        mae_pct: c.mae_pct ?? null,
        mfe_before_mae: c.mfe_before_mae ?? null,
        path_mfe_mae_basis: c.path_mfe_mae_basis ?? null,
      });
    }
  }
  history.sort((a, b) => Date.parse(b.open_time || 0) - Date.parse(a.open_time || 0));
  const s = result.summary?.channel_tpsl ?? {};
  const total = Number(s.total_pnl_pct) || 0;
  return {
    stat: {
      count: s.settled ?? history.length,
      win_rate: s.win_rate ?? 0,
      r: r2(total),
      pl: Math.round(total * 10) / 10 + "%",
      sourceTag: "Telegram",
      wins: s.wins ?? null,
      losses: s.losses ?? null,
      total_pnl_pct: r2(total),
      avg_mfe_pct: s.avg_mfe_pct ?? null,
      avg_mae_pct: s.avg_mae_pct ?? null,
      settle_method: SETTLE_METHOD,
      settle_method_label: "按频道止盈止损",
      unsettled: s.unsettled ?? open.length,
      skipped: result.summary?.skipped ?? [],
      window_cst: result.summary?.window_cst ?? null,
    },
    history,
    open,
  };
}

/** 博主明细：该频道返回频道止盈止损口径；失败时返回 null（调用方保留原数据） */
export async function loadChannelTpslPageBlogger(range) {
  try {
    const result = await computeMemo(range);
    if (!result) return null;
    return buildChannelTpslBloggerPayload(result);
  } catch {
    return null;
  }
}

/** 榜单行：该频道替换为频道止盈止损口径 */
export async function applyChannelTpslPageRank(data, range) {
  if (!data || typeof data !== "object" || !Array.isArray(data.list)) return data;
  const payload = await loadChannelTpslPageBlogger(range);
  if (!payload) return data;
  const list = data.list.map((row) => {
    const match =
      isChannelTpslPageChat(row?.chatId) || isChannelTpslPageName(row?.name);
    if (!match) return row;
    const st = payload.stat;
    return {
      ...row,
      count: st.count,
      win_rate: st.win_rate,
      r: st.r,
      pl: st.pl,
      ranked: st.count >= 5,
      avg_mfe_pct: st.avg_mfe_pct,
      avg_mae_pct: st.avg_mae_pct,
      settle_method: SETTLE_METHOD,
    };
  });
  return { ...data, list };
}
