/**
 * 社区内容访问：VIP / 体验期 / 非会员分源裁剪（与前端规则一致，API 侧强制执行）。
 */
import { config } from "./config.js";
import { isMembershipActive } from "./community-membership.js";

export const PANGMAO_CHANNEL_ID = "1562351038277619783";
export const KOLVIP_TOP_RANK_LIMIT = 10;
const FRESH_WINDOW_MS = 24 * 3600 * 1000;
const AO_YING_RE = /熬鹰|aoying/i;
const PANGMAO_RE = /胖猫|pangmao/i;

/** @param {import("express").Request} req */
export function readCommunityToken(req) {
  const h = String(req.headers["x-community-token"] ?? "").trim();
  if (h) return h;
  const auth = String(req.headers.authorization ?? "");
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : "";
}

/** @param {import("express").Request} req */
export function readMemberPreviewHeader(req) {
  const h = String(req.headers["x-member-preview"] ?? "").trim().toLowerCase();
  return h === "1" || h === "true" || h === "yes";
}

/** 本机 collect:ui / vite 代理：Host 为 loopback 时可视作开发访问 */
export function isLoopbackApiRequest(req) {
  const host = String(req.headers.host ?? "").trim().toLowerCase();
  const hostOnly = host.split(":")[0];
  if (hostOnly === "127.0.0.1" || hostOnly === "localhost" || hostOnly === "::1") return true;
  const fwd = String(req.headers["x-forwarded-host"] ?? "").split(",")[0].trim().toLowerCase();
  const fwdOnly = fwd.split(":")[0];
  return fwdOnly === "127.0.0.1" || fwdOnly === "localhost";
}

/** @param {import("express").Request} req */
export function readTrialStartMs(req) {
  const h = String(req.headers["x-guest-trial-start"] ?? "").trim();
  const n = Number(h);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function trialWindowMs() {
  const min = Number(config.communityGuestTrialMinutes ?? 0);
  if (!Number.isFinite(min) || min <= 0) return 0;
  return Math.floor(min) * 60 * 1000;
}

/**
 * @param {number} trialStartMs
 * @param {number} [now]
 */
export function isTrialActive(trialStartMs, now = Date.now()) {
  const w = trialWindowMs();
  if (!w || !trialStartMs) return false;
  if (trialStartMs > now) return false;
  return now - trialStartMs <= w;
}

/**
 * @typedef {{ tier: 'vip'|'trial'|'preview'|'limited', vip: boolean, trialActive: boolean, memberPreview: boolean, trialEndsAt: number|null, trialMinutes: number, limited: boolean }} ContentAccess
 */

/**
 * @param {import("express").Request} req
 * @param {import("./store.js").StoreLike | null | undefined} store
 * @returns {Promise<ContentAccess>}
 */
export async function resolveContentAccess(req, store) {
  const trialStart = readTrialStartMs(req);
  const trialActive = isTrialActive(trialStart);
  let vip = false;
  const token = readCommunityToken(req);
  if (token && store && typeof store.communityGetMemberByToken === "function") {
    try {
      const row = await store.communityGetMemberByToken(token);
      if (row) vip = isMembershipActive(row);
    } catch {
      /* ignore */
    }
  }
  const previewHdr = readMemberPreviewHeader(req);
  const loopback = isLoopbackApiRequest(req);
  /** 本机 Show / collect:ui：默认可看全部带单明细，不依赖 localStorage 会员开关 */
  const trustPreview =
    (previewHdr && (config.communityTrustMemberPreview || loopback)) || loopback;
  const tier = vip
    ? "vip"
    : trialActive
      ? "trial"
      : trustPreview
        ? "preview"
        : "limited";
  return {
    tier,
    vip,
    trialActive,
    memberPreview: trustPreview,
    trialEndsAt: trialActive ? trialStart + trialWindowMs() : null,
    trialMinutes: Number(config.communityGuestTrialMinutes ?? 0) || 0,
    limited: tier === "limited",
  };
}

/** @param {string} name */
export function isAoyingBloggerName(name) {
  return AO_YING_RE.test(String(name ?? "").trim());
}

/** @param {string} name */
export function isPangmaoBloggerName(name) {
  return PANGMAO_RE.test(String(name ?? "").trim());
}

/** @returns {Set<string>} */
export function kolvipRestrictedShowChannelIds() {
  const ids = config.discordShowSidebar?.channelIds || [];
  /** @type {string[]} */
  const out = [];
  for (const raw of ids) {
    const id = String(raw ?? "").trim();
    if (!id || id === PANGMAO_CHANNEL_ID) continue;
    out.push(id);
    if (out.length >= KOLVIP_TOP_RANK_LIMIT) break;
  }
  return new Set(out);
}

/**
 * @param {Array<Record<string, unknown>>} list
 * @returns {Set<string>}
 */
export function kolvipTop10BloggerNames(list) {
  const ranked = list.filter(
    (r) =>
      (r.sigSource === "kolvip" || r.sourceTag === "巨鲸") &&
      r.ranked !== false &&
      r.name,
  );
  return new Set(
    ranked.slice(0, KOLVIP_TOP_RANK_LIMIT).map((r) => String(r.name)),
  );
}

/**
 * @param {import("./kolvip-sig-sources.js").SigSourceFlags} sources
 * @param {ContentAccess} access
 */
export function clampSigSourcesForAccess(sources, access) {
  if (!access.limited) return sources;
  return {
    kolvip: Boolean(sources.kolvip),
    copy: Boolean(sources.copy),
    telegram: Boolean(sources.telegram),
  };
}

/**
 * @param {Record<string, unknown>} row
 * @param {Set<string>} kolvipTop10
 */
export function annotateSigRankRow(row, kolvipTop10) {
  const src = String(row.sigSource ?? "");
  const tag = String(row.sourceTag ?? "");
  const name = String(row.name ?? "");
  /** @type {'full'|'history'|'hidden'} */
  let memberAccess = "full";
  if (src === "binance_copy" || tag === "实时带单" || tag === "币安带单") {
    memberAccess = isAoyingBloggerName(name) ? "full" : "hidden";
  } else if (src === "kolvip" || tag === "巨鲸") {
    if (isPangmaoBloggerName(name)) memberAccess = "full";
    else if (kolvipTop10.has(name)) memberAccess = "history";
    else memberAccess = "full";
  } else if (src === "telegram" || tag === "Telegram") {
    memberAccess = "full";
  }
  return { ...row, memberAccess };
}

/** 榜单行允许下发的字段（不含单笔、点位等） */
const RANK_ROW_KEYS = [
  "name",
  "sigSource",
  "sourceTag",
  "ranked",
  "count",
  "win_rate",
  "pl",
  "yield",
  "memberAccess",
];

/**
 * @param {Record<string, unknown>} row
 * @param {Set<string>} kolvipTop10
 */
export function toPublicSigRankRow(row, kolvipTop10) {
  const tagged = annotateSigRankRow(row, kolvipTop10);
  if (tagged.memberAccess === "hidden") return null;
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const key of RANK_ROW_KEYS) {
    if (tagged[key] !== undefined) out[key] = tagged[key];
  }
  if (tagged.memberAccess === "history") {
    out.recentNote = "近24小时开单未在接口返回";
  }
  return out;
}

