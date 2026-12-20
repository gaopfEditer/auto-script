import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import WebSocket from "ws";
import { createTaskosLiveFeedServer } from "./taskos-live-feed-server.js";
import {
  AUTOSCRIPT_CARD_SOURCE,
  AUTOSCRIPT_CDP_SOURCE,
  AUTOSCRIPT_ORDER_SOURCE,
  feedSourceList,
  hongKongDay,
  loadFeedItemsFromFiles,
  mapCollectUiCard,
  mapCollectUiMessage,
  mapPipelineAuditRow,
  mapPublishLogRow,
  cdpQueueJobId,
  mapRangePendingItem,
  mapTradeAuditRow,
  matchKolvipAutotradeChannel,
  matchKolvipStrategyChannel,
  telegramFeedSourceId,
  mapOperateCopyTradeCard,
  dedupeTelegramPriorityItems,
  autoscriptOrderItemId,
  mergePriorityItems,
  orderItemMeaningfullyChanged,
  enrichCdpItemsFromRunStart,
  itemBelongsToFeedSource,
  itemsForSource,
  QUEUE_LIMIT,
  COPY_QUEUE_LIMIT,
  memoryLimitForSource,
  clampQueueLimit,
  BINANCE_COPY_SOURCE,
  buildCopyLeadSourceEntries,
  copyLeadRowsToFeedSources,
  sourcesPayload,
  dedupeCopyPriorityItems,
  copyPriorityLogicalKey,
} from "./taskos-live-feed.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "taskos-live-feed-"));
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

test("copy lead sources carry win_rate from by_lead and rank", () => {
  const rows = buildCopyLeadSourceEntries({
    leads: [{ id: "507", name: "熬鹰", enabled: true }, { id: "x", name: "爽翻翻", enabled: true }],
    byLead: {
      507: { win_rate_pct: 62.5, trip_count: 8, sum_actual_r: 2.4 },
    },
    rankRows: [{ name: "爽翻翻", win_rate: 55, count: 6, r: 1.2 }],
  });
  const sources = copyLeadRowsToFeedSources(rows);
  const row507 = rows.find((r) => r.id === "507");
  assert.equal(row507?.round_count, 8);
  assert.equal(row507?.settled, 8);
  assert.equal(row507?.actual_r, 2.4);
  assert.equal(row507?.total_r, 2.4);
  const src507 = sources.find((s) => s.leadId === "507");
  assert.equal(src507?.win_rate, 62.5);
  assert.equal(src507?.actual_r, 2.4);
  assert.equal(src507?.total_r, 2.4);
  assert.equal(src507?.round_count, 8);
  assert.equal(src507?.settled, 8);
  const shuang = sources.find((s) => s.leadId === "x");
  assert.equal(shuang?.win_rate, 55);
  assert.equal(shuang?.settled, 6);
  assert.equal(shuang?.total_r, 1.2);
  const body = sourcesPayload({ copyLeads: rows });
  const api507 = body.sources.find((s) => s.id === "copy_lead_507");
  assert.equal(api507?.win_rate, 62.5);
  assert.equal(api507?.total_r, 2.4);
  assert.equal(api507?.settled, 8);
});

