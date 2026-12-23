/**
 * channel_profiles.json `placeAnOrder` 白名单 Telegram 群 → Debug 勾选平台自动开单。
 * `send` 只控制转发/CDP，不能单独授权下单。
 * 默认 20x、保证金 orderSizeUsdt（Debug 可调，默认 1U）、市价开仓。
 * 信号里的止损优先；没有止损时按参考价 5%。有止盈就附带，没有止盈也允许下单。
 */
import { fetchFuturesPrice, parseEntryPrice } from "./card-price-fetch.js";
import { isShortDirection } from "./card-direction.js";
import { normalizeExecution } from "./discord-signal-execution.js";
import { applyDefaultTpSl } from "./card-liquidation-engine.js";
import { parseEntryPriceForOrder } from "./bitget-order-from-signal.js";
import { priceStr } from "./bitget-tpsl-guard.js";
import { isPlaceAnOrderChannel } from "./telegram-channel-profiles.js";
import { isPlaceholderTradeSymbol } from "./symbol-aliases.js";
import { appendBitgetTradeAudit } from "./bitget-trade-audit-log.js";

export const TELEGRAM_TRADE_LEVERAGE = 10;
export const TELEGRAM_TRADE_INITIAL_SL_PCT = 10;

/**
 * Telegram 来源卡片能否自动下单。只认 placeAnOrder，不认 send，也不认 BITGET_AUTO_TRADE_CHANNEL_IDS。
 * @param {unknown} channelId
 * @param {string} [profilesFile]
 */
export function isTelegramAutoTradeChannel(channelId, profilesFile) {
  return isPlaceAnOrderChannel(channelId, profilesFile);
}

/** @returns {Record<string, unknown>} */
export function buildDefaultTelegramExitPlan() {
  return {
    takeProfitSizePcts: [30, 30, 40],
    slTrailAfterTp: ["entry", "tp1"],
    defaultApplied: true,
    slPct: TELEGRAM_TRADE_INITIAL_SL_PCT,
    tpPcts: [5, 8, 12],
  };
}

/**
 * @param {unknown} raw
 * @returns {number | null}
 */
