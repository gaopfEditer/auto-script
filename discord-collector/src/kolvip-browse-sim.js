/**
 * 稀疏模拟官网用户浏览：偶然打开胜率榜 topN 或侧栏第 N 个频道。
 * 只调用官网打开这些界面时会发的接口（/webu/sig/rank、/webu/sig/blogger、/webu/messages）。
 * 晚上（默认 Asia/Hong_Kong 23:00–08:00）频率可以接近空闲；实时仍靠 WebSocket 增量。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { buildKolvipApiClient } from "./kolvip-api-fetch.js";
import { kolvipApiFetchChannelMessages, kolvipApiSigBlogger, kolvipApiSigRank } from "./kolvip-api-client.js";
import { isKolvipAuthPaused } from "./kolvip-auth-gate.js";
import {
  isKolvipHttpQuietHours,
  applyKolvipHttpQuietToDelayMs,
  msUntilKolvipHttpQuietEnd,
  kolvipHttpQuietOptsFromConfig,
} from "./kolvip-schedule.js";
import { getKolvipChannelMappings } from "./kolvip-cdp-config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const KOLVIP_BROWSE_SIM_DEFAULT_FILE = path.join(
  __dirname,
  "..",
  "config",
  "kolvip-browse-sim.json"
);

export const KOLVIP_BROWSE_SIM_DEFAULTS = {
  enabled: true,
  timezone: "Asia/Hong_Kong",
  nightStartHour: 23,
  nightEndHour: 8,
  dayActionsPerHourMin: 1,
  dayActionsPerHourMax: 3,
  nightActionsPerHourMin: 0,
  nightActionsPerHourMax: 1,
  stayMsMin: 8_000,
  stayMsMax: 60_000,
  actions: ["top1", "top2", "channel1", "channel2"],
  historyLimit: 50,
  sigRange: "30",
};

/**
 * @param {string} [filePath]
 */
export function loadKolvipBrowseSimFile(filePath = "") {
  const p = String(filePath || config.kolvipBrowseSimFile || KOLVIP_BROWSE_SIM_DEFAULT_FILE);
  try {
    const raw = fs.readFileSync(p, "utf8");
    const j = JSON.parse(raw);
    return j && typeof j === "object" ? j : {};
  } catch {
    return {};
  }
}

function envFlag(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === "") return fallback;
  return !["0", "false", "no", "off"].includes(String(raw).trim().toLowerCase());
}

function envNumber(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function envString(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === "") return fallback;
  return String(raw).trim();
}

/**
 * 文件默认值 + 配置文件 + 环境变量（环境变量优先，便于临时开关）。
 * @param {{ file?: Record<string, unknown>, env?: NodeJS.ProcessEnv }} [opts]
 */
export function resolveKolvipBrowseSimConfig(opts = {}) {
  const file = opts.file ?? loadKolvipBrowseSimFile();
  const base = { ...KOLVIP_BROWSE_SIM_DEFAULTS, ...file };
  const actionsRaw = envString("KOLVIP_BROWSE_ACTIONS", "") || (base.actions || []).join(",");
  const actions = String(actionsRaw)
    .split(/[,\s]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return {
    enabled: envFlag("KOLVIP_BROWSE_SIM_ENABLED", base.enabled !== false),
    timezone: envString("KOLVIP_BROWSE_TZ", base.timezone || "Asia/Hong_Kong"),
    nightStartHour: clampHour(envNumber("KOLVIP_BROWSE_NIGHT_START", base.nightStartHour)),
    nightEndHour: clampHour(envNumber("KOLVIP_BROWSE_NIGHT_END", base.nightEndHour)),
    dayActionsPerHourMin: Math.max(0, Number(envNumber("KOLVIP_BROWSE_DAY_PER_HOUR_MIN", base.dayActionsPerHourMin)) || 0),
    dayActionsPerHourMax: Math.max(0, Number(envNumber("KOLVIP_BROWSE_DAY_PER_HOUR_MAX", base.dayActionsPerHourMax)) || 0),
    nightActionsPerHourMin: Math.max(0, Number(envNumber("KOLVIP_BROWSE_NIGHT_PER_HOUR_MIN", base.nightActionsPerHourMin)) || 0),
    nightActionsPerHourMax: Math.max(0, Number(envNumber("KOLVIP_BROWSE_NIGHT_PER_HOUR_MAX", base.nightActionsPerHourMax)) || 0),
    stayMsMin: Math.max(0, Number(envNumber("KOLVIP_BROWSE_STAY_MS_MIN", base.stayMsMin)) || 0),
    stayMsMax: Math.max(0, Number(envNumber("KOLVIP_BROWSE_STAY_MS_MAX", base.stayMsMax)) || 0),
    actions: actions.length ? actions : [...KOLVIP_BROWSE_SIM_DEFAULTS.actions],
    historyLimit: Math.min(150, Math.max(10, Number(envNumber("KOLVIP_BROWSE_HISTORY_LIMIT", base.historyLimit)) || 50)),
    sigRange: String(envString("KOLVIP_BROWSE_SIG_RANGE", base.sigRange || "30") || "30"),
  };
}

function clampHour(n) {
  const h = Number(n);
  if (!Number.isFinite(h)) return 0;
  return Math.min(23, Math.max(0, Math.trunc(h)));
}

/** @param {Date} now @param {{ timezone?: string }} cfg */
export function hourInTimeZone(now, timezone = "Asia/Hong_Kong") {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone || "Asia/Hong_Kong",
    hour: "numeric",
    hourCycle: "h23",
  });
  return Number(fmt.format(now));
}

