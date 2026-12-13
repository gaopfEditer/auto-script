/**
 * Seven VIP → 专用 WEEX 账户下单意图（默认 dry-run；实盘须 WEEX_SEVEN_LIVE_SUBMIT=1）。
 */
import { normalizeSymbol } from "./card-fields.js";
import { isShortDirection } from "./card-direction.js";
import { getTradeOrderSizeUsdt } from "./trade-platform-toggles.js";
import { resolveBitgetOrderSize } from "./bitget-order-from-signal.js";
import { parseWeexContractMeta } from "./weex-api.js";
import { createWeexClient } from "./weex-api.js";
import {
  readWeexSevenDryRunFromEnv,
  readWeexSevenEnabledFromEnv,
  readWeexSevenLiveSubmitFromEnv,
  weexSevenCredentials,
} from "./weex-seven-config.js";
import { SEVEN_VIP_CHAT_ID, SEVEN_VIP_PARSER, isSevenVipTelegramChannel } from "./seven-vip-constants.js";
import { enrichTelegramMarketEntry } from "./telegram-auto-trade.js";
import { normalizeExecution } from "./discord-signal-execution.js";
import { parseEntryPriceForOrder } from "./bitget-order-from-signal.js";
import {
  classifySevenVipMessage,
  parseSevenVipMarketEntry,
  parseSevenVipStopUpdate,
} from "./seven-vip-parse.js";
import {
  advanceSevenVipOnPrice,
  applySevenVipPlan,
  applySevenVipStopUpdate,
  createSevenVipCycle,
  sevenVipMarketOpenIntent,
} from "./seven-vip-engine.js";
import { createSevenVipCycleStore } from "./seven-vip-cycle-store.js";
import { appendBitgetTradeAudit } from "./bitget-trade-audit-log.js";

