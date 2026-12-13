import { fetchCopyLeadProfile } from "./copyLeadProfileApi.js";
import { readJsonResponse } from "./httpJson.js";
import { contentAccessRequestHeaders } from "./httpAccessHeaders.js";

const STORE_KEY = "copy-lead-portrait-cache-v1";
export const PORTRAIT_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** @type {Record<string, any>} */
let memory = null;
const listeners = new Set();

/** @type {{ name: string, range: string }[]} */
let queue = [];
let running = false;
let idleHandle = 0;
let generation = 0;

function cacheKey(name, range) {
  return `${String(range || "30")}::${String(name || "").trim()}`;
}

function loadStore() {
  if (memory) return memory;
  try {
    const raw = localStorage.getItem(STORE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    memory = parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    memory = {};
  }
  return memory;
}

function persistStore() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(memory || {}));
  } catch {
    /* quota or private mode: memory cache still works for this page */
  }
}

function notify(key) {
  for (const fn of listeners) {
    try {
      fn(key);
    } catch {
      /* ignore listener errors */
    }
  }
}

export function onPortraitCacheUpdate(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function readPortraitCache(name, range = "30") {
  const key = cacheKey(name, range);
  const hit = loadStore()[key];
  if (!hit || typeof hit !== "object" || !hit.profile) return null;
  return hit;
}

export function portraitCacheIsFresh(entry, now = Date.now()) {
  const at = Number(entry?.computedAt);
  return Number.isFinite(at) && now - at < PORTRAIT_CACHE_MAX_AGE_MS;
}

function median(nums) {
  if (!nums.length) return null;
  const a = [...nums].sort((x, y) => x - y);
  const mid = Math.floor(a.length / 2);
  const v = a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
  return Math.round(v * 100) / 100;
}

function coinOf(row) {
  const c = String(row?.coin || "").trim();
  if (c) return c.replace(/USDT$/i, "");
  return String(row?.symbol || "").trim().replace(/USDT$/i, "");
}

export function summarizePortraitTrades(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const counts = new Map();
  for (const row of list) {
    const coin = coinOf(row);
    if (!coin) continue;
    counts.set(coin, (counts.get(coin) || 0) + 1);
  }
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const coinPreference = total
    ? [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .slice(0, 3)
        .map(([coin, n]) => `${coin} ${Math.round((n / total) * 100)}%`)
        .join(" · ")
    : "暂无";

  const wins = [];
  const losses = [];
  for (const row of list) {
    if (row?.settled === false || row?.status === "open") continue;
    const v = Number(row?.pnl_pct);
    if (!Number.isFinite(v) || v === 0) continue;
    if (v > 0) wins.push(v);
    else losses.push(Math.abs(v));
  }
  const tp = median(wins);
  const sl = median(losses);
  return {
    coinPreference,
    tp: tp == null ? "暂无盈利样本" : `+${tp}%`,
    sl: sl == null ? "暂无亏损样本" : `-${sl}%`,
    note: `按实际平仓收益的中位数（盈利 ${wins.length} 笔，亏损 ${losses.length} 笔）。带单记录没有交易员自己挂的止盈止损价。`,
  };
}

async function fetchBloggerTrades(name, range) {
  const q = new URLSearchParams({
    name,
    range: String(range || "30"),
    sigSource: "binance_copy",
    sources: "copy",
  });
  const res = await fetch(`/api/kolvip/sig/blogger?${q}`, {
    cache: "no-store",
    headers: contentAccessRequestHeaders(),
  });
  const j = await readJsonResponse(res, "加载带单明细失败");
  const hist = Array.isArray(j?.history) ? j.history : [];
  const open = Array.isArray(j?.open) ? j.open : [];
  return [...hist, ...open];
}

/** @type {Map<string, Promise<any>>} */
const inflight = new Map();

export function computePortraitCache(name, range = "30") {
  const n = String(name || "").trim();
  const r = String(range || "30");
  const key = cacheKey(n, r);
  if (!n) return Promise.resolve(null);
  if (inflight.has(key)) return inflight.get(key);
  const job = (async () => {
    const profileRes = await fetchCopyLeadProfile(n, r);
    if (!profileRes?.ok || !profileRes.profile) {
      throw new Error(profileRes?.error || "暂无画像");
    }
    let trades = [];
    try {
      trades = await fetchBloggerTrades(n, r);
    } catch {
      trades = [];
    }
    const stats = summarizePortraitTrades(trades);
    const entry = {
      computedAt: Date.now(),
      name: n,
      range: r,
      profile: profileRes.profile,
      ...stats,
    };
    const store = loadStore();
    store[key] = entry;
    persistStore();
    notify(key);
    return entry;
  })().finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, job);
  return job;
}

function scheduleIdle(fn) {
  if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
    idleHandle = window.requestIdleCallback(() => fn(), { timeout: 1200 });
  } else {
    idleHandle = window.setTimeout(fn, 200);
  }
}

async function pump(gen) {
  if (running) return;
  running = true;
  try {
    while (queue.length && gen === generation) {
      const next = queue.shift();
      if (!next) break;
      const cached = readPortraitCache(next.name, next.range);
      if (cached && portraitCacheIsFresh(cached)) continue;
      try {
        await computePortraitCache(next.name, next.range);
      } catch {
        /* keep going; hover can retry this one */
      }
      await new Promise((resolve) => scheduleIdle(resolve));
    }
  } finally {
    running = false;
    if (queue.length && gen === generation) void pump(gen);
  }
}

/**
 * 页面空闲时统计榜单上的实时带单画像，并写入本地缓存。
 * 缓存未满 7 天的条目跳过。
 * @param {string[]} names
 * @param {string} range
 */
export function scheduleIdlePortraitStats(names, range = "30") {
  const r = String(range || "30");
  const uniq = [];
  const seen = new Set();
  for (const raw of names || []) {
    const n = String(raw || "").trim();
    if (!n || seen.has(n)) continue;
    seen.add(n);
    uniq.push(n);
  }
  generation += 1;
  const gen = generation;
  const pending = uniq
    .filter((n) => {
      const cached = readPortraitCache(n, r);
      return !cached || !portraitCacheIsFresh(cached);
    })
    .map((n) => ({ name: n, range: r }));
  const keep = queue.filter((item) => item.range !== r);
  queue = [...pending, ...keep];
  if (!queue.length) return;
  scheduleIdle(() => void pump(gen));
}

/** 悬停到尚未缓存的带单员时，把它插到闲时队列最前并立刻开始算。 */
export function prioritizePortraitStats(name, range = "30") {
  const n = String(name || "").trim();
  const r = String(range || "30");
  if (!n) return Promise.resolve(readPortraitCache(n, r));
  const cached = readPortraitCache(n, r);
  if (cached && portraitCacheIsFresh(cached)) return Promise.resolve(cached);
  queue = queue.filter((item) => !(item.name === n && item.range === r));
  return computePortraitCache(n, r).catch(() => cached || null);
}