/**
 * 夜间窗口：start < end 为同日（如 0–8）；start > end 为跨日（如 23–8）。
 * @param {Date} now
 * @param {{ timezone?: string, nightStartHour?: number, nightEndHour?: number }} cfg
 */
export function isKolvipBrowseNight(now, cfg) {
  const hour = hourInTimeZone(now, cfg.timezone);
  const start = clampHour(cfg.nightStartHour);
  const end = clampHour(cfg.nightEndHour);
  if (start === end) return false;
  if (start < end) return hour >= start && hour < end;
  return hour >= start || hour < end;
}

/**
 * @param {ReturnType<typeof resolveKolvipBrowseSimConfig>} cfg
 * @param {Date} now
 * @param {() => number} [random]
 */
export function nextKolvipBrowseDelayMs(cfg, now = new Date(), random = Math.random) {
  const night = isKolvipBrowseNight(now, cfg);
  const minH = night ? cfg.nightActionsPerHourMin : cfg.dayActionsPerHourMin;
  const maxH = Math.max(minH, night ? cfg.nightActionsPerHourMax : cfg.dayActionsPerHourMax);
  if (maxH <= 0) {
    return Math.round(30 * 60_000 + random() * 30 * 60_000);
  }
  const perHour = minH + random() * (maxH - minH);
  if (perHour <= 0.05) {
    return Math.round(40 * 60_000 + random() * 20 * 60_000);
  }
  return Math.round(3_600_000 / perHour);
}

/**
 * @param {ReturnType<typeof resolveKolvipBrowseSimConfig>} cfg
 * @param {() => number} [random]
 */
export function nextKolvipBrowseStayMs(cfg, random = Math.random) {
  const lo = Math.min(cfg.stayMsMin, cfg.stayMsMax);
  const hi = Math.max(cfg.stayMsMin, cfg.stayMsMax);
  if (hi <= 0) return 0;
  return Math.round(lo + random() * (hi - lo));
}

/**
 * @param {string} action
 * @returns {{ kind: 'top'|'channel', index: number } | null}
 */
export function parseKolvipBrowseAction(action) {
  const s = String(action || "").trim().toLowerCase();
  const top = s.match(/^top(\d+)$/);
  if (top) return { kind: "top", index: Number(top[1]) };
  const ch = s.match(/^channel(\d+)$/) || s.match(/^ch(\d+)$/) || s.match(/^频道(\d+)$/);
  if (ch) return { kind: "channel", index: Number(ch[1]) };
  return null;
}

/**
 * @param {ReturnType<typeof resolveKolvipBrowseSimConfig>} cfg
 * @param {() => number} [random]
 */
export function pickKolvipBrowseAction(cfg, random = Math.random) {
  const list = (cfg.actions || []).map(parseKolvipBrowseAction).filter(Boolean);
  if (!list.length) return null;
  return list[Math.min(list.length - 1, Math.floor(random() * list.length))];
}

function namesFromRank(rankPayload) {
  if (!rankPayload || typeof rankPayload !== "object") return [];
  const list = /** @type {{ list?: unknown[] }} */ (rankPayload).list;
  if (!Array.isArray(list)) return [];
  const names = [];
  const seen = new Set();
  for (const row of list) {
    if (!row || typeof row !== "object") continue;
    const n = String(/** @type {{ name?: string }} */ (row).name ?? "").trim();
    if (!n || seen.has(n)) continue;
    seen.add(n);
    names.push(n);
  }
  return names;
}

/**
 * @param {{
 *   log: ReturnType<typeof import("./logger.js").createLogger>,
 *   loadConfig?: () => ReturnType<typeof resolveKolvipBrowseSimConfig>,
 * }} deps
 */
