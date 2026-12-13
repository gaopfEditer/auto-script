/**
 * python-ai-operate 币安带单卡 → discord-collector `/cards`（MySQL discord_signal_cards）。
 * 与 taskos 气泡同源；增量走 POST /api/internal/copy-cards-archive，全量随 binance-copy-sig 同步。
 */
import { normalizeExecution } from "./discord-signal-execution.js";
import { createLogger } from "./logger.js";
import { copyOperateCardToAutoTradeFields } from "./binance-copy-autotrade.js";
import { filterCopyCardsBySigRange, leadIdFromCard, mergeCopyCardPools } from "./binance-copy-sig-range.js";
import { loadCopyTradingSignalsLeads } from "./binance-copy-signals-config.js";
import { loadOperateCopyCardsFromLocalDb } from "./binance-copy-operate-local.js";
import { leadIdFromOperateCard } from "./taskos-live-feed.js";
import { requireLocalRequest } from "./local-request.js";

const log = createLogger("copy-cards-archive");

/** @type {{ archiveService: { archiveCard: Function } | null, store: { offline?: boolean } | null }} */
let deps = { archiveService: null, store: null };

/**
 * @param {{ archiveCard: Function }} archiveService
 * @param {{ offline?: boolean } | null} [store]
 */
export function bindCopyCardsArchiveService(archiveService, store = null) {
  deps = { archiveService, store };
}

const SOURCE_TYPE = "python-ai-operate:binance";
const DEFAULT_ARCHIVE_RANGE = "30";

/**
 * @param {unknown} sig
 */
export function isOperateCopyTradeSignal(sig) {
  if (!sig || typeof sig !== "object") return false;
  const s = /** @type {Record<string, unknown>} */ (sig);
  const coins = (Array.isArray(s.coins) ? s.coins : [])
    .map((c) => String(c ?? "").trim())
    .filter(Boolean);
  const dir = String(s.direction ?? "").trim().toLowerCase();
  if (coins.length && (dir === "long" || dir === "short")) return true;
  const raw = String(s.raw_action ?? "").replace(/\s/g, "");
  if (coins.length && raw) {
    if (/(开多|开空|平多|平空|买入|卖出)/.test(raw)) return true;
    if (/开|平/.test(raw)) return true;
  }
  const pair = String(s.symbol_pair ?? "").trim();
  if (pair && raw && /开|平/.test(raw)) return true;
  return false;
}

/**
 * @param {Record<string, unknown>} card
 */
export function isOperateCopyCard(card) {
  const modes = Array.isArray(card.source_modes) ? card.source_modes : [];
  const mode = String(card.source_mode ?? "").trim();
  return mode === "binance_copy_trading" || modes.includes("binance_copy_trading");
}

/**
 * @param {Record<string, unknown>} card
 */
function resolveCopyArchiveChannel(card) {
  const leadId = leadIdFromOperateCard(card) || leadIdFromCard(card);
  const listId = String(card.list_id ?? "").trim();
  const slug = String(card.user_handle ?? "").trim().toLowerCase();
  const existing =
    card.channel && typeof card.channel === "object"
      ? /** @type {Record<string, unknown>} */ (card.channel)
      : {};
  let name = String(existing.channelName ?? card.author ?? "").trim();
  if (!name || name === "未映射" || name === "未映射推特源") name = "";
  if (!name && leadId) {
    for (const lead of loadCopyTradingSignalsLeads()) {
      if (String(lead.id ?? "").trim() === leadId) {
        name = String(lead.name ?? leadId).trim();
        break;
      }
    }
  }
  if (!name && slug.startsWith("copy-")) {
    const lid = slug.slice(5).trim();
    for (const lead of loadCopyTradingSignalsLeads()) {
      if (String(lead.id ?? "").trim() === lid) {
        name = String(lead.name ?? lid).trim();
        break;
      }
    }
  }
  if (!name) name = String(card.author ?? leadId ?? "币安带单").trim() || "币安带单";
  const channelId = leadId ? `copy_lead_${leadId}` : String(existing.channelId ?? "binance:copy").trim();
  return { channelId, channelName: name, leadId };
}

/**
 * @param {Record<string, unknown>} card
 */
