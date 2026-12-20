#!/usr/bin/env node
/**
 * Telegram 频道两种核算方式固化脚本（默认：核動力鈔級玩家，最近 30 天）。
 *
 * 直接读频道原始消息 telegram/.backfill_cache/messages_db/<id>.sqlite，按消息顺序配对：
 *   开仓消息（#币种 + 多/空） → 同一条消息里的 止盈/止損，或随后不带 #币种 的「止盈：… 止損：…」消息
 *   （按价格量级与方向匹配，允许两条开仓之后才补两条止盈止损）→ 带 #币种 的后续消息作为该币最近一笔的频道回报。
 *
 * 方式 A fixed_sl5（旧方式）：止损 = 开仓价 ∓5%，止盈 = 开仓价 ±7%/10%/20%，分批 30%/30%/40%，不移动止损。
 * 方式 B channel_tpsl（频道方式）：止盈止损只用频道消息给出的价位；分批沿用系统既有 staged 计划
 *   （3 档 30/30/40，2 档 50/50，1 档 100%），不移动止损到成本（频道的「帶成本損」多为建议语气）。
 * 两种方式都不含杠杆，收益为 1x 价格涨跌幅 %。
 * MFE/MAE：开仓到该方式平仓之间 5m K 线的最大有利 / 最大不利波动 %（相对开仓价，方向已调整）。
 *
 * 用法（在 discord-collector 目录）：
 *   node scripts/telegram-channel-settle-methods.mjs
 *   node scripts/telegram-channel-settle-methods.mjs --channel 核動力鈔級玩家 --days 30
 *   node scripts/telegram-channel-settle-methods.mjs --channel -1006046756625 --days 7 --out /tmp/x
 *   --no-fetch 只用本地 K 线缓存；--end <ISO> 指定窗口结束时间（默认现在）
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

import { telegramShowRankMaxHoldMs, telegramShowRankPathEndMs } from "../src/telegram-show-rank-hold.js";
import {
  PATH_MFE_MAE_BAR_MS,
  PATH_MFE_MAE_BASIS,
  PATH_MFE_MAE_KLINE_INTERVAL,
  pathFirstTouchFinalize,
  pathFirstTouchStep,
} from "../src/path-mfe-mae-first.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DC_DIR = path.resolve(__dirname, "..");
const TG_DIR = path.resolve(DC_DIR, "..", "telegram");
const MSG_DB_DIR = path.join(TG_DIR, ".backfill_cache", "messages_db");
const PROFILES = path.join(TG_DIR, "channel_profiles.json");

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] != null ? String(process.argv[i + 1]).trim() : fallback;
}
const flag = (name) => process.argv.includes(`--${name}`);

const CHANNEL = arg("channel", "核動力鈔級玩家");
const DAYS = Math.max(0.01, Number(arg("days", "30")) || 30);
const END_MS = arg("end") ? Date.parse(arg("end")) : Date.now();
const FROM_MS = END_MS - DAYS * 86_400_000;
let NO_FETCH = flag("no-fetch");
let CACHE_ONLY_IF_PRESENT = false;

const TZ_MS = 8 * 3_600_000;
function fmtCst(ms) {
  if (!Number.isFinite(ms)) return "";
  return new Date(ms + TZ_MS).toISOString().replace("T", " ").slice(0, 19);
}
const r2 = (x) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);

// ---------- channel ----------
function resolveChannel(key) {
  const profiles = JSON.parse(fs.readFileSync(PROFILES, "utf8"));
  const k = String(key).trim();
  if (/^-?\d{5,}$/.test(k)) {
    const id = k.replace(/^-100/, "").replace(/^-/, "");
    const ent = profiles[`-100${id}`] ?? profiles[id];
    return { chatId: `-100${id}`, bare: id, name: ent?.name ?? k };
  }
  for (const [id, ent] of Object.entries(profiles)) {
    if (ent && typeof ent === "object" && String(ent.name ?? "").trim() === k) {
      const bare = id.replace(/^-100/, "").replace(/^-/, "");
      return { chatId: `-100${bare}`, bare, name: ent.name };
    }
  }
  throw new Error(`找不到频道：${key}`);
}

function loadMessages(bare) {
  /** 与 backfill_store._db_path（chat_id 去 `-`）一致，优先 100…sqlite，跳过空的 604….sqlite */
  const candidates = [`100${bare}`, bare].map((b) => path.join(MSG_DB_DIR, `${b}.sqlite`));
  let file = "";
  for (const f of candidates) {
    if (!fs.existsSync(f) || fs.statSync(f).size < 64) continue;
    try {
      const probe = new DatabaseSync(f, { readOnly: true });
      const n = Number(probe.prepare("select count(*) as c from messages").get()?.c ?? 0);
      probe.close();
      if (n > 0) {
        file = f;
        break;
      }
    } catch {
      /* try next */
    }
  }
  if (!file) throw new Error(`消息库不存在或为空：${candidates.join(", ")}`);
  const db = new DatabaseSync(file, { readOnly: true });
  const rows = db
    .prepare("select msg_id, ts_ms, text from messages order by ts_ms, msg_id")
    .all();
  db.close();
  return rows.map((r) => ({ id: Number(r.msg_id), ts: Number(r.ts_ms), text: String(r.text ?? "") }));
}

