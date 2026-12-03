/**
 * 社区/前端访问防御监测：记录本站 API 访问（不含 token），供管理端分析异常读取。
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DB = path.join(__dirname, "..", "data", "community-access.sqlite");

const SCRIPT_UA_RE =
  /\b(curl|wget|python-requests|python-urllib|go-http-client|httpie|scrapy|httpclient|okhttp|libwww|java\/|phantomjs|headlesschrome|playwright|puppeteer|axios\/0|node-fetch|undici|postmanruntime|insomnia|powershell|http_request2)\b/i;

const SKIP_PREFIXES = [
  "/api/health",
  "/api/community/admin/behavior",
  "/community-avatars",
  "/telegram-avatars",
  "/kolvip-avatars",
  "/telegram-media",
  "/tg-priority",
];

const SKIP_EXACT = new Set(["/favicon.jpg", "/favicon.ico", "/robots.txt"]);

const DATA_PATH_RE =
  /^\/api\/(community|cards|v1\/cards|discord\/signal|telegram\/live|kolvip)/i;

export const COMMUNITY_ACCESS_WINDOW_MS = 24 * 60 * 60 * 1000;
export const COMMUNITY_ACCESS_HIGH_RATE_PER_MIN = 40;
export const COMMUNITY_ACCESS_HOURLY_BURST = 200;
export const COMMUNITY_ACCESS_ANON_REPEAT_PER_HOUR = 80;
export const COMMUNITY_ACCESS_SESSION_CHURN = 5;

/** @param {string} ua */
export function classifyCommunityAccessUa(ua) {
  const s = String(ua ?? "").trim();
  if (!s) return "empty";
  if (SCRIPT_UA_RE.test(s)) return "script";
  if (/mozilla\/|safari\/|chrome\/|firefox\/|edg\/|applewebkit/i.test(s)) return "browser";
  return "other";
}

/** @param {import("express").Request} [req] */
export function communityAccessClientIp(req) {
  const fwd = String(req?.headers?.["x-forwarded-for"] ?? "")
    .split(",")[0]
    .trim();
  const raw = fwd || req?.socket?.remoteAddress || req?.ip || "";
  return String(raw).replace(/^::ffff:/, "").slice(0, 64);
}

/** 会话指纹：单向短哈希，不可还原 token */
export function communityAccessSessionFp(token) {
  const t = String(token ?? "").trim();
  if (!t) return "";
  return createHash("sha256").update(t).digest("hex").slice(0, 16);
}

/** @param {import("express").Request} req */
export function shouldLogCommunityAccess(req) {
  const method = String(req?.method || "GET").toUpperCase();
  if (method === "OPTIONS" || method === "HEAD") return false;
  const rawPath = String(req?.path || req?.url || "").split("?")[0];
  if (!rawPath || SKIP_EXACT.has(rawPath)) return false;
  if (rawPath.startsWith("/assets/")) return false;
  for (const p of SKIP_PREFIXES) {
    if (rawPath === p || rawPath.startsWith(`${p}/`)) return false;
  }
  if (rawPath.startsWith("/api/")) return true;
  // 记录前端页面进入（不含静态资源），便于对比「只打 API 不打开页面」
  if (method === "GET" && !path.extname(rawPath)) return true;
  return false;
}

function tokenOf(req) {
  const h = String(req?.headers?.["x-community-token"] ?? "").trim();
  if (h) return h;
  const auth = String(req?.headers?.authorization ?? "");
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
}

/**
 * @param {Array<{ ts: number, ip: string, path: string, method: string, status: number, memberId: number|null, sessionFp: string, uaKind: string, userAgent: string }>} events
 * @param {{ now?: number, windowMs?: number }} [opts]
 */