export function operateCopyCardToArchiveInput(card) {
  if (!isOperateCopyCard(card)) return null;
  const sig = card.signal && typeof card.signal === "object" ? /** @type {Record<string, unknown>} */ (card.signal) : {};
  if (!isOperateCopyTradeSignal(sig)) return null;

  const fields = copyOperateCardToAutoTradeFields(card);
  const { channelId, channelName, leadId } = resolveCopyArchiveChannel(card);
  const tweetId = String(card.tweet_id ?? card.content_id ?? card.id ?? "").trim();
  if (!tweetId) return null;

  const parsed =
    fields.parsed && typeof fields.parsed === "object"
      ? /** @type {Record<string, unknown>} */ (fields.parsed)
      : {};
  const rawContent = String(parsed.rawContent ?? card.text ?? card.raw_text ?? sig.summary ?? "").trim();
  const signalAt =
    String(card.created_at ?? "").trim() ||
    String(card.display_time ?? "").trim() ||
    new Date().toISOString();

  const directionRaw = String(fields.direction ?? parsed.direction ?? "").trim();
  const direction =
    directionRaw === "LONG" ? "long" : directionRaw === "SHORT" ? "short" : directionRaw.toLowerCase();

  const takeProfits = Array.isArray(parsed.takeProfits) ? parsed.takeProfits : [];
  const entry = String(parsed.entry ?? "").trim();
  const stopLoss = String(parsed.stopLoss ?? "").trim();

  /** @type {Record<string, unknown>} */
  const parsedJson = {
    ...parsed,
    channelName,
    listId: String(card.list_id ?? ""),
    copyLeadId: leadId,
    operateCardId: String(card.id ?? ""),
    sourceMode: "binance_copy_trading",
  };
  const url = String(card.url ?? "").trim();
  if (url.startsWith("http")) parsedJson.url = url;

  const noteParts = ["币安带单 · python-ai-operate"];
  if (url) noteParts.push(url);
  if (leadId) noteParts.push(`lead=${leadId}`);

  return {
    messageId: `binance-${tweetId}`,
    channelId,
    channelName,
    guildId: "binance",
    sourceType: SOURCE_TYPE,
    sourceRef: tweetId,
    source: SOURCE_TYPE,
    rawContent: rawContent || String(card.text ?? "带单信号"),
    symbol: fields.symbol,
    direction,
    entry,
    targets: takeProfits,
    stopLoss,
    parsedJson,
    note: noteParts.join(" · "),
    signalAt,
    injectChannelMessage: false,
    assetClass: "crypto",
  };
}

/**
 * @param {unknown[]} cards
 * @param {{ range?: string, limit?: number }} [opts]
 */
export async function syncOperateCopyCardsToArchive(cards, opts = {}) {
  const archiveService = deps.archiveService;
  if (!archiveService?.archiveCard) {
    return { ok: false, skipped: true, reason: "archive_service_unbound" };
  }
  if (deps.store?.offline) {
    return { ok: false, skipped: true, reason: "mysql_offline" };
  }

  let pool = (cards || []).filter((c) => c && typeof c === "object");
  const range = String(opts.range ?? process.env.COPY_CARDS_ARCHIVE_RANGE ?? DEFAULT_ARCHIVE_RANGE);
  if (range && range !== "all") {
    pool = filterCopyCardsBySigRange(pool, range, Date.now());
  }
  const limit = Number(opts.limit ?? process.env.COPY_CARDS_ARCHIVE_LIMIT ?? 0);
  if (Number.isFinite(limit) && limit > 0) pool = pool.slice(0, limit);

  let archived = 0;
  let skipped = 0;
  /** @type {string[]} */
  const errors = [];

  for (const raw of pool) {
    const card = /** @type {Record<string, unknown>} */ (raw);
    const input = operateCopyCardToArchiveInput(card);
    if (!input) {
      skipped += 1;
      continue;
    }
    try {
      const execution = normalizeExecution(
        {
          symbol: input.symbol,
          direction: input.direction,
          entry: input.entry,
          targets: input.targets,
          takeProfits: input.targets,
          stopLoss: input.stopLoss,
        },
        input.parsedJson,
      );
      await archiveService.archiveCard({ ...input, execution });
      archived += 1;
    } catch (e) {
      const msg = String(/** @type {Error} */ (e).message ?? e);
      if (errors.length < 5) errors.push(msg);
      skipped += 1;
    }
  }

  if (archived > 0) {
    log.info(`带单卡归档 /cards · 写入 ${archived} · 跳过 ${skipped}${range ? ` · range=${range}` : ""}`);
  }
  return { ok: true, archived, skipped, errors, total: pool.length };
}

/**
 * 全量：Operate 本地 cards.db（与 sig 同步同源）。
 * @param {{ range?: string }} [opts]
 */
export async function syncOperateCopyCardsArchiveFromLocalDb(opts = {}) {
  const local = loadOperateCopyCardsFromLocalDb();
  return syncOperateCopyCardsToArchive(local, opts);
}

/**
 * @param {unknown[]} poolChunks
 * @param {{ range?: string }} [opts]
 */
export async function syncOperateCopyCardsArchiveFromPool(poolChunks, opts = {}) {
  const merged = mergeCopyCardPools(...(poolChunks || []));
  return syncOperateCopyCardsToArchive(merged, opts);
}

/**
 * @param {import("express").Express} app
 */
export function registerCopyCardsArchiveRoutes(app) {
  app.post("/api/internal/copy-cards-archive", requireLocalRequest, async (req, res) => {
    try {
      const cards = Array.isArray(req.body?.cards) ? req.body.cards : [];
      const range = req.body?.range != null ? String(req.body.range) : undefined;
      const out = await syncOperateCopyCardsToArchive(cards, { range });
      res.json(out);
    } catch (e) {
      res.status(500).json({ ok: false, error: /** @type {Error} */ (e).message });
    }
  });
}