// ---------- parsing ----------
const ALIAS = { ANTHROPIC: "ANT", WIFI: "WLFI" };
function tagsOf(text) {
  return [...text.matchAll(/#\s*([A-Za-z][A-Za-z0-9]*)/g)].map((m) => {
    const s = m[1].toUpperCase();
    return ALIAS[s] ?? s;
  });
}
function toNum(raw) {
  let s = String(raw ?? "").trim().replace(/、/g, "");
  if (/^\d+,\d+$/.test(s)) s = s.replace(",", "."); // PEPE: 0,000003322
  s = s.replace(/,/g, "");
  const v = Number(s);
  return Number.isFinite(v) && v > 0 ? v : null;
}
const LEVEL_RE = /(止盈|止損|止损)\s*[:：]/;
const RESULT_RE = /(拿下|完成|觸發|触发|手動|手动|成本損|成本损|保本|成本價|成本价|此單結束|此单结束|獲利中|获利中|盈利過半|浮盈)/i;

function parseLevels(text) {
  const tps = [];
  let sl = null;
  const m = text.match(/止盈\s*[:：]\s*([0-9.,，\-–—\s]+)/);
  if (m) {
    for (const tok of m[1].trim().split(/[\-–—\s]+/)) {
      const v = toNum(tok.replace(/[,，]/g, (c, i, s) => (/^\d+,\d+$/.test(tok) ? "." : "")));
      if (v) tps.push(v);
    }
  }
  const s = text.match(/(?:止損|止损)\s*[:：]\s*([0-9.,]+)/);
  if (s) sl = toNum(s[1]);
  return { tps, sl };
}