test("dedupeCopyPriorityItems keeps settled round and drops stale open ghost", () => {
  const source = "copy_lead_507";
  const settled = mapOperateCopyTradeCard({
    tweet_id: "old-close-id",
    source_mode: "binance_copy_trading",
    user_handle: "copy-507",
    list_id: "binance:copy:507",
    content_id: "close-stable",
    created_at: "2026-11-28T15:02:49+08:00",
    signal: {
      coins: ["KAVAUSDT"],
      direction: "long",
      raw_action: "平多",
      copy_settlement: {
        status: "settled",
        role: "round",
        symbol: "KAVAUSDT",
        pnl_pct: 3.91,
        close_content_id: "close-stable",
        open_content_id: "open-stable",
        actual_r: 0.8,
      },
      copy_round_legs: { open_entry_px: 0.0277, close_exit_px: 0.0288 },
    },
  });
  const ghostOpen = mapOperateCopyTradeCard({
    tweet_id: "open-stable",
    source_mode: "binance_copy_trading",
    user_handle: "copy-507",
    list_id: "binance:copy:507",
    content_id: "open-stable",
    created_at: "2026-11-28T10:00:00+08:00",
    signal: {
      coins: ["KAVAUSDT"],
      direction: "long",
      raw_action: "开多",
      copy_settlement: { status: "open", role: "open", symbol: "KAVAUSDT" },
    },
  });
  const legacyDup = {
    type: "priority_card",
    id: `copy:${source}:old-close-id`,
    source,
    createdAt: "2026-11-28T15:02:49+08:00",
    card: { symbol: "KAVAUSDT", cardId: "old-close-id", title: "熬鹰" },
    meta: {
      event: "copy_settled",
      copySettlement: { status: "settled", close_content_id: "close-stable", symbol: "KAVAUSDT" },
    },
  };
  assert.ok(settled);
  const out = dedupeCopyPriorityItems([ghostOpen, legacyDup, settled]);
  assert.equal(out.length, 1);
  assert.equal(out[0].id, settled.id);
  assert.equal(out[0].meta.actual_r, 0.8);
  assert.equal(copyPriorityLogicalKey(legacyDup), copyPriorityLogicalKey(settled));
});

test("mapOperateCopyTradeCard uses stable open_content_id queue id", () => {
  const open = mapOperateCopyTradeCard({
    tweet_id: "tweet-old",
    content_id: "open-stable-9",
    source_mode: "binance_copy_trading",
    user_handle: "copy-abc",
    list_id: "binance:copy:abc",
    created_at: "2026-11-28T04:00:00+08:00",
    signal: {
      coins: ["BTC"],
      direction: "long",
      raw_action: "开多",
      copy_settlement: { status: "open", role: "open", symbol: "BTCUSDT", open_content_id: "open-stable-9" },
    },
  });
  assert.equal(open?.id, "copy:open:copy_lead_abc:open-stable-9");
  const newer = mapOperateCopyTradeCard({
    tweet_id: "tweet-new",
    content_id: "open-stable-9",
    source_mode: "binance_copy_trading",
    user_handle: "copy-abc",
    list_id: "binance:copy:abc",
    created_at: "2026-11-28T04:00:00+08:00",
    signal: {
      coins: ["BTC"],
      direction: "long",
      raw_action: "开多",
      copy_settlement: { status: "open", role: "open", symbol: "BTCUSDT", open_content_id: "open-stable-9" },
    },
  });
  assert.equal(newer?.id, open?.id);
});

test("itemsForSource aggregates binance copy under binance_copy_trading", () => {
  const lead = {
    id: "copy:x:1",
    source: "copy_lead_abc",
    createdAt: "2026-11-29T08:00:00.000Z",
    card: {},
    meta: {},
  };
  assert.equal(itemBelongsToFeedSource(lead, BINANCE_COPY_SOURCE.id), true);
  const rows = itemsForSource([lead], BINANCE_COPY_SOURCE.id, 50);
  assert.equal(rows.length, 1);
});

test("copy sources default queue cap keeps 30d-scale history; other sources stay at 200", () => {
  const copyItems = [];
  const otherItems = [];
  const start = Date.parse("2026-11-01T00:00:00.000Z");
  for (let i = 0; i < 250; i++) {
    const createdAt = new Date(start + i * 1000).toISOString();
    copyItems.push({ id: "copy:" + i, source: "copy_lead_x", createdAt, card: {}, meta: {} });
    otherItems.push({ id: "tg:" + i, source: "tg_1", createdAt, card: {}, meta: {} });
  }
  assert.equal(memoryLimitForSource("copy_lead_x"), COPY_QUEUE_LIMIT);
  assert.equal(memoryLimitForSource(BINANCE_COPY_SOURCE.id), COPY_QUEUE_LIMIT);
  assert.equal(memoryLimitForSource("autoscript_cards"), QUEUE_LIMIT);
  assert.equal(itemsForSource(copyItems, "copy_lead_x").length, 250);
  assert.equal(itemsForSource(copyItems, "copy_lead_x", 200).length, 200);
  assert.equal(itemsForSource(otherItems, "tg_1").length, 200);
  assert.equal(clampQueueLimit(99999, "copy_lead_x"), COPY_QUEUE_LIMIT);
  assert.equal(clampQueueLimit(500, "tg_1"), QUEUE_LIMIT);
});

