/**
 * 巨鲸主动列表拉取节奏：每小时随机 3–10 次（约 6–20 分钟一次），带抖动，避免整点节拍。
 * 官网前端列表接口是进页/切频道才拉；本地已有数据时，实时以 WebSocket 增量为主，HTTP 仅作兜底。
 */
export const KOLVIP_LIST_FETCH_PER_HOUR_MIN = 3;
export const KOLVIP_LIST_FETCH_PER_HOUR_MAX = 10;
export const KOLVIP_CHANNEL_DELAY_MIN_MS = 1000;
export const KOLVIP_CHANNEL_DELAY_JITTER_MS = 800;

/**
 * @param {{ minPerHour?: number, maxPerHour?: number, random?: () => number }} [opts]
 * @returns {number} 下次列表拉取等待毫秒
 */
export function nextKolvipListFetchDelayMs(opts = {}) {
  const minH = Math.max(1, Number(opts.minPerHour) || KOLVIP_LIST_FETCH_PER_HOUR_MIN);
  const maxH = Math.max(minH, Number(opts.maxPerHour) || KOLVIP_LIST_FETCH_PER_HOUR_MAX);
  const rng = typeof opts.random === "function" ? opts.random : Math.random;
  const perHour = minH + rng() * (maxH - minH);
  const ms = Math.round(3_600_000 / perHour);
  const lo = Math.round(3_600_000 / maxH);
  const hi = Math.round(3_600_000 / minH);
  return Math.min(hi, Math.max(lo, ms));
}

/**
 * 频道之间的间隔：至少 1 秒，再加抖动。
 * @param {number} [baseMs]
 * @param {() => number} [random]
 */
export function kolvipChannelSpacingMs(baseMs = KOLVIP_CHANNEL_DELAY_MIN_MS, random = Math.random) {
  const base = Math.max(KOLVIP_CHANNEL_DELAY_MIN_MS, Number(baseMs) || KOLVIP_CHANNEL_DELAY_MIN_MS);
  const jitter = Math.floor(random() * (KOLVIP_CHANNEL_DELAY_JITTER_MS + 1));
  return base + jitter;
}

/**
 * 按随机间隔循环调度；返回取消函数。
 * @param {() => void | Promise<void>} tick
 * @param {{ minPerHour?: number, maxPerHour?: number, delayMs?: (opts?: object) => number }} [opts]
 */
export function startKolvipRandomHourlyTimer(tick, opts = {}) {
  let timer = null;
  let stopped = false;
  const baseDelayFn = opts.delayMs || nextKolvipListFetchDelayMs;

  const delayFn = (args) => {
    const raw = baseDelayFn(args);
    if (!opts.quiet) return raw;
    return applyKolvipHttpQuietToDelayMs(raw, opts.now ?? new Date(), {
      ...opts.quiet,
      random: opts.random,
    });
  };

  const schedule = () => {
    if (stopped) return;
    const ms = delayFn({ minPerHour: opts.minPerHour, maxPerHour: opts.maxPerHour });
    timer = setTimeout(() => {
      timer = null;
      void Promise.resolve()
        .then(() => tick())
        .catch(() => {})
        .finally(() => schedule());
    }, ms);
  };

  schedule();
  return () => {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  };
}


/** 00:00–09:00（默认 Asia/Hong_Kong）停止精选/胜率 HTTP 列表，仅保留 WebSocket */
export const KOLVIP_HTTP_QUIET_TZ_DEFAULT = "Asia/Hong_Kong";
export const KOLVIP_HTTP_QUIET_START_HOUR_DEFAULT = 0;
export const KOLVIP_HTTP_QUIET_END_HOUR_DEFAULT = 9;

function clampHour(n, fallback) {
  const v = Number(n);
  if (!Number.isFinite(v)) return fallback;
  const h = Math.trunc(v);
  if (h < 0 || h > 23) return fallback;
  return h;
}

/**
 * @param {Date} now
 * @param {string} [timezone]
 */
export function hourInTimeZone(now, timezone = KOLVIP_HTTP_QUIET_TZ_DEFAULT) {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone || KOLVIP_HTTP_QUIET_TZ_DEFAULT,
    hour: "numeric",
    hourCycle: "h23",
  });
  return Number(fmt.format(now));
}

/**
 * @param {Date} now
 * @param {string} [timezone]
 */
export function zonedTimeParts(now, timezone = KOLVIP_HTTP_QUIET_TZ_DEFAULT) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone || KOLVIP_HTTP_QUIET_TZ_DEFAULT,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