export function analyzeCommunityAccessEvents(events, opts = {}) {
  const now = opts.now ?? Date.now();
  const windowMs = opts.windowMs ?? COMMUNITY_ACCESS_WINDOW_MS;
  const from = now - windowMs;
  const rows = (events || []).filter((e) => Number(e.ts) >= from);
  const byIpMin = new Map();
  const byIpHour = new Map();
  const byIpHourAnon = new Map();
  const byIpHourFp = new Map();
  const byIpHourPaths = new Map();

  for (const e of rows) {
    const ip = e.ip || "unknown";
    const minKey = `${ip}|${Math.floor(e.ts / 60_000)}`;
    const hourKey = `${ip}|${Math.floor(e.ts / 3_600_000)}`;
    byIpMin.set(minKey, (byIpMin.get(minKey) || 0) + 1);
    byIpHour.set(hourKey, (byIpHour.get(hourKey) || 0) + 1);
    if (!e.memberId && !e.sessionFp && String(e.path || "").startsWith("/api/")) {
      byIpHourAnon.set(hourKey, (byIpHourAnon.get(hourKey) || 0) + 1);
    }
    if (e.sessionFp) {
      if (!byIpHourFp.has(hourKey)) byIpHourFp.set(hourKey, new Set());
      byIpHourFp.get(hourKey).add(e.sessionFp);
    }
    if (!byIpHourPaths.has(hourKey)) byIpHourPaths.set(hourKey, new Set());
    byIpHourPaths.get(hourKey).add(`${e.method} ${e.path}`);
  }

  /** @param {typeof rows[0]} e */
  function flagsFor(e) {
    const flags = [];
    const ip = e.ip || "unknown";
    const minKey = `${ip}|${Math.floor(e.ts / 60_000)}`;
    const hourKey = `${ip}|${Math.floor(e.ts / 3_600_000)}`;
    if ((byIpMin.get(minKey) || 0) >= COMMUNITY_ACCESS_HIGH_RATE_PER_MIN) flags.push("高频");
    if ((byIpHour.get(hourKey) || 0) >= COMMUNITY_ACCESS_HOURLY_BURST) flags.push("小时突增");
    if ((byIpHourAnon.get(hourKey) || 0) >= COMMUNITY_ACCESS_ANON_REPEAT_PER_HOUR) {
      flags.push("匿名反复拉取");
    }
    if (e.uaKind === "script" || e.uaKind === "empty") flags.push("脚本特征");
    if ((byIpHourFp.get(hourKey)?.size || 0) >= COMMUNITY_ACCESS_SESSION_CHURN) {
      flags.push("会话切换异常");
    }
    if ((byIpHourPaths.get(hourKey)?.size || 0) >= 30) flags.push("路径扫描");
    const p = String(e.path || "");
    if (p.startsWith("/api/community/admin") && e.status === 403) flags.push("越权探测");
    if (DATA_PATH_RE.test(p) && (byIpMin.get(minKey) || 0) >= 20) flags.push("数据接口连打");
    return flags;
  }

  const annotated = rows
    .map((e) => ({ ...e, flags: flagsFor(e) }))
    .sort((a, b) => b.ts - a.ts);

  const flagged = annotated.filter((e) => e.flags.length > 0);
  const uniqueIps = new Set(rows.map((e) => e.ip || "unknown"));
  const uniqueMembers = new Set(rows.filter((e) => e.memberId).map((e) => e.memberId));
  const anonymous = rows.filter((e) => !e.memberId && !e.sessionFp && String(e.path || "").startsWith("/api/")).length;

  const tz = "Asia/Hong_Kong";
  const hourlyMap = new Map();
  for (const e of annotated) {
    const hour = new Intl.DateTimeFormat("sv-SE", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
    })
      .format(new Date(e.ts))
      .replace(" ", "T")
      .slice(0, 13);
    const cur = hourlyMap.get(hour) || { hour, count: 0, flagged: 0 };
    cur.count += 1;
    if (e.flags.length) cur.flagged += 1;
    hourlyMap.set(hour, cur);
  }
  const hourly = [...hourlyMap.values()].sort((a, b) => a.hour.localeCompare(b.hour));

  return {
    windowHours: Math.round(windowMs / 3_600_000),
    summary: {
      total: rows.length,
      uniqueIps: uniqueIps.size,
      uniqueMembers: uniqueMembers.size,
      anonymous,
      flagged: flagged.length,
    },
    hourly,
    anomalies: flagged.slice(0, 200),
    events: annotated.slice(0, 200),
  };
}

/**
 * @param {{ dbPath?: string, log?: { warn?: Function, info?: Function } }} [opts]
 */
