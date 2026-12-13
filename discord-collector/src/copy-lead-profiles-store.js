/**
 * 币安带单员画像持久化（YAML leads + TG 虚拟号）；默认每 182 天复核。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadBinanceCopySigBlogger,
  loadBinanceCopyLeadsIndex,
} from "./binance-copy-sig-store.js";
import { buildCopyLeadProfile, sanitizeCopyLeadConfig } from "./copy-lead-profile.js";
import { loadCopyTradingSignalsLeads } from "./binance-copy-signals-config.js";
import { loadTelegramSigBlogger } from "./telegram-sig-store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const COPY_LEAD_PROFILES_DIR = path.join(__dirname, "..", "data", "binance-copy-lead-profiles");
export const COPY_LEAD_PROFILES_PATH = path.join(COPY_LEAD_PROFILES_DIR, "profiles.json");
/** 约半年（天） */
export const COPY_LEAD_PROFILE_REVIEW_DAYS = 182;

/**
 * @param {Date} [from]
 */
export function nextCopyLeadProfileReviewAt(from = new Date()) {
  const ms = from.getTime() + COPY_LEAD_PROFILE_REVIEW_DAYS * 86_400_000;
  return new Date(ms).toISOString();
}

/**
 * @returns {Promise<Record<string, unknown>>}
 */
export async function loadCopyLeadProfilesCatalog() {
  try {
    const raw = await fs.readFile(COPY_LEAD_PROFILES_PATH, "utf8");
    return JSON.parse(raw);
  } catch {
    return {
      version: 1,
      updatedAt: null,
      nextReviewAt: null,
      reviewIntervalDays: COPY_LEAD_PROFILE_REVIEW_DAYS,
      yamlPath: "python-ai-operate/config/binance_copy_trading_signals.yaml",
      leads: [],
    };
  }
}

/**
 * @param {string} name
 * @param {string} [range]
 */
export async function loadStoredCopyLeadProfile(name, range = "30") {
  const cat = await loadCopyLeadProfilesCatalog();
  const leads = Array.isArray(cat.leads) ? cat.leads : [];
  const want = String(name ?? "").trim();
  const r = String(range ?? "30").trim();
  if (!want) return null;
  const hit =
    leads.find((l) => String(l?.name ?? "").trim() === want) ||
    leads.find((l) => String(l?.id ?? "").trim() === want);
  if (!hit) return null;
  const byRange = hit.profiles && typeof hit.profiles === "object" ? hit.profiles[r] : null;
  if (!byRange || typeof byRange !== "object") return null;
  const portrait = String(byRange.portrait ?? byRange.summary ?? "").trim();
  if (!portrait && !byRange.full) return null;
  const full =
    byRange.full && typeof byRange.full === "object"
      ? /** @type {Record<string, unknown>} */ (byRange.full)
      : {
          name: hit.name,
          sigSource: hit.sigSource || "binance_copy",
          portrait,
          summary: portrait,
          window: byRange.window ?? null,
          win_rate_pct: byRange.win_rate_pct ?? null,
          performance: byRange.performance ?? null,
          style: byRange.style ?? null,
          scale: byRange.scale ?? null,
          tip1: hit.tip1 ?? null,
          url: hit.url ?? null,
          stored_at: cat.updatedAt ?? null,
        };
  return full;
}

/**
 * @param {Record<string, unknown>} leadConfig
 * @param {string} range
 * @param {Record<string, unknown>|null} index
 */
async function buildLeadProfileSlice(leadConfig, range, index) {
  const name = String(leadConfig.name ?? "").trim();
  const id = String(leadConfig.id ?? "").trim();
  if (!name) return null;
  const isTg = id.startsWith("tg_");
  const byLead30 = index?.by_lead ?? {};
  const byLead180 = index?.by_lead_180 ?? {};

  let blogger = null;
  let sigSource = "binance_copy";
  if (isTg) {
    blogger = await loadTelegramSigBlogger(name, range);
    sigSource = "telegram";
  } else {
    blogger = await loadBinanceCopySigBlogger(name, range);
  }
  if (!blogger) return null;

  let profile =
    blogger.profile && typeof blogger.profile === "object" ? { ...blogger.profile } : null;
  const portraitMissing = !String(profile?.portrait ?? profile?.summary ?? "").trim();
  if (!profile || portraitMissing) {
    const byLead = range === "180" ? byLead180[id] ?? null : byLead30[id] ?? null;
    profile = buildCopyLeadProfile({
      name,
      sigRange: range,
      history: blogger.history,
      open: blogger.open,
      stat: blogger.stat,
      leadRow: byLead,
      leadRow30: range === "all" ? byLead30[id] ?? null : null,
      leadConfig: sanitizeCopyLeadConfig(leadConfig),
      syncedAt: String(index?.updatedAt ?? blogger.syncedAt ?? ""),
      window: blogger.window,
    });
  }
  const portrait = String(profile.portrait ?? profile.summary ?? "").trim();
  return {
    portrait,
    window: profile.window ?? null,
    win_rate_pct: profile.win_rate_pct ?? null,
    performance: profile.performance ?? null,
    style: profile.style ?? null,
    scale: profile.scale ?? null,
    full: profile,
    source: portraitMissing ? "built" : "blogger_store",
  };
}

/**
 * 从本地镜像重建并写入 profiles.json。
 */
export async function refreshCopyLeadProfilesCatalog() {
  const leads = await loadCopyTradingSignalsLeads();
  const index = await loadBinanceCopyLeadsIndex();
  const now = new Date();
  /** @type {Array<Record<string, unknown>>} */
  const outLeads = [];

  for (const lead of leads) {
    if (lead?.enabled === false) continue;
    const id = String(lead.id ?? "").trim();
    const name = String(lead.name ?? "").trim();
    if (!id || !name) continue;

    /** @type {Record<string, unknown>} */
    const entry = {
      id,
      name,
      url: lead.url ?? null,
      tip1: lead.tip1 ?? null,
      sigSource: id.startsWith("tg_") ? "telegram" : "binance_copy",
      profiles: {},
    };

    for (const range of ["30", "180"]) {
      const slice = await buildLeadProfileSlice(lead, range, index);
      if (slice) entry.profiles[range] = slice;
    }
    outLeads.push(entry);
  }

  const catalog = {
    version: 1,
    updatedAt: now.toISOString(),
    nextReviewAt: nextCopyLeadProfileReviewAt(now),
    reviewIntervalDays: COPY_LEAD_PROFILE_REVIEW_DAYS,
    yamlPath: "python-ai-operate/config/binance_copy_trading_signals.yaml",
    leads: outLeads,
  };

  await fs.mkdir(COPY_LEAD_PROFILES_DIR, { recursive: true });
  await fs.writeFile(COPY_LEAD_PROFILES_PATH, `${JSON.stringify(catalog, null, 2)}\n`, "utf8");
  const readme = [
    "# 币安带单画像归档",
    "",
    `最近更新：${catalog.updatedAt}`,
    `下次建议复核：${catalog.nextReviewAt}（约 ${COPY_LEAD_PROFILE_REVIEW_DAYS} 天）`,
    "",
    "真源：`profiles.json`。",
    "刷新：`node scripts/export-binance-copy-lead-profiles.mjs`（discord-collector 目录）。",
    "",
  ].join("\n");
  await fs.writeFile(path.join(COPY_LEAD_PROFILES_DIR, "README.md"), readme, "utf8");
  return catalog;
}