function parseSlNum(raw) {
  const n = Number(String(raw ?? "").replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** @param {unknown} entry */
function isMarketEntryLabel(entry) {
  const s = String(entry ?? "").trim();
  return !s || /市[价價]|现价|market/i.test(s);
}

/** @param {unknown[]} vals */
function firstNonBlank(...vals) {
  for (const v of vals) {
    const s = String(v ?? "").trim();
    if (s) return s;
  }
  return "";
}

/** @param {unknown[]} vals */
function firstRealSymbol(...vals) {
  for (const v of vals) {
    const s = String(v ?? "").trim();
    if (s && !isPlaceholderTradeSymbol(s)) return s;
  }
  return "";
}

/** @param {number} price */
function formatFetchedPrice(price) {
  return price.toFixed(8).replace(/0+$/, "").replace(/\.$/, "");
}

/**
 * 市价 / 缺价时补标记价或最新价，便于默认止盈止损。
 * `fetchPrice` 可注入，单测不访问网络。
 * @param {Record<string, unknown>} parsed
 * @param {ReturnType<typeof normalizeExecution>} execution
 * @param {string} symbol
 * @param {{ fetchPrice?: (symbol: string) => Promise<{ price?: number }> }} [opts]
 */
export async function enrichTelegramMarketEntry(parsed, execution, symbol, opts = {}) {
  const sym = firstRealSymbol(symbol, parsed.symbol, execution.symbol);
  if (!sym) return;
  const entryRaw = firstNonBlank(parsed.entry, execution.planned?.entryPrice);
  if (!opts.forceLivePrice && !isMarketEntryLabel(entryRaw)) return;
  const fetchPrice = opts.fetchPrice ?? fetchFuturesPrice;
  try {
    const { price } = await fetchPrice(sym);
    if (!Number.isFinite(price) || price <= 0) return;
    const entry = formatFetchedPrice(price);
    parsed.entry = entry;
    parsed.orderMode = String(parsed.orderMode ?? "market");
    execution.planned.entryPrice = entry;
    if (!execution.symbol || isPlaceholderTradeSymbol(execution.symbol)) execution.symbol = sym;
    if (!parsed.symbol || isPlaceholderTradeSymbol(String(parsed.symbol))) parsed.symbol = sym;
  } catch {
    /* 拉价失败时，若正文/解析里已有止损，后续仍可下单 */
  }
}

/**
 * 按参考价生成默认 5% 止损。止盈列表仅在调用方需要时使用，开仓不会据此发明止盈。
 * @param {number} refPrice
 * @param {string} direction
 */
export function buildTelegramMarkTpsl(refPrice, direction) {
  const isShort = isShortDirection(direction);
  const applied = applyDefaultTpSl(refPrice, isShort, [], null);
  return {
    takeProfits: applied.tps.map((p) => priceStr(p)),
    stopLoss: priceStr(applied.sl),
    exitPlan: buildDefaultTelegramExitPlan(),
  };
}

/**
 * 合并 execution → parsed；有有效参考价时固定按实时价 ±5% SL / 默认 TP 下单。
 * @param {Record<string, unknown>} parsed
 * @param {ReturnType<typeof normalizeExecution>} execution
 */
function isTelegramTradeParser(parsed) {
  return String(parsed?.parser ?? "") === "telegram";
}

/**
 * 用参考价补缺失的止损。已有止损、止盈保持不变，不补造止盈。
 * @param {Record<string, unknown>} parsed
 * @param {ReturnType<typeof normalizeExecution>} execution
 * @param {number} refPrice
 */
export function fillMissingAutoTradeTpslAtMark(parsed, execution, refPrice) {
  const direction = firstNonBlank(parsed.direction, execution.direction);
  if (!(refPrice > 0) || !direction) return { parsed, execution };

  /** @type {Record<string, unknown>} */
  const next = { ...parsed };
  const ex = { ...execution, planned: { ...(execution.planned ?? {}) } };

  const entryNum =
    parseEntryPriceForOrder(String(next.entry ?? ""), direction) ??
    parseEntryPrice(next.entry) ??
    refPrice;
  if (entryNum > 0 && (isMarketEntryLabel(next.entry) || !String(next.entry ?? "").trim())) {
    const entry = formatFetchedPrice(refPrice);
    next.entry = entry;
    ex.planned.entryPrice = entry;
    next.orderMode = String(next.orderMode ?? "market");
  }

  const hasSl = parseSlNum(next.stopLoss) != null || parseSlNum(ex.planned?.stopLossPrice) != null;

  if (!hasSl) {
    const markTpsl = buildTelegramMarkTpsl(refPrice, direction);
    next.stopLoss = markTpsl.stopLoss;
    ex.planned.stopLossPrice = markTpsl.stopLoss;
  }

  if (telegramTradeRequiresTpsl(ex)) {
    next.signalPhase = "full";
    next.awaitingTpsl = false;
  }

  if (next.symbol) ex.symbol = String(next.symbol);
  if (next.direction) ex.direction = String(next.direction);
  return { parsed: next, execution: ex };
}

export function prepareTelegramTradeParsed(parsed, execution) {
  /** @type {Record<string, unknown>} */
  const next = { ...parsed };
  const isTelegram = isTelegramTradeParser(next);
  if (isTelegram) next.parser = "telegram";
  if (!next.orderMode && (isTelegram || isMarketEntryLabel(next.entry))) next.orderMode = "market";
  const realSymbol = firstRealSymbol(execution.symbol, next.symbol);
  next.symbol = realSymbol || firstNonBlank(execution.symbol, next.symbol);
  next.direction = firstNonBlank(execution.direction, next.direction);
  next.entry = firstNonBlank(next.entry, execution.planned?.entryPrice);
  if (isMarketEntryLabel(next.entry)) {
    const plannedEntry = String(execution.planned?.entryPrice ?? "").trim();
    if (plannedEntry && !isMarketEntryLabel(plannedEntry)) next.entry = plannedEntry;
  }

  const direction = next.direction;
  const entryNum =
    parseEntryPriceForOrder(next.entry, direction) ??
    parseEntryPrice(next.entry) ??
    null;

  /** @type {string[]} */
  let tps = (Array.isArray(next.takeProfits) ? next.takeProfits : []).map((x) => String(x ?? "").trim()).filter(
    Boolean
  );
  let slRaw = firstNonBlank(next.stopLoss, execution.planned?.stopLossPrice);
  if (!tps.length && Array.isArray(execution.planned?.takeProfitPrices)) {
    tps = execution.planned.takeProfitPrices.map((x) => String(x ?? "").trim()).filter(Boolean);
  }

  if (entryNum && entryNum > 0 && parseSlNum(slRaw) == null) {
    const markTpsl = buildTelegramMarkTpsl(entryNum, direction);
    slRaw = markTpsl.stopLoss;
    next.defaultStopApplied = true;
  }

  next.takeProfits = tps;
  next.stopLoss = slRaw;
  const hasTpsl = tps.length >= 1 && Boolean(slRaw);
  if (hasTpsl) {
    next.signalPhase = "full";
    next.awaitingTpsl = false;
  } else if (next.signalPhase === "open" || next.awaitingTpsl === true) {
    next.signalPhase = "open";
    next.awaitingTpsl = true;
  } else {
    next.signalPhase = "open";
    next.awaitingTpsl = true;
  }
  if (next.exitPlan && typeof next.exitPlan === "object") {
    execution.planned.exitPlan = /** @type {Record<string, unknown>} */ (next.exitPlan);
  }
  execution.planned.takeProfitPrices = tps;
  execution.planned.stopLossPrice = slRaw;
  if (next.entry && (!execution.planned.entryPrice || isMarketEntryLabel(execution.planned.entryPrice))) {
    execution.planned.entryPrice = next.entry;
  }
  if (next.symbol) execution.symbol = String(next.symbol);
  if (next.direction) execution.direction = String(next.direction);

  return { parsed: next, execution };
}

/**
 * 自动开单前：补市价入场 + 缺省 TP/SL（5/8/12% + 5% SL）。
 * @param {Record<string, unknown>} parsed
 * @param {ReturnType<typeof normalizeExecution>} execution
 * @param {string} symbol
 */
/**
 * 把正文里的币种/方向/入场/止盈/止损补进空白字段。已有数值不被覆盖。
 * @param {Record<string, unknown>} parsed
 * @param {ReturnType<typeof normalizeExecution>} execution
 */
export function absorbTelegramSignalFields(parsed, execution) {
  if (!execution.planned) execution.planned = { entryPrice: "", takeProfitPrices: [], stopLossPrice: "" };
  const raw = firstNonBlank(parsed.rawContent, parsed.body, parsed.text);
  const fromText = raw ? extractTelegramTradeFields(raw) : null;

  const symbol = firstRealSymbol(parsed.symbol, execution.symbol, fromText?.symbol);
  if (symbol) {
    parsed.symbol = symbol;
    if (!execution.symbol || isPlaceholderTradeSymbol(execution.symbol)) execution.symbol = symbol;
  }

  const direction = firstNonBlank(parsed.direction, execution.direction, fromText?.direction);
  if (direction) {
    parsed.direction = direction;
    if (!String(execution.direction ?? "").trim()) execution.direction = direction;
  }

  let entry = firstNonBlank(parsed.entry, execution.planned.entryPrice);
  if ((!entry || isMarketEntryLabel(entry)) && fromText?.entry && !isMarketEntryLabel(fromText.entry)) {
    entry = fromText.entry;
  }
  if (entry) {
    parsed.entry = entry;
    const plannedEntry = String(execution.planned.entryPrice ?? "").trim();
    if (!plannedEntry || (isMarketEntryLabel(plannedEntry) && !isMarketEntryLabel(entry))) {
      execution.planned.entryPrice = entry;
    }
  }

  const plannedTps = Array.isArray(execution.planned.takeProfitPrices) ? execution.planned.takeProfitPrices : [];
  const parsedTps = Array.isArray(parsed.takeProfits) ? parsed.takeProfits : [];
  /** @type {string[]} */
  let tps = (plannedTps.length ? plannedTps : parsedTps).map((x) => String(x ?? "").trim()).filter(Boolean);
  if (!tps.length && fromText?.takeProfits?.length) tps = fromText.takeProfits;
  if (tps.length) {
    parsed.takeProfits = tps;
    if (!plannedTps.length) execution.planned.takeProfitPrices = tps;
  }

  const sl = firstNonBlank(parsed.stopLoss, execution.planned.stopLossPrice, fromText?.stopLoss);
  if (sl) {
    parsed.stopLoss = sl;
    if (!String(execution.planned.stopLossPrice ?? "").trim()) execution.planned.stopLossPrice = sl;
  }
}

/**
 * @param {Record<string, unknown>} parsed
 * @param {ReturnType<typeof normalizeExecution>} execution
 * @param {string} symbol
 * @param {{ fetchPrice?: (symbol: string) => Promise<{ price?: number }> }} [opts]
 */
export async function prepareAutoTradeForOrder(parsed, execution, symbol, opts = {}) {
  const nextParsed = { ...parsed };
  const nextEx = { ...execution, planned: { ...(execution.planned ?? {}) } };
  const hinted = firstRealSymbol(symbol);
  if (hinted) {
    if (!nextParsed.symbol || isPlaceholderTradeSymbol(String(nextParsed.symbol))) nextParsed.symbol = hinted;
    if (!nextEx.symbol || isPlaceholderTradeSymbol(nextEx.symbol)) nextEx.symbol = hinted;
  }
  absorbTelegramSignalFields(nextParsed, nextEx);
  const entryForLive = firstNonBlank(nextParsed.entry, nextEx.planned?.entryPrice);
  const forceLive =
    isTelegramTradeParser(nextParsed) || isMarketEntryLabel(entryForLive) || Boolean(opts.forceLivePrice);
  await enrichTelegramMarketEntry(nextParsed, nextEx, hinted || String(nextParsed.symbol ?? ""), {
    ...opts,
    forceLivePrice: forceLive,
  });
  return prepareTelegramTradeParsed(nextParsed, nextEx);
}

/** @param {ReturnType<typeof normalizeExecution>} execution */
export function telegramTradeRequiresStopLoss(execution) {
  return parseSlNum(execution.planned?.stopLossPrice) != null;
}

/** @param {ReturnType<typeof normalizeExecution>} execution */
export function telegramTradeRequiresTpsl(execution) {
  const tps = execution.planned?.takeProfitPrices ?? [];
  return tps.length >= 1 && telegramTradeRequiresStopLoss(execution);
}

/**
 * 分阶段市价开仓（initial / #SYMBOL+方向）可无完整 TP/SL，用 initialSlPct 先开仓。
 * @param {Record<string, unknown>} parsed
 * @param {ReturnType<typeof normalizeExecution>} execution
 */
export function telegramTradeCanStagedOpen(parsed, execution) {
  const sym = String(parsed.symbol ?? execution.symbol ?? "").trim();
  const dir = String(parsed.direction ?? execution.direction ?? "").trim();
  if (!sym || sym === "待补充" || !dir) return false;
  return (
    parsed.signalPhase === "open" ||
    parsed.awaitingTpsl === true ||
    (parsed.orderMode === "market" && !telegramTradeRequiresTpsl(execution))
  );
}

/**
 * 从 Telegram 正文抽出可用字段。缺币种或方向时仍返回已识别的止盈止损。
 * @param {unknown} raw
 */
export function extractTelegramTradeFields(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return { symbol: "", direction: "", entry: "", takeProfits: [], stopLoss: "" };

  let symbol = "";
  const labeled = text.match(/币[种種][：:]\s*([A-Z0-9]+)/i);
  if (labeled) symbol = String(labeled[1]).replace(/USDT$/i, "").toUpperCase();
  if (!symbol) {
    const hashes = [...text.matchAll(/#\s*([A-Za-z0-9\u4e00-\u9fff]{1,12})/gu)]
      .map((m) => {
        const raw = String(m[1]).trim();
        return /^[A-Za-z0-9]+$/.test(raw) ? raw.toUpperCase() : raw;
      })
      .filter((s) => s && s.toUpperCase() !== "PROM");
    if (hashes.length) symbol = hashes[0].replace(/USDT$/i, "");
  }
  if (!symbol) {
    const mkt = text.match(/#\s*([\u4e00-\u9fff]{2,8})\s+市[价價]\s*[多空]/);
    if (mkt) symbol = mkt[1].trim();
  }
  if (!symbol) {
    const mkt2 = text.match(/市[价價]\s*[多空]\s+([\d.]+)/i);
    const hashCn = text.match(/#\s*([\u4e00-\u9fff]{1,8})/);
    if (mkt2 && hashCn) symbol = hashCn[1].trim();
  }
  if (!symbol) {
    const pair = text.match(/\b([A-Z]{2,12})\s*\/\s*USDT/i);
    if (pair) symbol = String(pair[1]).toUpperCase();
  }

  let direction = "";
  const dirBlock = text.match(/方向[：:][^\n]*/i)?.[0] ?? text;
  if (/空|📉|🔻|sell|short/i.test(dirBlock) && !/多|long|buy|📈/i.test(dirBlock)) {
    direction = "short";
  } else if (/多|📈|🚀|long|buy/i.test(dirBlock)) {
    direction = "long";
  }
  if (!direction && /市[价價]\s*空|空\s*市[价價]/.test(text)) direction = "short";
  if (!direction && /市[价價]\s*多|多\s*市[价價]/.test(text)) direction = "long";

  let entry =
    text.match(/(?:进场|進場|入场|入場)[点點价價格格]?[：:]\s*([^\n]+)/i)?.[1]?.trim() ??
    text.match(/entry[：:]\s*([^\n]+)/i)?.[1]?.trim() ??
    "";
  if (!entry) {
    const mktEntry = text.match(/市[价價]\s*[多空]\s+([\d.]+)/i)?.[1];
    if (mktEntry) entry = mktEntry.trim();
  }

  const tpRaw =
    text.match(/(?:获利|獲利|止盈)[目标標]?[：:]\s*([^\n]+)/i)?.[1]?.trim() ??
    text.match(/take\s*profit[：:]\s*([^\n]+)/i)?.[1]?.trim() ??
    "";
  /** @type {string[]} */
  const takeProfits = tpRaw
    ? tpRaw
        .split(/[,，/|\s—–~～-]+/)
        .map((s) => s.trim())
        .filter((s) => /^[\d.]+$/.test(s) && Number(s) > 0)
    : [];

  const stopLoss =
    text.match(/(?:止损|止損)[位置]?[：:]\s*([^\n]+)/i)?.[1]?.trim() ??
    text.match(/stop\s*loss[：:]\s*([^\n]+)/i)?.[1]?.trim() ??
    "";

  return { symbol, direction, entry, takeProfits, stopLoss };
}

/** @param {string} line */
function parseTakeProfitTokens(line) {
  return String(line ?? "")
    .split(/[,，/|\s—–~～-]+/)
    .map((s) => s.trim())
    .filter((s) => /^[\d.]+$/.test(s) && Number(s) > 0);
}

/** @param {string} line */
function parseStopLossToken(line) {
  const s = String(line ?? "").trim();
  if (!s || /移動|移动/.test(s) && !/^[\d.]/.test(s)) return "";
  const m = s.match(/^([\d.]+)/);
  if (m && /^[\d.]+$/.test(m[1])) return m[1];
  const n = parseTakeProfitTokens(s)[0];
  return n ?? "";
}

/**
 * 多段连发正文：取**最后一组**与方向一致的止盈/止损（核动力等频道常见）。
 * @param {unknown} raw
 */
export function extractTelegramTradeFieldsLatest(raw) {
  const base = extractTelegramTradeFields(raw);
  const text = String(raw ?? "").trim();
  if (!text) return { ...base, addEntry: "" };

  const tpMatches = [...text.matchAll(/(?:获利|獲利|止盈)[目标標]?[：:]\s*([^\n#]+)/gi)];
  /** @type {string[]} */
  let takeProfits = [];
  for (let i = tpMatches.length - 1; i >= 0; i--) {
    const tps = parseTakeProfitTokens(tpMatches[i][1]);
    if (tps.length) {
      takeProfits = tps;
      break;
    }
  }

  const slMatches = [...text.matchAll(/(?:止损|止損)(?!移)[位置]?[：:]\s*([^\n#]+)/gi)];
  let stopLoss = "";
  for (let i = slMatches.length - 1; i >= 0; i--) {
    const sl = parseStopLossToken(slMatches[i][1]);
    if (sl) {
      stopLoss = sl;
      break;
    }
  }

  const addM = text.match(/(?:補倉|补仓)[：:]\s*([\d.]+)/i);
  const addEntry = addM ? String(addM[1]).trim() : "";

  const entryFromPrice = text.match(/(?:市[价價]\s*)?(?:多|空)\s+([\d.]+)/i)?.[1];
  const entry = base.entry || (entryFromPrice ? entryFromPrice.trim() : "");

  return {
    ...base,
    entry,
    takeProfits: takeProfits.length ? takeProfits : base.takeProfits,
    stopLoss: stopLoss || base.stopLoss,
    addEntry,
  };
}

/**
 * Debug 模拟用：轻量解析 Telegram 结构化信号正文。
 * @param {unknown} raw
 * @returns {{ symbol: string; direction: string; entry: string; takeProfits: string[]; stopLoss: string } | null}
 */
export function parseTelegramTradeTextLite(raw) {
  const fields = extractTelegramTradeFields(raw);
  if (!fields.symbol || !fields.direction) return null;
  return fields;
}

/**
 * Telegram 自动下单未捕获异常 → 审计 + 卡片 weexOrder/bitgetOrder 字段。
 * @param {ReturnType<typeof import("./store.js").openStore> extends Promise<infer S> ? S : never} [store]
 * @param {{ cardId: number; channelId?: string; channelName?: string; symbol?: string; direction?: string; parsed?: Record<string, unknown>; exchange: "weex"|"bitget"; error: string; reason?: string }} input
 */
export async function persistTelegramAutoTradeFailure(store, input) {
  const failedOrder = {
    status: "failed",
    reason: input.reason ?? "exception",
    error: input.error,
    exchange: input.exchange,
    at: new Date().toISOString(),
  };
  appendBitgetTradeAudit({
    exchange: input.exchange,
    event: "telegram_autotrade_exception",
    cardId: input.cardId,
    channelId: input.channelId,
    channelName: input.channelName,
    symbol: input.symbol,
    direction: input.direction,
    bitgetOrder: failedOrder,
    meta: { error: input.error },
  });
  if (!store?.updateSignalCard || !input.cardId) return;
  let base = input.parsed && typeof input.parsed === "object" ? { ...input.parsed } : {};
  try {
    const card = await store.getSignalCardById?.(input.cardId);
    const raw = card?.parsed_json ?? card?.parsedJson;
    if (raw && typeof raw === "object") base = { .../** @type {Record<string, unknown>} */ (raw) };
    else if (typeof raw === "string") {
      try {
        base = { ...JSON.parse(raw) };
      } catch {
        /* keep */
      }
    }
  } catch {
    /* ignore */
  }
  const key = input.exchange === "weex" ? "weexOrder" : "bitgetOrder";
  const next = { ...base, [key]: failedOrder, autoTradeLastError: input.error };
  try {
    await store.updateSignalCard(input.cardId, { parsedJson: next });
  } catch {
    /* 写入失败不阻断 */
  }
}