export function createCommunityAccessMonitor(opts = {}) {
  const log = opts.log ?? console;
  const dbPath = opts.dbPath || DEFAULT_DB;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS access_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      method TEXT NOT NULL,
      path TEXT NOT NULL,
      status INTEGER,
      duration_ms INTEGER,
      ip TEXT,
      member_id INTEGER,
      session_fp TEXT,
      ua_kind TEXT,
      user_agent TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_access_ts ON access_events(ts);
    CREATE INDEX IF NOT EXISTS idx_access_ip_ts ON access_events(ip, ts);
  `);

  const insert = db.prepare(
    `INSERT INTO access_events (ts, method, path, status, duration_ms, ip, member_id, session_fp, ua_kind, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const listSince = db.prepare(
    `SELECT ts, method, path, status, duration_ms AS durationMs, ip,
            member_id AS memberId, session_fp AS sessionFp, ua_kind AS uaKind, user_agent AS userAgent
     FROM access_events WHERE ts >= ? ORDER BY ts DESC LIMIT 20000`,
  );
  const prune = db.prepare(`DELETE FROM access_events WHERE ts < ?`);
  const countAll = db.prepare(`SELECT COUNT(*) AS n FROM access_events`);
  const minTs = db.prepare(`SELECT MIN(ts) AS t FROM access_events`);
  let sincePrune = 0;

  function record(evt) {
    try {
      insert.run(
        evt.ts,
        String(evt.method || "GET").slice(0, 8),
        String(evt.path || "").slice(0, 240),
        Number(evt.status) || 0,
        Number(evt.durationMs) || 0,
        String(evt.ip || "").slice(0, 64),
        evt.memberId ? Number(evt.memberId) : null,
        String(evt.sessionFp || "").slice(0, 16),
        String(evt.uaKind || "").slice(0, 16),
        String(evt.userAgent || "").slice(0, 160),
      );
      if (Date.now() - sincePrune > 10 * 60_000) {
        sincePrune = Date.now();
        prune.run(Date.now() - 7 * 24 * 60 * 60 * 1000);
        const n = countAll.get().n;
        if (n > 120_000) {
          const extra = n - 100_000;
          db.exec(`DELETE FROM access_events WHERE id IN (SELECT id FROM access_events ORDER BY ts ASC LIMIT ${extra})`);
        }
      }
    } catch (e) {
      log.warn?.(`community access log: ${/** @type {Error} */ (e).message}`);
    }
  }

  function middleware(req, res, next) {
    if (!shouldLogCommunityAccess(req)) return next();
    const started = Date.now();
    const pathName = String(req.path || req.url || "").split("?")[0];
    const ua = String(req.headers["user-agent"] ?? "");
    const token = tokenOf(req);
    const evt = {
      method: req.method,
      path: pathName,
      ip: communityAccessClientIp(req),
      sessionFp: communityAccessSessionFp(token),
      memberId: null,
      uaKind: classifyCommunityAccessUa(ua),
      userAgent: ua,
    };
    res.on("finish", () => {
      record({
        ...evt,
        ts: Date.now(),
        status: res.statusCode,
        durationMs: Date.now() - started,
      });
    });
    next();
  }

  function analyze(opts2 = {}) {
    const windowMs = Number(opts2.windowMs) > 0 ? Number(opts2.windowMs) : COMMUNITY_ACCESS_WINDOW_MS;
    const now = opts2.now ?? Date.now();
    const rows = listSince.all(now - windowMs).map((r) => ({
      ts: Number(r.ts),
      method: r.method,
      path: r.path,
      status: Number(r.status) || 0,
      durationMs: Number(r.durationMs) || 0,
      ip: r.ip || "",
      memberId: r.memberId ? Number(r.memberId) : null,
      sessionFp: r.sessionFp || "",
      uaKind: r.uaKind || "",
      userAgent: r.userAgent || "",
    }));
    const out = analyzeCommunityAccessEvents(rows, { now, windowMs });
    const first = minTs.get()?.t;
    out.collectedFrom = first ? new Date(Number(first)).toISOString() : null;
    out.stored = countAll.get().n;
    out.collecting = true;
    return out;
  }

  function close() {
    try {
      db.close();
    } catch {
      /* ignore */
    }
  }

  return { middleware, record, analyze, close, dbPath };
}

let singleton = null;
export function getCommunityAccessMonitor(log) {
  if (!singleton) singleton = createCommunityAccessMonitor({ log });
  return singleton;
}