/**
 * @param {Record<string, unknown>} payload
 * @param {ContentAccess} access
 */
export function applySigRankAccess(payload, access) {
  if (!access.limited) {
    return { ...payload, contentAccess: access.tier };
  }
  const list = Array.isArray(payload.list) ? /** @type {Record<string, unknown>[]} */ (payload.list) : [];
  const top10 = kolvipTop10BloggerNames(list);
  const next = list
    .map((row) => toPublicSigRankRow(row, top10))
    .filter(Boolean);
  const safe = { ...payload };
  delete safe.detail;
  delete safe.snapshots;
  return {
    ...safe,
    list: next,
    open: undefined,
    contentAccess: access.tier,
    memberRules: {
      kolvip: "胖猫与榜外博主可点详情；上榜前10仅历史（近24h不下发）",
      copy: "仅熬鹰",
      telegram: "全部可见",
    },
  };
}

/**
 * @param {Record<string, unknown>} data
 * @param {ContentAccess} access
 * @param {{ name: string, sigSource: string, memberAccess?: string }} meta
 */
export function applySigBloggerAccess(data, access, meta) {
  if (!access.limited) return { ...data, contentAccess: access.tier };
  const src = meta.sigSource;
  const name = meta.name;
  if (src === "binance_copy" && !isAoyingBloggerName(name)) {
    return {
      stat: null,
      history: [],
      open: [],
      contentAccess: access.tier,
      memberAccess: "hidden",
      accessNote: "非会员仅可查看实时带单·熬鹰",
    };
  }
  if (src === "kolvip" && meta.memberAccess === "history") {
    return {
      ...redactBloggerDetail(data),
      contentAccess: access.tier,
      memberAccess: "history",
      accessNote: "上榜前10：近24小时单笔未返回，仅更早历史",
    };
  }
  return { ...data, contentAccess: access.tier, memberAccess: meta.memberAccess || "full" };
}

/**
 * @param {string} name
 * @param {string} sigSource
 * @param {Set<string>} kolvipTop10
 */
export function kolvipBloggerMemberAccess(name, sigSource, kolvipTop10) {
  if (sigSource !== "kolvip") return "full";
  if (isPangmaoBloggerName(name)) return "full";
  if (kolvipTop10.has(name)) return "history";
  return "full";
}

/**
 * @param {Record<string, unknown>} data
 */