test("whitelist matches only the six autotrade channels", () => {
  assert.equal(matchKolvipAutotradeChannel({ channelId: "kolvip-scan-39" })?.name, "华尔街女王");
  assert.equal(matchKolvipAutotradeChannel({ channelName: "零下二度VIP禁言群" })?.sourceId, "kolvip_lingxia");
  assert.equal(matchKolvipAutotradeChannel({ messageId: "kolvip-31-123" })?.name, "FX-黄金信号");
  assert.equal(matchKolvipAutotradeChannel({ channelName: "kacang-团队" })?.key, "kacang");
  assert.equal(matchKolvipAutotradeChannel({ channelId: "1444967547169669160" })?.name, "币安杀手");
  assert.equal(matchKolvipAutotradeChannel({ channelName: "熬鹰" })?.sourceId, "kolvip_aoying");
  assert.equal(matchKolvipAutotradeChannel({ channelName: "btc乔乔", channelId: "kolvip-scan-44" }), null);
  assert.equal(feedSourceList().filter((s) => s.id.startsWith("kolvip_")).length, 6);
});

test("strategy and telegram feed matchers", () => {
  assert.equal(matchKolvipStrategyChannel({ channelId: "kolvip-scan-1" })?.name, "大镖客会员策略");
  assert.equal(matchKolvipStrategyChannel({ channelName: "dr-hash延报" })?.sourceId, "strategy_drhash");
  assert.equal(telegramFeedSourceId("-1001720924085"), "tg_1001720924085");
  const copy = mapOperateCopyTradeCard({
    id: "bct_x1",
    source_mode: "binance_copy_trading",
    author: "测试带单员",
    user_handle: "copy-lead1",
    list_id: "binance:copy:lead1",
    text: "开多 BTC",
    created_at: "2026-11-28T04:00:00.000Z",
  });
  assert.equal(copy?.source, "copy_lead_lead1");
  assert.match(copy?.card?.text || "", /开多/);
  const settled = mapOperateCopyTradeCard({
    tweet_id: "close1",
    source_mode: "binance_copy_trading",
    author: "熬鹰",
    user_handle: "copy-507",
    list_id: "binance:copy:507",
    created_at: "2026-11-28T15:02:49+08:00",
    signal: {
      coins: ["KAVAUSDT"],
      direction: "long",
      raw_action: "平多",
      summary: "回合摘要",
      copy_settlement: {
        status: "settled",
        role: "round",
        symbol: "KAVAUSDT",
        pnl_pct: 3.91,
        close_content_id: "close1",
      },
      copy_round_legs: { open_entry_px: 0.0277, close_exit_px: 0.0288 },
    },
  });
  assert.ok(settled);
  assert.match(settled.card.text, /回合结算/);
  assert.equal(settled.card.yield_pct, 3.91);
  assert.equal(settled.meta.event, "copy_settled");
  const closeOnly = mapOperateCopyTradeCard({
    tweet_id: "674d2851c8d4c21c1792",
    source_mode: "binance_copy_trading",
    author: "IMPERIAL TRADE",
    list_id: "binance:copy:5230099962881911809",
    created_at: "2026-12-05T06:20:00+08:00",
    signal: {
      coins: ["MEMEUSDT"],
      direction: "short",
      raw_action: "平空",
      entry: "0.0003656",
      copy_settlement: { role: "close" },
      copy_round_legs: { open_entry_px: 0.0003742, close_exit_px: 0.0003656 },
    },
  });
  assert.ok(closeOnly);
  assert.equal(closeOnly.meta.event, "copy_close");
  assert.ok(Number(closeOnly.card.yield_pct) > 0);
  assert.equal(closeOnly.card.avg_entry_px, 0.0003742);
  assert.match(closeOnly.card.copy_summary || "", /均价 0\.0003742/);
  assert.match(closeOnly.card.text, /盈亏 \+2\.30%/);
  assert.match(closeOnly.card.copy_summary || "", /平仓价 0\.0003656/);
  assert.equal(
    mapOperateCopyTradeCard({
      source_mode: "binance_copy_trading",
      tweet_id: "open1",
      signal: { copy_settlement: { status: "settled", role: "open" } },
    }),
    null,
  );
});