function parseOpen(text) {
  const side = /空/.test(text) ? "空" : /多/.test(text) ? "多" : null;
  const head = text.split(/止盈|止損|止损/)[0].replace(/#[A-Za-z0-9]+/g, "");
  const nums = [...head.matchAll(/\d+(?:[.,]\d+)?/g)].map((m) => toNum(m[0])).filter((v) => v != null);
  const market = /市[价價]/.test(text);
  const limit = /限[价價]/.test(text);
  return { side, nums, market, limit };
}

function isOpenMessage(text, tags) {
  if (!tags.length || !/(多|空)/.test(text)) return false;
  const stripped = text.replace(/(止盈|止損|止损)\s*[:：]/g, "");
  return !RESULT_RE.test(stripped);
}

function scaleOk(ref, v) {
  return ref == null || (v / ref > 0.5 && v / ref < 2);
}

/** 配对开仓与止盈止损消息。返回 { trades, notes } */
export function pairChannelMessages(msgs) {
  const trades = [];
  const notes = [];
  for (const m of msgs) {
    const text = m.text;
    const tags = tagsOf(text);
    const oneLine = text.replace(/\s*\n\s*/g, " / ");
    if (isOpenMessage(text, tags)) {
      const o = parseOpen(text);
      const lv = parseLevels(text);
      trades.push({
        open_msg: m.id,
        signal_ms: m.ts,
        symbol: tags[tags.length - 1],
        side: o.side,
        entry_nums: o.nums,
        market: o.market,
        limit: o.limit,
        tps: lv.tps,
        sl: lv.sl,
        levels_msg: lv.tps.length || lv.sl ? m.id : null,
        add_px: null,
        text: oneLine,
        updates: [],
        fixes: [],
      });
      continue;
    }
    if (LEVEL_RE.test(text) && !tags.length) {
      const lv = parseLevels(text);
      const cands = trades.slice(-4).filter((t) => !t.tps.length && t.sl == null);
      let pick = null;
      for (let i = cands.length - 1; i >= 0; i--) {
        const t = cands[i];
        const ref = t.entry_nums[0] ?? null;
        let ok = lv.tps.every((tp) => scaleOk(ref, tp)) && (lv.sl == null || scaleOk(ref, lv.sl));
        if (ok && ref != null && t.side === "多") ok = lv.tps.every((tp) => tp > ref * 0.97) && (lv.sl == null || lv.sl < ref * 1.03);
        if (ok && ref != null && t.side === "空") ok = lv.tps.every((tp) => tp < ref * 1.03) && (lv.sl == null || lv.sl > ref * 0.97);
        if (ok) { pick = t; break; }
      }
      if (!pick && cands.length) {
        pick = cands[cands.length - 1];
        notes.push({ msg: m.id, kind: "levels_fallback", text: oneLine });
      }
      if (!pick) {
        notes.push({ msg: m.id, kind: "levels_unassigned", text: oneLine });
        continue;
      }
      pick.tps = lv.tps;
      pick.sl = lv.sl;
      pick.levels_msg = m.id;
      const am = text.match(/補倉[價价]?\s*[:：]\s*([\d.]+)/);
      if (am) pick.add_px = Number(am[1]);
      continue;
    }
    if (tags.length) {
      const t = [...trades].reverse().find((x) => x.symbol === tags[0]);
      if (t) t.updates.push({ msg: m.id, ts: m.ts, text: oneLine });
      else notes.push({ msg: m.id, kind: "update_without_open", text: oneLine });
      continue;
    }
    notes.push({ msg: m.id, kind: "untagged_update", ts: m.ts, text: oneLine });
  }

  // 频道笔误修正：NVDA 止盈 155.26-159.8-1167.7 → 167.7（量级明显多一位）
  for (const t of trades) {
    const ref = t.entry_nums[0];
    if (!ref) continue;
    t.tps = t.tps.map((tp) => {
      if (tp / ref > 3 && String(tp).startsWith("1") && (tp / 10) / ref < 2 && (tp / 10) / ref > 0.5) {
        t.fixes.push(`止盈 ${tp} 量级异常，按 ${tp / 10} 处理`);
        return tp / 10;
      }
      return tp;
    });
  }
  return { trades, notes };
}

// ---------- klines ----------
let OUT_BASE = arg("out") || path.join(DC_DIR, "data", "telegram-sig", "settle-methods");

async function loadKlines(symbol, startMs, endMs, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const f = path.join(cacheDir, `${symbol}.json`);
  let cached = null;
  if (fs.existsSync(f)) {
    try { cached = JSON.parse(fs.readFileSync(f, "utf8")); } catch { cached = null; }
  }
  const cacheFreshMs = Math.max(1, Number(arg("cache-hours", "6")) || 6) * 3_600_000;
  if (
    cached &&
    cached.startMs <= startMs &&
    ((cached.rows?.length && cached.endMs >= endMs - cacheFreshMs) ||
      (cached.missing && Date.now() - (cached.checkedAt ?? 0) < cacheFreshMs))
  ) {
    return cached;
  }
  if (NO_FETCH) return cached ?? { symbol, rows: [], error: "no cache" };
  // 页面调用：本地已有 K 线缓存就直接用（含缺失标记），不在请求里联网拉取
  if (CACHE_ONLY_IF_PRESENT && cached) return cached;
  const { fetchKlinesForCard } = await import(path.join(DC_DIR, "src", "card-price-fetch.js"));
  try {
    // Bybit 兜底单次最多 1000 根且不做向前翻页，按 900 分钟分段拉取后合并。
    const CHUNK = 900 * 60_000;
    const byTs = new Map();
    let market = "";
    let lastErr = "";
    let chunkFails = 0;
    for (let c = startMs; c < endMs; c += CHUNK) {
      const ce = Math.min(endMs, c + CHUNK);
      try {
        const k = await withTimeout(
          fetchKlinesForCard(symbol, "crypto", c, ce, PATH_MFE_MAE_KLINE_INTERVAL),
          CHUNK_TIMEOUT_MS,
          `${symbol} K线超时`,
        );
        market = k.market ?? market;
        for (const x of k) byTs.set(x.ts, [x.ts, x.open, x.high, x.low, x.close]);
        chunkFails = 0;
      } catch (e) {
        lastErr = String(e?.message ?? e).slice(0, 160);
        chunkFails += 1;
        // 连续失败（含超时）说明该币种取不到，记为缺失并继续下一个币种
        if (!byTs.size && chunkFails >= 2) break;
        if (/超时/.test(lastErr) && chunkFails >= 2) break;
      }
    }
    if (!byTs.size) throw new Error(lastErr || "empty");
    const k = [...byTs.values()].sort((a, b) => a[0] - b[0]);
    const out = {
      symbol,
      market,
      startMs,
      endMs,
      rows: k,
    };
    fs.writeFileSync(f, JSON.stringify(out));
    return out;
  } catch (e) {
    const miss = { symbol, rows: [], missing: true, checkedAt: Date.now(), startMs, endMs, error: String(e?.message ?? e).slice(0, 160) };
    try { fs.writeFileSync(f, JSON.stringify(miss)); } catch { /* ignore */ }
    return cached?.rows?.length ? cached : miss;
  }
}

const CHUNK_TIMEOUT_MS = Math.max(5, Number(arg("kline-timeout", "45")) || 45) * 1000;
function withTimeout(promise, ms, label) {
  let timer;
  const t = new Promise((_, rej) => {
    timer = setTimeout(() => rej(new Error(`${label} ${ms / 1000}s`)), ms);
  });
  return Promise.race([promise, t]).finally(() => clearTimeout(timer));
}

/** 价格量级对齐（如 PEPE 消息价 0.0000035 vs 1000PEPE 合约 0.0035） */
function alignScale(trade, rows) {
  if (!rows.length) return 1;
  const ref = trade.entry_nums[0] ?? trade.tps[0] ?? trade.sl;
  if (!ref) return 1;
  const near = rows.find((r) => r[0] >= trade.signal_ms) ?? rows[0];
  const px = near[1];
  let best = 1;
  let bestErr = Infinity;
  for (const f of [1, 10, 100, 1000, 10000, 0.1, 0.01, 0.001]) {
    const err = Math.abs(Math.log((ref * f) / px));
    if (err < bestErr) { bestErr = err; best = f; }
  }
  return best;
}

// ---------- entry ----------
const ENTRY_TOL = 0.005;
const ENTRY_WINDOW_MS = 12 * 3_600_000;
function resolveEntry(trade, rows, scale) {
  const sig = trade.signal_ms;
  const bar = rows.find((r) => r[0] >= sig - 60_000 && r[0] + 60_000 > sig) ?? rows.find((r) => r[0] >= sig);
  if (!bar) return { entered: false, reason: "无K线" };
  const market = bar[1];
  const nums = trade.entry_nums.map((n) => n * scale);
  if (trade.market || !nums.length) {
    return { entered: true, price: market, ms: sig, mode: "market" };
  }
  if (nums.length >= 2) {
    const lo = Math.min(nums[0], nums[1]);
    const hi = Math.max(nums[0], nums[1]);
    const touch = trade.side === "空" ? lo : hi;
    const fill = trade.side === "空" ? hi : lo;
    if (market >= lo && market <= hi) return { entered: true, price: market, ms: sig, mode: "range_in" };
    for (const k of rows) {
      if (k[0] < sig) continue;
      if (k[0] > sig + ENTRY_WINDOW_MS) break;
      if (trade.side === "空" ? k[2] >= touch : k[3] <= touch) {
        return { entered: true, price: fill, ms: k[0], mode: "range_touch" };
      }
    }
    return { entered: false, reason: "区间12小时内未触及" };
  }
  const p = nums[0];
  if (Math.abs(market - p) / p <= ENTRY_TOL) return { entered: true, price: market, ms: sig, mode: "near_market" };
  for (const k of rows) {
    if (k[0] < sig) continue;
    if (k[0] > sig + ENTRY_WINDOW_MS) break;
    if (trade.side === "空" ? k[2] >= p : k[3] <= p) return { entered: true, price: p, ms: k[0], mode: "limit_touch" };
  }
  return { entered: false, reason: "限价12小时内未成交" };
}

// ---------- simulation ----------
function sizesFor(n) {
  if (n <= 1) return [1];
  if (n === 2) return [0.5, 0.5];
  return [0.3, 0.3, 0.4].slice(0, n);
}

/**
 * @param {Array<[number,number,number,number,number]>} rows
 */
function simulate(rows, entryMs, entry, isShort, tpsIn, slIn, endMs) {
  const tps = [...tpsIn].sort((a, b) => (isShort ? b - a : a - b));
  const sizes = sizesFor(tps.length);
  let sl = slIn;
  const hits = [];
  const hitIdx = new Set();
  let slHitMs = null;
  let closedMs = null;
  let status = "open";
  const move = (px) => (isShort ? ((entry - px) / entry) * 100 : ((px - entry) / entry) * 100);
  const startBar = Math.floor(entryMs / PATH_MFE_MAE_BAR_MS) * PATH_MFE_MAE_BAR_MS;
  const pathEndMs = telegramShowRankPathEndMs(entryMs, endMs);
  const holdExpired = pathEndMs < endMs;
  let lastClose = entry;
  let lastMs = entryMs;
  let pathFirst = { first_mfe_ms: null, first_mae_ms: null };
  for (const k of rows) {
    const ts = k[0];
    if (ts < startBar) continue;
    if (ts > pathEndMs) break;
    const high = k[2];
    const low = k[3];
    pathFirst = pathFirstTouchStep(pathFirst, entry, isShort, k);
    lastClose = k[4];
    lastMs = ts;
    const slTouch = sl != null && (isShort ? high >= sl : low <= sl);
    const pending = [];
    for (let i = 0; i < tps.length; i++) {
      if (hitIdx.has(i)) continue;
      if (isShort ? low <= tps[i] : high >= tps[i]) pending.push(i);
    }
    // 同一根 K 线同时触及止盈与止损：先记止盈，再看剩余仓位是否止损（与现有清算引擎一致）
    for (const i of pending) {
      hitIdx.add(i);
      hits.push({ index: i, price: tps[i], size: sizes[i] ?? 0, ms: ts });
    }
    const used = hits.reduce((s, h) => s + h.size, 0);
    if (tps.length && hitIdx.size >= tps.length && used >= 1 - 1e-9) {
      status = "closed_tp";
      closedMs = ts;
      break;
    }
    if (slTouch) {
      slHitMs = ts;
      status = "closed_sl";
      closedMs = ts;
      break;
    }
  }
  const used = hits.reduce((s, h) => s + h.size, 0);
  let pnl = 0;
  for (const h of hits) pnl += h.size * move(h.price);
  let exitPx = null;
  if (slHitMs != null) {
    pnl += Math.max(0, 1 - used) * move(sl);
    exitPx = sl;
  } else if (status === "closed_tp") {
    exitPx = hits[hits.length - 1]?.price ?? null;
  } else if (hits.length) {
    status = "partial_tp_open";
  }
  let settled = status === "closed_tp" || status === "closed_sl";
  if (!settled && holdExpired) {
    status = "closed_window";
    settled = true;
    closedMs = pathEndMs;
  }
  const closeMs = settled
    ? (closedMs ?? pathEndMs) + PATH_MFE_MAE_BAR_MS
    : Math.min(pathEndMs, lastMs + PATH_MFE_MAE_BAR_MS);
  // MFE / MAE
  let hi = -Infinity;
  let lo = Infinity;
  for (const k of rows) {
    if (k[0] < startBar) continue;
    if (k[0] >= closeMs) break;
    if (k[2] > hi) hi = k[2];
    if (k[3] < lo) lo = k[3];
  }
  const mfe = Number.isFinite(hi) ? (isShort ? ((entry - lo) / entry) * 100 : ((hi - entry) / entry) * 100) : null;
  const mae = Number.isFinite(lo) ? (isShort ? ((entry - hi) / entry) * 100 : ((lo - entry) / entry) * 100) : null;
  let pnlFinal = settled ? r2(pnl + (status === "closed_window" ? Math.max(0, 1 - used) * move(lastClose) : 0)) : null;
  if (status === "closed_window" && pnlFinal == null) {
    pnlFinal = r2(pnl + Math.max(0, 1 - used) * move(lastClose));
  }
  if (status === "closed_window" && slHitMs == null) {
    exitPx = lastClose;
  }
  const pathFirstOut = pathFirstTouchFinalize(pathFirst);
  return {
    tps,
    sl,
    status,
    settled,
    tp_hits: hits.map((h) => ({ tp: h.index + 1, price: h.price, size: h.size, at: fmtCst(h.ms) })),
    sl_hit_at: slHitMs != null ? fmtCst(slHitMs) : "",
    close_ms: settled ? closedMs ?? pathEndMs : null,
    close_at: settled ? fmtCst(closedMs ?? pathEndMs) : "",
    exit_px: exitPx,
    pnl_pct: settled ? pnlFinal : null,
    mark_pnl_pct: settled ? null : r2(pnl + Math.max(0, 1 - used) * move(lastClose)),
    window_settle: status === "closed_window",
    window_hold_h: Math.round(telegramShowRankMaxHoldMs() / 3_600_000),
    mfe_pct: r2(mfe == null ? null : Math.max(0, mfe)),
    mae_pct: r2(mae == null ? null : Math.min(0, mae)),
    mfe_before_mae: pathFirstOut.mfe_before_mae,
    path_mfe_mae_basis: PATH_MFE_MAE_BASIS,
    path_end_at: fmtCst(closeMs),
  };
}

function summarize(rows, key) {
  const done = rows.filter((r) => r[key]?.settled);
  const pnls = done.map((r) => r[key].pnl_pct).filter((x) => x != null);
  const wins = pnls.filter((x) => x > 0.01).length;
  const total = pnls.reduce((s, x) => s + x, 0);
  const mfes = done.map((r) => r[key].mfe_pct).filter((x) => x != null);
  const maes = done.map((r) => r[key].mae_pct).filter((x) => x != null);
  const avg = (a) => (a.length ? r2(a.reduce((s, x) => s + x, 0) / a.length) : null);
  return {
    trades: rows.length,
    settled: done.length,
    unsettled: rows.length - done.length,
    wins,
    losses: pnls.length - wins,
    win_rate: pnls.length ? r2((wins / pnls.length) * 100) : null,
    total_pnl_pct: r2(total),
    avg_pnl_pct: avg(pnls),
    avg_mfe_pct: avg(mfes),
    avg_mae_pct: avg(maes),
  };
}

/**
 * 计算一个频道、一个时间窗口内的两种核算结果。
 * @param {{ channel?: string, fromMs: number, endMs: number, days?: number, outBase?: string, write?: boolean, noFetch?: boolean, cacheOnlyIfPresent?: boolean, log?: (s: string) => void }} opts
 */
export async function computeChannelSettleMethods(opts) {
  const channelKey = opts.channel ?? CHANNEL;
  const END_MS = Number.isFinite(opts.endMs) ? opts.endMs : Date.now();
  const FROM_MS = Number.isFinite(opts.fromMs) ? opts.fromMs : END_MS - DAYS * 86_400_000;
  const DAYS_ = opts.days ?? Math.round(((END_MS - FROM_MS) / 86_400_000) * 100) / 100;
  const prevNoFetch = NO_FETCH;
  const prevCacheOnly = CACHE_ONLY_IF_PRESENT;
  const prevOut = OUT_BASE;
  if (opts.noFetch != null) NO_FETCH = Boolean(opts.noFetch);
  CACHE_ONLY_IF_PRESENT = Boolean(opts.cacheOnlyIfPresent);
  if (opts.outBase) OUT_BASE = opts.outBase;
  try {
    return await computeWindow(channelKey, FROM_MS, END_MS, DAYS_, opts);
  } finally {
    NO_FETCH = prevNoFetch;
    CACHE_ONLY_IF_PRESENT = prevCacheOnly;
    OUT_BASE = prevOut;
  }
}

async function computeWindow(CHANNEL, FROM_MS, END_MS, DAYS, opts = {}) {
  const write = opts.write !== false;
  const log = opts.log ?? ((s) => process.stderr.write(s));
  const ch = resolveChannel(CHANNEL);
  const outDir = path.join(OUT_BASE, encodeURIComponent(ch.name));
  const cacheDir = path.join(OUT_BASE, "_kline_cache");
  fs.mkdirSync(outDir, { recursive: true });
  const msgs = loadMessages(ch.bare);
  const { trades: allTrades, notes } = pairChannelMessages(msgs);
  const trades = allTrades.filter((t) => t.signal_ms >= FROM_MS && t.signal_ms <= END_MS);
  const kStart = FROM_MS - 86_400_000;
  const symbols = [...new Set(trades.map((t) => t.symbol))];
  /** @type {Record<string, any>} */
  const kl = {};
  for (const s of symbols) {
    kl[s] = await loadKlines(s, kStart, END_MS, cacheDir);
    if (write) log(`kline ${s}: ${kl[s].rows?.length ?? 0}${kl[s].error ? " ERR " + kl[s].error : ""}\n`);
  }
  const results = [];
  for (const t of trades) {
    const rows = kl[t.symbol]?.rows ?? [];
    const base = {
      open_msg: t.open_msg,
      signal_at: fmtCst(t.signal_ms),
      symbol: t.symbol,
      side: t.side,
      open_text: t.text,
      levels_msg: t.levels_msg,
      channel_tps: t.tps,
      channel_sl: t.sl,
      fixes: t.fixes,
      channel_updates: t.updates.map((u) => `${fmtCst(u.ts)} ${u.text}`),
    };
    if (!rows.length) {
      results.push({ ...base, skip: `无K线${kl[t.symbol]?.error ? "：" + kl[t.symbol].error : ""}` });
      continue;
    }
    const scale = alignScale(t, rows);
    const ent = resolveEntry(t, rows, scale);
    if (!ent.entered) {
      results.push({ ...base, skip: ent.reason });
      continue;
    }
    const isShort = t.side === "空";
    const entry = ent.price;
    const fixedTps = [0.07, 0.1, 0.2].map((p) => (isShort ? entry * (1 - p) : entry * (1 + p)));
    const fixedSl = isShort ? entry * 1.05 : entry * 0.95;
    const fixed = simulate(rows, ent.ms, entry, isShort, fixedTps, fixedSl, END_MS);
    const cTps = t.tps.map((x) => x * scale).filter((tp) => (isShort ? tp < entry : tp > entry));
    const cSlRaw = t.sl != null ? t.sl * scale : null;
    const cSl = cSlRaw != null && (isShort ? cSlRaw > entry : cSlRaw < entry) ? cSlRaw : null;
    let channel;
    if (!cTps.length && cSl == null) {
      channel = { settled: false, status: "no_channel_levels", pnl_pct: null };
    } else {
      channel = simulate(rows, ent.ms, entry, isShort, cTps, cSl, END_MS);
      channel.dropped_levels = [
        ...t.tps.filter((x) => !cTps.includes(x * scale)).map((x) => `TP ${x} 方向不符`),
        ...(cSlRaw != null && cSl == null ? [`SL ${t.sl} 方向不符`] : []),
      ];
    }
    results.push({
      ...base,
      entry_px: entry,
      entry_at: fmtCst(ent.ms),
      entry_mode: ent.mode,
      price_scale: scale,
      fixed_sl5: fixed,
      channel_tpsl: channel,
    });
  }
  const usable = results.filter((r) => !r.skip);
  const summary = {
    channel: ch.name,
    chat_id: ch.chatId,
    days: DAYS,
    window_cst: { from: fmtCst(FROM_MS), to: fmtCst(END_MS), tz: "UTC+8" },
    messages: msgs.length,
    message_span_cst: msgs.length ? { first: fmtCst(msgs[0].ts), last: fmtCst(msgs[msgs.length - 1].ts) } : null,
    paired_trades_in_window: trades.length,
    simulated: usable.length,
    skipped: results.filter((r) => r.skip).map((r) => ({ open_msg: r.open_msg, symbol: r.symbol, reason: r.skip })),
    fixed_sl5: summarize(usable, "fixed_sl5"),
    channel_tpsl: summarize(usable, "channel_tpsl"),
    untagged_updates_in_window: notes.filter((n) => n.kind === "untagged_update" && n.ts >= FROM_MS && n.ts <= END_MS).length,
    notes: notes.filter((n) => n.kind !== "untagged_update"),
  };
  if (!write) return { summary, trades: results, jsonPath: null, csvPath: null };
  const tag = `${DAYS}d`;
  const jsonPath = path.join(outDir, `${tag}.json`);
  fs.writeFileSync(jsonPath, JSON.stringify({ summary, trades: results }, null, 2));
  const csvPath = path.join(outDir, `${tag}.csv`);
  const head = [
    "open_msg", "signal_at", "symbol", "side", "entry_at", "entry_px",
    "fixed_status", "fixed_close_at", "fixed_pnl_pct", "fixed_mfe_pct", "fixed_mae_pct",
    "channel_tps", "channel_sl", "channel_status", "channel_close_at", "channel_pnl_pct", "channel_mfe_pct", "channel_mae_pct",
    "channel_updates", "skip",
  ];
  const esc = (v) => {
    const s = v == null ? "" : Array.isArray(v) ? v.join(" | ") : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [head.join(",")];
  for (const r of results) {
    const f = r.fixed_sl5 ?? {};
    const c = r.channel_tpsl ?? {};
    lines.push([
      r.open_msg, r.signal_at, r.symbol, r.side, r.entry_at, r.entry_px,
      f.status, f.close_at, f.pnl_pct, f.mfe_pct, f.mae_pct,
      r.channel_tps, r.channel_sl, c.status, c.close_at, c.pnl_pct, c.mfe_pct, c.mae_pct,
      r.channel_updates, r.skip,
    ].map(esc).join(","));
  }
  fs.writeFileSync(csvPath, "\ufeff" + lines.join("\n"));
  return { summary, trades: results, jsonPath, csvPath };
}

async function main() {
  const { summary, jsonPath, csvPath } = await computeChannelSettleMethods({
    channel: CHANNEL,
    fromMs: FROM_MS,
    endMs: END_MS,
    days: DAYS,
    write: true,
  });
  console.log(JSON.stringify(summary, null, 2));
  console.log(`JSON: ${jsonPath}`);
  console.log(`CSV:  ${csvPath}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(() => process.exit(0)).catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