function redactBloggerDetail(data) {
  const cutoff = Date.now() - FRESH_WINDOW_MS;
  const history = Array.isArray(data.history) ? data.history : [];
  const open = Array.isArray(data.open) ? data.open : [];
  const safeHistory = history.filter((item) => {
    const ts = tradeTs(/** @type {Record<string, unknown>} */ (item));
    return !ts || ts < cutoff;
  });
  return {
    stat: pickSafeStat(data.stat),
    history: safeHistory,
    open: [],
    openSummary: {
      count: open.length,
      hasOpen: open.length > 0,
    },
    recentFuzzy: summarizeRecent(history, open, cutoff),
  };
}

/** @param {unknown} stat */
function pickSafeStat(stat) {
  if (!stat || typeof stat !== "object") return null;
  const s = /** @type {Record<string, unknown>} */ (stat);
  return {
    win_rate: s.win_rate,
    count: s.count,
    win: s.win,
    loss: s.loss,
    pl: s.pl,
  };
}

/**
 * @param {unknown[]} history
 * @param {unknown[]} open
 * @param {number} cutoff
 */
function summarizeRecent(history, open, cutoff) {
  let recentClosed = 0;
  for (const item of history) {
    const ts = tradeTs(/** @type {Record<string, unknown>} */ (item));
    if (ts && ts >= cutoff) recentClosed += 1;
  }
  return {
    openCount: open.length,
    recentClosedCount: recentClosed,
    note: "近24小时内有更新",
  };
}

/** @param {Record<string, unknown>} row */
function tradeTs(row) {
  const raw =
    row.closedAt ?? row.close_time ?? row.closeTime ?? row.time ?? row.ts ?? row.updatedAt;
  const t = Date.parse(String(raw ?? ""));
  return Number.isFinite(t) ? t : 0;
}

/**
 * @param {string} channelId
 * @param {ContentAccess} access
 */
export function channelNeedsFreshRedact(channelId, access) {
  if (!access.limited) return false;
  const cid = String(channelId ?? "").trim();
  if (!cid) return false;
  if (cid === PANGMAO_CHANNEL_ID) return false;
  return kolvipRestrictedShowChannelIds().has(cid);
}

/**
 * @param {Array<Record<string, unknown>>} rows
 * @param {ContentAccess} access
 * @param {string} channelId
 */
export function sanitizeDiscordMessageRows(rows, access, channelId) {
  if (!channelNeedsFreshRedact(channelId, access)) {
    return { rows, freshBlocked: null };
  }
  const cutoff = Date.now() - FRESH_WINDOW_MS;
  let freshCount = 0;
  let hasSignal = false;
  /** @type {Array<Record<string, unknown>>} */
  const kept = [];
  for (const row of rows) {
    const ts = discordRowTs(row);
    if (ts >= cutoff) {
      freshCount += 1;
      if (row.card || row.signalCard || row.hasCard) hasSignal = true;
      continue;
    }
    kept.push(stripSensitiveMessageFields(row));
  }
  /** @type {null | { count: number, hasSignal: boolean, sinceIso: string }} */
  const freshBlocked =
    freshCount > 0
      ? {
          count: freshCount,
          hasSignal,
          sinceIso: new Date(cutoff).toISOString(),
        }
      : null;
  return { rows: kept, freshBlocked };
}

/** @param {Record<string, unknown>} row */
function stripSensitiveMessageFields(row) {
  if (!row || typeof row !== "object") return row;
  return {
    ...row,
    rawJson: undefined,
    attachments: row.attachments,
    embeds: row.embeds,
  };
}

/**
 * @param {ContentAccess} access
 * @param {string} channelId
 * @param {number} createdAtMs
 */
export function isFreshShowMessageBlocked(access, channelId, createdAtMs) {
  if (!access.limited) return false;
  if (!channelNeedsFreshRedact(channelId, access)) return false;
  const ts = Number(createdAtMs);
  if (!Number.isFinite(ts) || ts <= 0) return false;
  return ts >= Date.now() - FRESH_WINDOW_MS;
}

/** 非会员禁止拉 kolvip 单笔 detail */
export function isSigTradeDetailBlocked(access) {
  return Boolean(access.limited);
}

/** @param {Record<string, unknown>} row */
function discordRowTs(row) {
  const t = Date.parse(String(row.createdAt ?? row.timestamp ?? row.ts ?? ""));
  if (Number.isFinite(t)) return t;
  const id = String(row.messageId ?? row.id ?? "");
  if (/^\d{17,20}$/.test(id)) {
    try {
      return Number((BigInt(id) >> 22n) + 1420070400000n);
    } catch {
      return 0;
    }
  }
  return 0;
}

/**
 * @param {ContentAccess} access
 */
export function contentAccessPayload(access) {
  return {
    tier: access.tier,
    vip: access.vip,
    trialActive: access.trialActive,
    trialEndsAt: access.trialEndsAt,
    trialMinutes: access.trialMinutes,
    rules: {
      kolvip: "胖猫社区 + 巨鲸榜10名以后可点详情；前10仅历史，近24h模糊",
      copy: "仅熬鹰",
      telegram: "全部可见",
      showChannels: "左侧前10个非胖猫频道近24h消息模糊",
    },
  };
}