test("pipeline English card and failed trade map to feed items", () => {
  const created = mapPipelineAuditRow({
    at: "2026-11-24T18:42:52.271Z",
    event: "card_create",
    channelId: "kolvip-scan-39",
    channelName: "华尔街女王",
    cardId: 3134,
    messageId: "kolvip-39-37159",
    symbol: "XAUUSDT",
    direction: "SHORT",
    result: "created",
  });
  assert.equal(created.length, 2);
  assert.equal(created[0].source, AUTOSCRIPT_CARD_SOURCE.id);
  assert.equal(created[1].source, "kolvip_huajie");
  assert.equal(created[0].card.symbol, "XAUUSDT");
  assert.equal(created[0].card.direction, "SHORT");

  const trade = mapPipelineAuditRow({
    at: "2026-11-24T18:42:52.271Z",
    event: "trade",
    channelId: "kolvip-scan-39",
    channelName: "华尔街女王",
    cardId: 3134,
    target: "bitget",
    result: "attempted",
    reason: "invalid_symbol_or_direction",
  });
  assert.equal(trade.length, 1);
  assert.equal(trade[0].source, AUTOSCRIPT_ORDER_SOURCE.id);
  assert.equal(trade[0].card.reason, "invalid_symbol_or_direction");
  assert.equal(trade[0].card.exchange, "bitget");
  assert.equal(trade[0].id, "order:bitget:3134");
});

test("ingest from non-whitelist is ignored; whitelist becomes message detail", () => {
  assert.deepEqual(mapPipelineAuditRow({
    event: "ingest",
    channelId: "kolvip-scan-44",
    channelName: "btc乔乔",
    messageId: "kolvip-44-1",
    result: "parse_failed",
  }), []);
  const rows = mapPipelineAuditRow({
    at: "2026-11-25T01:00:00.000Z",
    event: "ingest",
    channelId: "kolvip-scan-27",
    messageId: "kolvip-27-1",
    result: "ok",
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, "kolvip_aoying");
  assert.equal(rows[0].meta.kind, "message");
});

test("trade audit and pending range map order statuses", () => {
  const failed = mapTradeAuditRow({
    at: "2026-11-24T18:42:52.261Z",
    exchange: "weex",
    event: "order_persist",
    cardId: 3134,
    symbol: "XAUUSDT",
    direction: "SHORT",
    bitgetOrder: { status: "failed", reason: "invalid_symbol_or_direction" },
  });
  assert.equal(failed.source, AUTOSCRIPT_ORDER_SOURCE.id);
  assert.equal(failed.card.status, "failed");
  assert.equal(failed.card.exchange, "weex");
  assert.equal(failed.id, "order:weex:3134");
  const pending = mapRangePendingItem({
    key: "bitget:3117",
    exchange: "bitget",
    cardId: 3117,
    symbol: "XAUUSD",
    direction: "SELL",
    status: "waiting",
    createdAt: "2026-11-25T01:00:00.000Z",
    range: { low: 3568, high: 3590 },
  });
  assert.equal(pending.card.status, "waiting");
  assert.match(String(pending.card.text), /待触发区间市价/);
  assert.equal(pending.id, "order:bitget:3117");
  assert.equal(mapRangePendingItem({ ...pending.card, status: "filled" }), null);
});

test("repeated order_persist rows for the same venue+card upsert instead of appending new cards", () => {
  const base = {
    exchange: "bitget",
    event: "order_persist",
    cardId: 3141,
    symbol: "MMT",
    direction: "long",
    bitgetOrder: { status: "tpsl_set", openOrderId: "1509314912147116033" },
  };
  const first = mapTradeAuditRow({ ...base, at: "2026-11-25T05:12:34.899Z" });
  const again = mapTradeAuditRow({ ...base, at: "2026-11-25T10:44:53.536Z" });
  assert.equal(first.id, "order:bitget:3141");
  assert.equal(again.id, first.id);
  assert.notEqual(first.createdAt, again.createdAt);
  const filled = mapTradeAuditRow({
    ...base,
    at: "2026-11-25T10:45:00.000Z",
    bitgetOrder: { status: "filled", openOrderId: "1509314912147116033" },
  });
  assert.equal(filled.id, first.id);
  assert.equal(orderItemMeaningfullyChanged(first, again), false);
  assert.equal(orderItemMeaningfullyChanged(first, filled), true);

  const pending = mapRangePendingItem({
    key: "bitget:3141",
    exchange: "bitget",
    cardId: 3141,
    symbol: "MMT",
    direction: "long",
    status: "waiting",
    createdAt: "2026-11-25T02:40:00.000Z",
    range: { low: 0.22, high: 0.23 },
  });
  assert.equal(pending.id, "order:bitget:3141");
  const merged = mergePriorityItems([pending, first], [again, filled]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].card.status, "filled");
  assert.equal(merged[0].createdAt, "2026-11-25T10:45:00.000Z");

  const weex = mapTradeAuditRow({
    at: "2026-11-25T05:12:34.899Z",
    exchange: "weex",
    event: "order_persist",
    cardId: 3141,
    bitgetOrder: { status: "failed" },
  });
  assert.equal(weex.id, "order:weex:3141");
  assert.equal(mergePriorityItems([filled], [weex]).map((it) => it.id).sort().join(","), "order:bitget:3141,order:weex:3141");
});


