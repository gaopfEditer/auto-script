/**
 * Seven VIP → 专用 WEEX 账户（WEEX_SEVEN_ENABLED=1 为实盘；否则 dry-run）。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeSymbol } from "./card-fields.js";
import { getTradeOrderSizeUsdt } from "./trade-platform-toggles.js";
import { resolveBitgetOrderSize, parseEntryPriceForOrder } from "./bitget-order-from-signal.js";
import { parseWeexContractMeta } from "./weex-api.js";
import { createWeexClient } from "./weex-api.js";
import {
  readWeexSevenDryRunFromEnv,
  readWeexSevenEnabledFromEnv,
  weexSevenCredentials,
} from "./weex-seven-config.js";
import { SEVEN_VIP_CHAT_ID, isSevenVipTelegramChannel } from "./seven-vip-constants.js";
import { enrichTelegramMarketEntry } from "./telegram-auto-trade.js";
import { normalizeExecution } from "./discord-signal-execution.js";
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
import {
  createPersistedSevenVipCycleStore,
  createSevenVipCycleStore,
  sevenVipCycleSymbolKey,
} from "./seven-vip-cycle-store.js";
import { executeSevenVipIntent } from "./seven-vip-weex-execute.js";
import { appendBitgetTradeAudit } from "./bitget-trade-audit-log.js";

const _collectorRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_CYCLES_FILE = path.join(_collectorRoot, "data", "seven-vip-cycles.json");

/** @param {ReturnType<typeof import("./store.js").openStore> extends Promise<infer S> ? S : never} store @param {ReturnType<typeof import("./logger.js").createLogger>} log @param {{ cycles?: ReturnType<typeof createSevenVipCycleStore>, cyclesFile?: string, fetchPrice?: (symbol: string) => Promise<{ price?: number }>, exitManagementReady?: boolean }} [deps] */
export function createSevenVipWeexOrderService(store, log, deps = {}) {
  const cycles =
    deps.cycles ??
    (deps.persistCycles === false
      ? createSevenVipCycleStore()
      : createPersistedSevenVipCycleStore(deps.cyclesFile ?? DEFAULT_CYCLES_FILE));
  /** 价格监控未启动前禁止实盘开仓（出场依赖 mark price tick）。 */
  let exitManagementReady = deps.exitManagementReady === true;

  /** Seven VIP 流程在 WEEX_SEVEN_* 凭证齐全时启用；ENABLED 只控制是否实盘。 */
  function serviceEnabled() {
    return Boolean(weexSevenCredentials());
  }

  function dryRun() {
    return readWeexSevenDryRunFromEnv();
  }

  function liveAllowed() {
    return serviceEnabled() && readWeexSevenEnabledFromEnv() && exitManagementReady;
  }

  function weexClient() {
    const creds = weexSevenCredentials();
    return creds ? createWeexClient(creds) : null;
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
      meta: { liveSubmit: liveAllowed() },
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
    const r = resolveBitgetOrderSize(margin, refPrice, meta, { dryRun: dryRun(), leverage });
    return r.ok ? Number(r.size) : null;
  }

  /**
   * @param {Array<Record<string, unknown>>} intents
   * @param {import("./seven-vip-engine.js").SevenVipCycle} cycle
   * @param {number} [cardId]
   */
  async function flushIntents(intents, cycle, cardId = 0) {
    if (!intents.length) return [];
    const client = weexClient();
    if (!client || dryRun()) {
      return intents.map((i) => ({ dryRun: true, intent: i.type }));
    }
    /** @type {Array<Record<string, unknown>>} */
    const results = [];
    for (const intent of intents) {
      try {
        const r = await executeSevenVipIntent(client, {
          intent,
          cycle,
          cardId,
          dryRun: false,
        });
        results.push({ intent: intent.type, ...r });
      } catch (e) {
        results.push({ intent: intent.type, ok: false, error: String(/** @type {Error} */ (e).message ?? e) });
        log.warn(`Seven VIP 执行意图失败 ${intent.type}: ${String(/** @type {Error} */ (e).message ?? e)}`);
      }
    }
    return results;
  }

  /**
   * @param {{
   *   cardId: number,
   *   channelId: string,
   *   parsed: Record<string, unknown>,
   *   rawContent?: string,
   *   entryPrice?: number,
   *   executionJson?: unknown,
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
    const sym = normalizeSymbol(input.parsed?.symbol ?? parseSevenVipMarketEntry(text)?.symbol ?? "");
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

    if (kind === "open") {
      const entry = parseSevenVipMarketEntry(text);
      if (!entry?.symbol) return { skipped: "open_parse_failed" };
      if (!(refFromParsed > 0)) {
        return { skipped: "missing_mark_price", symbol: entry.symbol };
      }
      const symKey = sevenVipCycleSymbolKey(entry.symbol);
      if (
        cycles.listOpen(channelId).some(
          (c) => sevenVipCycleSymbolKey(c.symbol) === symKey && c.leg !== "closed"
        )
      ) {
        return { skipped: "duplicate_open_same_symbol" };
      }
      if (readWeexSevenEnabledFromEnv() && serviceEnabled() && !exitManagementReady) {
        return { skipped: "exit_management_not_ready" };
      }
      const size = resolveSize(entry.symbol, refFromParsed);
      if (!(size > 0)) return { skipped: "invalid_order_size" };
      const cycleId = `sv-${input.cardId}-${nowMs}`;
      const cycle = createSevenVipCycle({
        cycleId,
        symbol: symKey,
        direction: entry.direction,
        entryPrice: refFromParsed,
        entryMs: nowMs,
        fullSize: size,
      });
      intents.push(sevenVipMarketOpenIntent(cycle, { cardId: input.cardId, dryRun: dryRun() }));
      cycles.put(cycle, channelId);
      const execResults = liveAllowed() ? await flushIntents(intents, cycle, input.cardId) : [];
      const record = {
        status: dryRun() ? "dry_run" : "open_placed",
        exchange: "weex_seven",
        liveSubmit: liveAllowed(),
        intents,
        execResults,
        cycle,
        lastEvent: "market_open",
        at: new Date().toISOString(),
      };
      await persist(
        input.cardId,
        { ...input.parsed, symbol: entry.symbol, direction: entry.direction },
        record
      );
      return { ok: true, dryRun: dryRun(), intents, record };
    }

    if (kind === "plan") {
      let cycle = sym ? cycles.get(channelId, sevenVipCycleSymbolKey(sym)) : null;
      if (!cycle) {
        const openList = cycles
          .listOpen(channelId)
          .filter((c) => c.leg === "primary" && !c.planAttached);
        cycle = openList.at(-1) ?? null;
      }
      if (!cycle) return { skipped: "no_open_cycle_for_plan" };
      const applied = applySevenVipPlan(cycle, text);
      if (!applied.ok) return { skipped: applied.reason };
      intents.push(...applied.intents);
      const cycleWithFlag = { ...applied.cycle, planPlaced: liveAllowed() };
      cycles.put(cycleWithFlag, channelId);
      const execResults = await flushIntents(applied.intents, cycleWithFlag, input.cardId);
      const record = {
        status: dryRun() ? "dry_run" : "plan_attached",
        exchange: "weex_seven",
        liveSubmit: liveAllowed(),
        intents: applied.intents,
        execResults,
        cycle: cycleWithFlag,
        lastEvent: "plan_attach",
        at: new Date().toISOString(),
      };
      await persist(input.cardId, input.parsed, record);
      return { ok: true, dryRun: dryRun(), intents: applied.intents, record };
    }

    if (kind === "stop_update") {
      const cycle = sym
        ? cycles.get(channelId, sevenVipCycleSymbolKey(sym))
        : cycles.listOpen(channelId).at(-1);
      if (!cycle) return { skipped: "no_cycle_for_stop" };
      const px = parseSevenVipStopUpdate(text);
      if (px == null) return { skipped: "stop_parse_failed" };
      const stopPx = applySevenVipStopUpdate(cycle, px);
      intents.push(...stopPx.intents);
      cycles.put(stopPx.cycle, channelId);
      const execResults = await flushIntents(stopPx.intents, stopPx.cycle, input.cardId);
      const record = {
        status: dryRun() ? "dry_run" : "stop_updated",
        intents: stopPx.intents,
        execResults,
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
    const cycle = cycles.get(channelId, sevenVipCycleSymbolKey(symbol));
    if (!cycle) return { intents: [] };
    const out = advanceSevenVipOnPrice(cycle, nowMs, markPrice);
    cycles.put(out.cycle, channelId);
    return { cycle: out.cycle, intents: out.intents };
  }

  /**
   * @param {string} channelId @param {string} symbol @param {number} markPrice @param {number} [nowMs]
   */
  async function onMarkPriceAndExecute(channelId, symbol, markPrice, nowMs = Date.now()) {
    const out = onMarkPrice(channelId, symbol, markPrice, nowMs);
    if (!out.cycle || !out.intents?.length) return out;
    const execResults = await flushIntents(out.intents, out.cycle, 0);
    return { ...out, execResults };
  }

  return {
    onTelegramCard,
    onMarkPrice,
    onMarkPriceAndExecute,
    cycles,
    serviceEnabled,
    dryRun,
    liveAllowed,
    setExitManagementReady(ready) {
      exitManagementReady = Boolean(ready);
    },
    exitManagementReady: () => exitManagementReady,
    readLiveSubmitEnabled: readWeexSevenEnabledFromEnv,
  };
}