/** @param {ReturnType<typeof import("./store.js").openStore> extends Promise<infer S> ? S : never} store @param {ReturnType<typeof import("./logger.js").createLogger>} log @param {{ cycles?: ReturnType<typeof createSevenVipCycleStore>, fetchPrice?: (symbol: string) => Promise<{ price?: number }> }} [deps] */
export function createSevenVipWeexOrderService(store, log, deps = {}) {
  const cycles = deps.cycles ?? createSevenVipCycleStore();

  function serviceEnabled() {
    return readWeexSevenEnabledFromEnv() && Boolean(weexSevenCredentials());
  }

  function dryRun() {
    return readWeexSevenDryRunFromEnv();
  }

  /**
   * @param {number} cardId
   * @param {Record<string, unknown>} parsed
   * @param {Record<string, unknown>} record
   */
  async function persist(cardId, parsed, record) {
    appendBitgetTradeAudit({
      exchange: "weex_seven",
      event: String(record.lastEvent ?? "seven_vip"),
      cardId,
      channelId: SEVEN_VIP_CHAT_ID,
      dryRun: dryRun(),
      symbol: String(parsed.symbol ?? ""),
      direction: String(parsed.direction ?? ""),
      bitgetOrder: record,
      meta: { liveSubmit: readWeexSevenLiveSubmitFromEnv() },
    });
    if (!store?.updateSignalCard) return;
    try {
      const card = await store.getSignalCardById?.(cardId);
      let base = parsed;
      const raw = card?.parsed_json ?? card?.parsedJson;
      if (raw && typeof raw === "object") base = /** @type {Record<string, unknown>} */ (raw);
      else if (typeof raw === "string") {
        try {
          base = JSON.parse(raw);
        } catch {
          base = parsed;
        }
      }
      await store.updateSignalCard(cardId, {
        parsedJson: { ...base, weexSevenOrder: record, sevenVipCycle: record.cycle ?? base.sevenVipCycle },
      });
    } catch (e) {
      log.warn(`Seven VIP 写入卡片失败 #${cardId}: ${/** @type {Error} */ (e).message}`);
    }
  }

  /**
   * @param {string} symbol @param {number} refPrice @param {number} [leverage]
   */
  function resolveSize(symbol, refPrice, leverage = 20) {
    const meta = parseWeexContractMeta(null);
    const margin = getTradeOrderSizeUsdt();
    const r = resolveBitgetOrderSize(margin, refPrice, meta, { dryRun: true, leverage });
    return r.ok ? Number(r.size) : 1;
  }

  /**
   * @param {{
   *   cardId: number,
   *   channelId: string,
   *   parsed: Record<string, unknown>,
   *   rawContent?: string,
   *   entryPrice?: number,
   * }} input
   */
  async function onTelegramCard(input) {
    const channelId = String(input.channelId ?? "").trim();
    if (!isSevenVipTelegramChannel(channelId)) return { skipped: "not_seven_vip_channel" };
    if (!serviceEnabled()) return { skipped: "weex_seven_not_configured" };

    const text = String(input.rawContent ?? input.parsed?.rawContent ?? input.parsed?.body ?? "").trim();
    const kind = classifySevenVipMessage(text);
    /** @type {Array<Record<string, unknown>>} */
    const intents = [];
    const sym = normalizeSymbol(input.parsed?.symbol ?? parseSevenVipMarketEntry(text)?.symbol);
    const nowMs = Date.now();
    /** @type {Record<string, unknown>} */
    let parsed = { ...(input.parsed ?? {}) };
    let execution = normalizeExecution(input.executionJson ?? {}, parsed);
    if (sym) {
      await enrichTelegramMarketEntry(parsed, execution, sym, { fetchPrice: deps.fetchPrice });
    }
    const refFromParsed =
      parseEntryPriceForOrder(String(parsed.entry ?? ""), String(parsed.direction ?? "")) ??
      Number(input.entryPrice ?? 0);
    const refPrice = refFromParsed > 0 ? refFromParsed : 100;

    if (kind === "open") {
      const entry = parseSevenVipMarketEntry(text);
      if (!entry?.symbol) return { skipped: "open_parse_failed" };
      if (cycles.listOpen(channelId).some((c) => c.symbol === entry.symbol && c.leg !== "closed")) {
        return { skipped: "duplicate_open_same_symbol" };
      }
      const size = resolveSize(entry.symbol, refPrice);
      const cycleId = `sv-${input.cardId}-${nowMs}`;
      const cycle = createSevenVipCycle({
        cycleId,
        symbol: entry.symbol,
        direction: entry.direction,
        entryPrice: refPrice,
        entryMs: nowMs,
        fullSize: size,
      });
      intents.push(sevenVipMarketOpenIntent(cycle, { cardId: input.cardId, dryRun: dryRun() }));
      cycles.put(cycle, channelId);
      const record = {
        status: dryRun() ? "dry_run" : "open_intent",
        exchange: "weex_seven",
        liveSubmit: readWeexSevenLiveSubmitFromEnv(),
        intents,
        cycle,
        lastEvent: "market_open",
        at: new Date().toISOString(),
      };
      await persist(input.cardId, { ...input.parsed, symbol: entry.symbol, direction: entry.direction }, record);
      if (!dryRun() && readWeexSevenLiveSubmitFromEnv()) {
        await executeLiveMarketOpen(entry.symbol, entry.direction, size);
      }
      return { ok: true, dryRun: dryRun(), intents, record };
    }

    if (kind === "plan") {
      let cycle = sym ? cycles.get(channelId, sym) : null;
      if (!cycle) {
        const openList = cycles.listOpen(channelId).filter((c) => c.leg === "primary" && !c.planAttached);
        cycle = openList.at(-1) ?? null;
      }
      if (!cycle) return { skipped: "no_open_cycle_for_plan" };
      const applied = applySevenVipPlan(cycle, text);
      if (!applied.ok) return { skipped: applied.reason };
      intents.push(...applied.intents);
      cycles.put(applied.cycle, channelId);
      const record = {
        status: dryRun() ? "dry_run" : "plan_attached",
        exchange: "weex_seven",
        liveSubmit: readWeexSevenLiveSubmitFromEnv(),
        intents: applied.intents,
        cycle: applied.cycle,
        lastEvent: "plan_attach",
        at: new Date().toISOString(),
      };
      await persist(input.cardId, input.parsed, record);
      return { ok: true, dryRun: dryRun(), intents: applied.intents, record };
    }

    if (kind === "stop_update") {
      const cycle = sym ? cycles.get(channelId, sym) : cycles.listOpen(channelId).at(-1);
      if (!cycle) return { skipped: "no_cycle_for_stop" };
      const px = parseSevenVipStopUpdate(text);
      if (px == null) return { skipped: "stop_parse_failed" };
      const stopPx = applySevenVipStopUpdate(cycle, px);
      intents.push(...stopPx.intents);
      cycles.put(stopPx.cycle, channelId);
      const record = {
        status: dryRun() ? "dry_run" : "stop_updated",
        intents: stopPx.intents,
        cycle: stopPx.cycle,
        lastEvent: "stop_update",
        at: new Date().toISOString(),
      };
      await persist(input.cardId, input.parsed, record);
      return { ok: true, dryRun: dryRun(), intents: stopPx.intents, record };
    }

    return { skipped: "seven_message_ignored" };
  }

  /**
   * @param {string} channelId @param {string} symbol @param {number} markPrice @param {number} [nowMs]
   */
  function onMarkPrice(channelId, symbol, markPrice, nowMs = Date.now()) {
    if (!isSevenVipTelegramChannel(channelId)) return { intents: [] };
    const cycle = cycles.get(channelId, symbol);
    if (!cycle) return { intents: [] };
    const out = advanceSevenVipOnPrice(cycle, nowMs, markPrice);
    cycles.put(out.cycle, channelId);
    return { cycle: out.cycle, intents: out.intents };
  }

  async function executeLiveMarketOpen(symbol, direction, size) {
    const creds = weexSevenCredentials();
    if (!creds || dryRun() || !readWeexSevenLiveSubmitFromEnv()) return;
    const client = createWeexClient(creds);
    const side = isShortDirection(direction) ? "sell" : "buy";
    const holdSide = side === "buy" ? "long" : "short";
    await client.placeMarketOrder({
      symbol: normalizeSymbol(symbol),
      side,
      holdSide,
      size: String(size),
      clientOid: `sv-seven-${Date.now()}`,
    });
  }

  return {
    onTelegramCard,
    onMarkPrice,
    cycles,
    serviceEnabled,
    dryRun,
    readLiveSubmitEnabled: readWeexSevenLiveSubmitFromEnv,
  };
}