test("CDP publish logs keep results and drop connect_ok noise", () => {
  assert.equal(mapPublishLogRow({ event: "cdp_connect_ok", message: "CDP 已连接", ts: "2026-11-24T23:04:16+08:00" }), null);
  assert.equal(mapPublishLogRow({ event: "platform_start", platform: "gate", ts: "2026-11-24T23:04:16+08:00" }), null);
  const fail = mapPublishLogRow({
    event: "platform_fail",
    platform: "x",
    platform_name: "X / Twitter",
    message: "chrome-error://chromewebdata/",
    job_id: "abc",
    ts: "2026-11-24T23:06:09+08:00",
    failure_category: "error",
  });
  assert.equal(fail.source, AUTOSCRIPT_CDP_SOURCE.id);
  assert.equal(fail.card.status, "fail");
  assert.equal(fail.card.platform, "X / Twitter");
  assert.equal(fail.id, "cdp:platform_fail:abc:x");
});

test("run_end maps flat signal meta and sanitizes colon in content_ref job id", () => {
  const withJob = mapPublishLogRow({
    event: "run_end",
    job_id: "791282228fe147959a99977a4d0f65bc",
    content_ref: "body:d696ec2d9de5",
    success_count: 2,
    total: 4,
    message: "发布结束 成功 2/4",
    ts: "2026-11-27T10:57:19+08:00",
    channel: "FX-黄金信号",
    symbol: "XAU",
    direction: "做空",
    cardOpenedAt: "2026-11-27T02:50:00+08:00",
    cardId: "3148",
  });
  assert.equal(withJob.id, "cdp:run_end:791282228fe147959a99977a4d0f65bc:all");
  assert.equal(withJob.source, AUTOSCRIPT_CDP_SOURCE.id);
  assert.equal(withJob.meta.event, "run_end");
  assert.equal(withJob.meta.channel, "FX-黄金信号");
  assert.equal(withJob.meta.symbol, "XAU");
  assert.equal(withJob.meta.direction, "做空");
  assert.equal(withJob.meta.cardOpenedAt, "2026-11-27T02:50:00+08:00");
  assert.equal(withJob.meta.cardId, "3148");
  assert.equal(withJob.meta.successCount, 2);
  assert.equal(withJob.meta.total, 4);
  assert.equal(withJob.card.channel, "FX-黄金信号");
  assert.equal(withJob.card.symbol, "XAU");
  assert.equal(withJob.card.direction, "做空");
  assert.equal(withJob.card.cardId, "3148");
  assert.equal(withJob.meta.jobId, "791282228fe147959a99977a4d0f65bc");

  const noJob = mapPublishLogRow({
    event: "run_end",
    content_ref: "body:3913295ed88c",
    success_count: 2,
    total: 4,
    message: "发布结束 成功 2/4",
    ts: "2026-11-27T11:50:52+08:00",
  });
  assert.equal(cdpQueueJobId({ content_ref: "body:3913295ed88c" }), "body-3913295ed88c");
  assert.equal(noJob.id, "cdp:run_end:body-3913295ed88c:all");
  assert.equal(noJob.meta.jobId, "body-3913295ed88c");
  assert.equal(noJob.meta.successCount, 2);
  assert.equal(noJob.meta.total, 4);
  assert.equal(noJob.meta.channel, undefined);
  assert.equal(noJob.meta.cardId, undefined);
});