function tzOffsetMs(date, timeZone) {
  const p = zonedTimeParts(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - date.getTime();
}

function zonedLocalToUtcMs(timeZone, year, month, day, hour, minute = 0, second = 0) {
  const guess = Date.UTC(year, month - 1, day, hour, minute, second);
  const offset = tzOffsetMs(new Date(guess), timeZone);
  let utc = guess - offset;
  const offset2 = tzOffsetMs(new Date(utc), timeZone);
  if (offset2 !== offset) utc = guess - offset2;
  return utc;
}

/** @param {{ enabled?: boolean, timezone?: string, startHour?: number, endHour?: number }} [opts] */
export function resolveKolvipHttpQuietOpts(opts = {}) {
  const enabled = opts.enabled !== false;
  const timezone = String(opts.timezone || KOLVIP_HTTP_QUIET_TZ_DEFAULT).trim() || KOLVIP_HTTP_QUIET_TZ_DEFAULT;
  const startHour = clampHour(opts.startHour, KOLVIP_HTTP_QUIET_START_HOUR_DEFAULT);
  const endHour = clampHour(opts.endHour, KOLVIP_HTTP_QUIET_END_HOUR_DEFAULT);
  return { enabled, timezone, startHour, endHour };
}

/**
 * 半开区间 [start, end)。start===end 视为关闭窗口。
 * @param {Date} [now]
 * @param {{ enabled?: boolean, timezone?: string, startHour?: number, endHour?: number }} [opts]
 */
export function isKolvipHttpQuietHours(now = new Date(), opts = {}) {
  const q = resolveKolvipHttpQuietOpts(opts);
  if (!q.enabled || q.startHour === q.endHour) return false;
  const hour = hourInTimeZone(now, q.timezone);
  if (q.startHour < q.endHour) return hour >= q.startHour && hour < q.endHour;
  return hour >= q.startHour || hour < q.endHour;
}

/**
 * 若当前在静默窗口内，返回距窗口结束（默认 09:00）的毫秒；否则 0。
 * @param {Date} [now]
 * @param {{ enabled?: boolean, timezone?: string, startHour?: number, endHour?: number }} [opts]
 */
export function msUntilKolvipHttpQuietEnd(now = new Date(), opts = {}) {
  const q = resolveKolvipHttpQuietOpts(opts);
  if (!isKolvipHttpQuietHours(now, q)) return 0;
  const wall = zonedTimeParts(now, q.timezone);
  let target = zonedLocalToUtcMs(q.timezone, wall.year, wall.month, wall.day, q.endHour, 0, 0);
  if (target <= now.getTime()) {
    const noon = zonedLocalToUtcMs(q.timezone, wall.year, wall.month, wall.day, 12, 0, 0);
    const next = zonedTimeParts(new Date(noon + 24 * 60 * 60 * 1000), q.timezone);
    target = zonedLocalToUtcMs(q.timezone, next.year, next.month, next.day, q.endHour, 0, 0);
  }
  return Math.max(0, target - now.getTime());
}

/**
 * 已在或将落入静默窗口时，改等到窗口结束（09:00）再恢复；可加短抖动避免整点齐发。
 * @param {number} delayMs
 * @param {Date} [now]
 * @param {{ enabled?: boolean, timezone?: string, startHour?: number, endHour?: number, random?: () => number, resumeJitterMs?: number }} [opts]
 */
export function applyKolvipHttpQuietToDelayMs(delayMs, now = new Date(), opts = {}) {
  const q = resolveKolvipHttpQuietOpts(opts);
  const rng = typeof opts.random === "function" ? opts.random : Math.random;
  const parsedJitter = Number(opts.resumeJitterMs);
  const jitterMax = Number.isFinite(parsedJitter) ? Math.max(0, parsedJitter) : 120_000;
  const jitter = jitterMax > 0 ? Math.round(rng() * jitterMax) : 0;
  const untilEnd = msUntilKolvipHttpQuietEnd(now, q);
  if (untilEnd > 0) return untilEnd + jitter;
  const d = Math.max(0, Number(delayMs) || 0);
  const then = new Date(now.getTime() + d);
  if (isKolvipHttpQuietHours(then, q)) {
    return d + msUntilKolvipHttpQuietEnd(then, q) + jitter;
  }
  return d;
}

/** @param {{ kolvipHttpQuietEnabled?: boolean, kolvipHttpQuietTimezone?: string, kolvipHttpQuietStartHour?: number, kolvipHttpQuietEndHour?: number }} [cfg] */
export function kolvipHttpQuietOptsFromConfig(cfg = {}) {
  return resolveKolvipHttpQuietOpts({
    enabled: cfg.kolvipHttpQuietEnabled,
    timezone: cfg.kolvipHttpQuietTimezone,
    startHour: cfg.kolvipHttpQuietStartHour,
    endHour: cfg.kolvipHttpQuietEndHour,
  });
}