export function createKolvipBrowseSim(deps) {
  const log = deps.log;
  let timer = null;
  let stopped = true;

  function cfgNow() {
    return deps.loadConfig ? deps.loadConfig() : resolveKolvipBrowseSimConfig();
  }

  async function runAction(cfg) {
    if (isKolvipHttpQuietHours(new Date(), kolvipHttpQuietOptsFromConfig(config))) {
      const ms = msUntilKolvipHttpQuietEnd(new Date(), kolvipHttpQuietOptsFromConfig(config));
      log.info(
        `模拟浏览跳过：夜间静默窗口（${config.kolvipHttpQuietStartHour}:00–${config.kolvipHttpQuietEndHour}:00）不打列表/胜率接口，仅保留 WS，约 ${Math.round(ms / 1000)}s 后恢复`
      );
      return { ok: false, skipped: "http_quiet" };
    }
    if (isKolvipAuthPaused()) {
      log.info("模拟浏览跳过：登录已失效");
      return { ok: false, skipped: "auth_paused" };
    }
    const picked = pickKolvipBrowseAction(cfg);
    if (!picked) return { ok: false, skipped: "no_action" };
    const { client } = await buildKolvipApiClient(log);
    if (picked.kind === "channel") {
      const channels = getKolvipChannelMappings();
      const ch = channels[picked.index - 1];
      if (!ch) {
        log.info(`模拟浏览：没有频道${picked.index}，已跳过`);
        return { ok: false, skipped: "no_channel" };
      }
      const raw = await kolvipApiFetchChannelMessages(client, ch.kolvipChannelId, {
        beforeId: 0,
        limit: cfg.historyLimit,
      });
      const n = Array.isArray(raw) ? raw.length : 0;
      log.info(
        `模拟浏览：打开频道${picked.index}（${ch.logicName} ch=${ch.kolvipChannelId}），官网 history 可见 ${n} 条`
      );
      return { ok: true, kind: "channel", index: picked.index, name: ch.logicName, fetched: n };
    }
    const rank = await kolvipApiSigRank(client, cfg.sigRange);
    const names = namesFromRank(rank);
    const name = names[picked.index - 1];
    if (!name) {
      log.info(`模拟浏览：胜率榜没有 top${picked.index}，已跳过`);
      return { ok: false, skipped: "no_top" };
    }
    await kolvipApiSigBlogger(client, name, cfg.sigRange);
    log.info(`模拟浏览：打开胜率榜 top${picked.index}（${name}，range=${cfg.sigRange}）`);
    return { ok: true, kind: "top", index: picked.index, name };
  }

  function schedule() {
    if (stopped) return;
    const cfg = cfgNow();
    if (!cfg.enabled) {
      timer = setTimeout(schedule, 30 * 60_000);
      return;
    }
    const rawDelay = nextKolvipBrowseDelayMs(cfg, new Date());
    const delay = applyKolvipHttpQuietToDelayMs(
      rawDelay,
      new Date(),
      kolvipHttpQuietOptsFromConfig(config)
    );
    const quiet = isKolvipHttpQuietHours(new Date(), kolvipHttpQuietOptsFromConfig(config)) || delay > rawDelay;
    const night = isKolvipBrowseNight(new Date(), cfg);
    const phase = quiet
      ? "列表静默至恢复点"
      : night
        ? "夜间低活跃"
        : "日间";
    log.info(
      `模拟浏览：下次约 ${Math.round(delay / 1000)}s 后（${phase}，香港时区 ${cfg.timezone}）`
    );
    timer = setTimeout(() => {
      void (async () => {
        if (stopped) return;
        const latest = cfgNow();
        if (!latest.enabled || isKolvipAuthPaused()) {
          schedule();
          return;
        }
        if (isKolvipHttpQuietHours(new Date(), kolvipHttpQuietOptsFromConfig(config))) {
          schedule();
          return;
        }
        try {
          await runAction(latest);
        } catch (e) {
          log.warn(`模拟浏览失败: ${/** @type {Error} */ (e).message}`);
        }
        if (stopped) return;
        const stay = nextKolvipBrowseStayMs(latest);
        if (stay > 0) {
          log.info(`模拟浏览：停留 ${Math.round(stay / 1000)}s`);
          timer = setTimeout(schedule, stay);
        } else {
          schedule();
        }
      })();
    }, delay);
  }

  function start() {
    stopped = false;
    const cfg = cfgNow();
    if (!cfg.enabled) {
      log.info("模拟浏览已关闭（KOLVIP_BROWSE_SIM_ENABLED=0 或配置 enabled=false）");
      return;
    }
    log.info(
      `模拟浏览已启动：日间 ${cfg.dayActionsPerHourMin}–${cfg.dayActionsPerHourMax} 次/小时，夜间 ${cfg.nightActionsPerHourMin}–${cfg.nightActionsPerHourMax} 次/小时（${cfg.timezone} ${cfg.nightStartHour}:00–${cfg.nightEndHour}:00），动作 ${cfg.actions.join("、")}`
    );
    schedule();
  }

  function stop() {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return { start, stop, runAction, cfgNow };
}