test("collect UI card/message mapping stays on whitelist for channel rows", () => {
  const cards = mapCollectUiCard({
    id: 3134,
    channelId: "kolvip-scan-39",
    channelName: "华尔街女王",
    createdAt: "2026-11-24T18:42:52.271Z",
    parsedJson: { symbol: "XAUUSDT", direction: "SHORT", entry: "3568$ - 3590$" },
    body: "Coin: #XAUUSDT Direction: SHORT",
  });
  assert.equal(cards[0].source, AUTOSCRIPT_CARD_SOURCE.id);
  assert.equal(cards[1].source, "kolvip_huajie");
  assert.equal(cards[0].card.entry, "3568$ - 3590$");
  const other = mapCollectUiMessage({
    channelId: "kolvip-scan-44",
    content: "hello",
    messageId: "x",
  });
  assert.equal(other, null);
  const msg = mapCollectUiMessage({
    channelId: "kolvip-scan-33",
    content: "Gold buy now @3619-3615",
    messageId: "kolvip-33-1",
    createdAtMs: 1795005300000,
  });
  assert.equal(msg.source, "kolvip_kacang");
  assert.match(msg.card.text, /Gold buy now/);
});

test("file loader reads jsonl and pending, and hides secrets", () => {
  const pipelineDir = path.join(tmp, "pipe");
  const tradeDir = path.join(tmp, "trade");
  const publishDir = path.join(tmp, "pub");
  fs.mkdirSync(pipelineDir);
  fs.mkdirSync(tradeDir);
  fs.mkdirSync(publishDir);
  const day = "2026-11-25";
  fs.writeFileSync(path.join(pipelineDir, `${day}.jsonl`), `${JSON.stringify({
    at: "2026-11-25T01:00:00.000Z",
    event: "card_create",
    channelId: "kolvip-scan-31",
    cardId: 9,
    symbol: "XAUUSD",
    direction: "BUY",
    apiKey: "should-not-appear",
  })}\n`);
  fs.writeFileSync(path.join(tradeDir, `${day}.jsonl`), `${JSON.stringify({
    at: "2026-11-25T01:01:00.000Z",
    exchange: "bitget",
    event: "order_persist",
    cardId: 9,
    bitgetOrder: { status: "filled" },
  })}\n`);
  fs.writeFileSync(path.join(publishDir, `publish_${day}.log`), `${JSON.stringify({
    event: "run_end",
    success_count: 0,
    total: 4,
    message: "发布结束 成功 0/4",
    ts: "2026-11-25T08:00:00+08:00",
    job_id: "j1",
  })}\n`);
  const pendingPath = path.join(tmp, "range-entry-pending.json");
  fs.writeFileSync(pendingPath, JSON.stringify({
    items: { "weex:9": { key: "weex:9", exchange: "weex", cardId: 9, status: "waiting", createdAt: "2026-11-25T01:02:00.000Z", range: { low: 1, high: 2 } } },
  }));
  const items = loadFeedItemsFromFiles({
    pipelineDir,
    tradeDir,
    publishDir,
    pendingPath,
    now: new Date("2026-11-25T12:00:00+08:00"),
    days: 1,
  });
  const sources = new Set(items.map((i) => i.source));
  assert.equal(sources.has(AUTOSCRIPT_CARD_SOURCE.id), true);
  assert.equal(sources.has(AUTOSCRIPT_ORDER_SOURCE.id), true);
  assert.equal(sources.has(AUTOSCRIPT_CDP_SOURCE.id), true);
  assert.equal(sources.has("kolvip_fxgold"), true);
  assert.equal(JSON.stringify(items).includes("should-not-appear"), false);
  assert.equal(JSON.stringify(items).includes("apiKey"), false);
});

test("enrichCdpItemsFromRunStart copies signal meta from run_start", () => {
  const job = "j-test-abc";
  const start = mapPublishLogRow({
    event: "run_start",
    ts: "2026-11-29T13:55:09+08:00",
    job_id: job,
    channel: "熬鹰",
    symbol: "KAVAUSDT",
    direction: "做多",
    cardId: "3236",
    cardOpenedAt: "2026-11-28T06:40:31.000Z",
    platforms: ["gate", "okx"],
  });
  const end = mapPublishLogRow({
    event: "run_end",
    ts: "2026-11-29T13:57:36+08:00",
    job_id: job,
    success_count: 3,
    total: 4,
  });
  assert.ok(start && end);
  const [fixed] = enrichCdpItemsFromRunStart([start, end]);
  assert.equal(fixed.meta.symbol, "KAVAUSDT");
  assert.equal(fixed.meta.channel, "熬鹰");
  assert.equal(fixed.card.cardId, "3236");
});

test("HTTP and WS follow the pangmao priority protocol", async () => {
  const pipelineDir = path.join(tmp, "srv-pipe");
  fs.mkdirSync(pipelineDir, { recursive: true });
  const day = hongKongDay();
  fs.writeFileSync(path.join(pipelineDir, `${day}.jsonl`), `${JSON.stringify({
    at: `${day}T02:00:00.000+08:00`,
    event: "card_create",
    channelId: "kolvip-scan-37",
    cardId: 42,
    symbol: "ETHUSDT",
    direction: "做空",
  })}\n`);
  const svc = createTaskosLiveFeedServer({
    port: 0,
    host: "127.0.0.1",
    secret: "",
    disableCollectUi: true,
    mirrorRelay: false,
    paths: {
      pipelineDir,
      tradeDir: path.join(tmp, "missing-trade"),
      publishDir: path.join(tmp, "missing-pub"),
      pendingPath: path.join(tmp, "missing-pending.json"),
    },
    log: { info() {}, warn() {} },
  });
  await svc.start();
  const addr = svc.server.address();
  const port = addr.port;
  try {
    const sources = await (await fetch(`http://127.0.0.1:${port}/queue/priority/sources`)).json();
    assert.equal(sources.sources[0].id, AUTOSCRIPT_CARD_SOURCE.id);
    assert.equal(sources.sources.some((s) => s.id === "kolvip_binancekiller"), true);
    const queue = await (await fetch(`http://127.0.0.1:${port}/queue/priority?source=autoscript_cards&limit=50`)).json();
    assert.equal(queue.items.length, 1);
    assert.equal(queue.items[0].type, "priority_card");
    assert.equal(queue.items[0].card.symbol, "ETHUSDT");
    const ch = await (await fetch(`http://127.0.0.1:${port}/queue/priority?source=kolvip_binancekiller`)).json();
    assert.equal(ch.items.length, 1);

    const got = [];
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/priority`);
      const timer = setTimeout(() => reject(new Error("ws timeout")), 4000);
      ws.on("open", () => {
        svc.publishNew([{
          type: "priority_card",
          id: "cdp:test:1",
          source: AUTOSCRIPT_CDP_SOURCE.id,
          createdAt: "2026-11-25T03:00:00.000Z",
          card: { title: "OKX 失败", text: "未登录", status: "fail", platform: "OKX" },
          meta: { kind: "cdp", event: "platform_fail" },
        }]);
      });
      ws.on("message", (raw) => {
        got.push(JSON.parse(String(raw)));
        clearTimeout(timer);
        ws.close();
        resolve();
      });
      ws.on("error", reject);
    });
    assert.equal(got[0].source, AUTOSCRIPT_CDP_SOURCE.id);
    assert.equal(got[0].type, "priority_card");

    const pushRes = await fetch(`http://127.0.0.1:${port}/queue/priority/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cards: [
          mapOperateCopyTradeCard({
            source_mode: "binance_copy_trading",
            list_id: "binance:copy:123",
            author: "测试带单",
            tweet_id: "push_ws_test_id",
            created_at: "2026-11-30T08:00:00+08:00",
            signal: {
              coins: ["BTC"],
              direction: "long",
              raw_action: "开多",
              copy_settlement: { status: "open", role: "open", symbol: "BTCUSDT", side: "long" },
            },
            text: "开多 BTC",
          }),
        ],
      }),
    });
    assert.equal(pushRes.status, 200);
    const pushBody = await pushRes.json();
    assert.equal(pushBody.ok, true);
    assert.ok(pushBody.emitted >= 1);
  } finally {
    await svc.close();
  }
});

test("publishNew does not emit another card when the same order is re-persisted", async () => {
  const svc = createTaskosLiveFeedServer({
    port: 0,
    host: "127.0.0.1",
    secret: "",
    disableCollectUi: true,
    mirrorRelay: false,
    paths: {
      pipelineDir: path.join(tmp, "missing-pipe-2"),
      tradeDir: path.join(tmp, "missing-trade-2"),
      publishDir: path.join(tmp, "missing-pub-2"),
      pendingPath: path.join(tmp, "missing-pending-2.json"),
    },
    log: { info() {}, warn() {} },
  });
  await svc.start();
  try {
    const first = mapTradeAuditRow({
      at: "2026-11-25T05:12:34.899Z",
      exchange: "bitget",
      event: "order_persist",
      cardId: 3141,
      symbol: "MMT",
      direction: "long",
      bitgetOrder: { status: "tpsl_set" },
    });
    const repeat = mapTradeAuditRow({
      at: "2026-11-25T10:44:53.536Z",
      exchange: "bitget",
      event: "order_persist",
      cardId: 3141,
      symbol: "MMT",
      direction: "long",
      bitgetOrder: { status: "tpsl_set" },
    });
    const filled = mapTradeAuditRow({
      at: "2026-11-25T10:45:00.000Z",
      exchange: "bitget",
      event: "order_persist",
      cardId: 3141,
      symbol: "MMT",
      direction: "long",
      bitgetOrder: { status: "filled" },
    });
    assert.deepEqual(svc.publishNew([first], { mirror: false }).map((it) => it.id), ["order:bitget:3141"]);
    assert.deepEqual(svc.publishNew([repeat], { mirror: false }), []);
    const orders = svc.getItems().filter((it) => it.source === AUTOSCRIPT_ORDER_SOURCE.id);
    assert.equal(orders.length, 1);
    assert.equal(orders[0].card.status, "tpsl_set");
    assert.equal(orders[0].createdAt, "2026-11-25T05:12:34.899Z");
    const updated = svc.publishNew([filled], { mirror: false });
    assert.equal(updated.length, 1);
    assert.equal(updated[0].card.status, "filled");
    assert.equal(svc.getItems().filter((it) => it.source === AUTOSCRIPT_ORDER_SOURCE.id).length, 1);
  } finally {
    await svc.close();
  }
});

test("ingestCopyFeedSnapshot does not wipe existing copy rows on an empty fetch", () => {
  const svc = createTaskosLiveFeedServer({
    disableCollectUi: true,
    log: { info() {}, warn() {} },
  });
  const row = {
    id: "copy:keep-1",
    source: "copy_lead_demo",
    createdAt: "2026-12-02T02:00:00.000Z",
    card: { symbol: "BTCUSDT" },
    meta: { via: "copy_trading" },
  };
  svc.ingestCopyFeedSnapshot([row], { mirror: false });
  assert.ok(svc.getItems().some((it) => it.id === "copy:keep-1"));
  assert.deepEqual(svc.ingestCopyFeedSnapshot([], { mirror: false }), []);
  assert.ok(svc.getItems().some((it) => it.id === "copy:keep-1"));
});

test("dedupeTelegramPriorityItems collapses same signal body with different message ids", () => {
  const body = {
    source: "tg_1006046756625",
    createdAt: "2026-12-19T04:00:00.000Z",
    card: {
      symbol: "SNDK",
      direction: "long",
      text: "92.4-92轻仓市价多 止盈：94.7-97.5 止损：89.9",
      cardId: "1512201",
    },
    meta: {
      kind: "card",
      via: "card",
      messageId: "msg-a",
      status: "archived",
      internalCardId: "1512186",
    },
  };
  const active = {
    ...body,
    card: { ...body.card, cardId: "00001" },
    meta: { ...body.meta, messageId: "msg-b", status: "active", internalCardId: "1512201" },
  };
  const out = dedupeTelegramPriorityItems([body, active, { ...body, meta: { ...body.meta, messageId: "msg-c" } }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].meta.status, "active");
});
