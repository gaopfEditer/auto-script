import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAutoscriptFeedBaseCandidates,
  displayFeedItems,
  isTelegramFeedNoiseItem,
  PUBLIC_AUTOSCRIPT_FEED_BASE_URL,
} from "../telegram-priority-miniapp/vendor/priority-footer.js";
import {
  loadTelegramFeedChannelSources,
  mapCollectUiCard,
  telegramChatIdFromFeedSourceId,
} from "./taskos-live-feed.js";

test("public miniapp feed candidates include HTTPS op.c.ezcoin.ink when preferRemote", () => {
  const list = buildAutoscriptFeedBaseCandidates("", { preferRemote: true });
  assert.ok(list.includes(PUBLIC_AUTOSCRIPT_FEED_BASE_URL));
  assert.equal(list[0], PUBLIC_AUTOSCRIPT_FEED_BASE_URL);
});

test("telegram feed noise patterns drop chatter but keep signal-shaped rows", () => {
  const promoEmoji = {
    source: "tg_1002666021235",
    card: { title: "卡片 #932340 🏆勝率1️⃣0️⃣0️⃣哈哈沒有一單止損!!", text: "待补充" },
    meta: { kind: "card", via: "card" },
  };
  assert.equal(isTelegramFeedNoiseItem(promoEmoji), true);

  const junkSamples = [
    { source: "tg_1002666021235", card: { text: "待補充" }, meta: { kind: "message", via: "message" } },
    { source: "tg_1002666021235", card: { text: "active 932340" }, meta: { kind: "message", via: "message" } },
    {
      source: "tg_1002666021235",
      card: { title: "卡片 #932340 🏆 勝率 100 哈哈沒有一單止損!!" },
      meta: { kind: "message", via: "message" },
    },
    {
      source: "tg_1002666021235",
      card: {
        text: "Ashley帶你賺U（@Ashley_uula）頻道戰績重磅公布！數據真實可查!!",
      },
      meta: { kind: "message", via: "message" },
    },
  ];
  for (const row of junkSamples) {
    assert.equal(isTelegramFeedNoiseItem(row), true, row.card.text || row.card.title);
  }
  const signal = {
    source: "tg_1006046756625",
    card: { symbol: "BTC", direction: "多", text: "#BTC 市價多 進場：91000" },
    meta: { kind: "card", via: "card" },
  };
  assert.equal(isTelegramFeedNoiseItem(signal), false);
  const packed = displayFeedItems(
  [
    ...junkSamples,
    signal,
    {
      source: "tg_1006046756625",
      card: { text: "随便聊聊" },
      meta: { kind: "message", via: "message" },
    },
  ],
  "tg_1006046756625",
  );
  assert.equal(packed.items.length, 1);
  assert.equal(packed.items[0].card.symbol, "BTC");
});

test("核动力频道在未写入 channel_profiles 时仍可映射 Telegram 卡片行", () => {
  assert.equal(telegramChatIdFromFeedSourceId("tg_1006046756625"), "-1006046756625");
  const sources = loadTelegramFeedChannelSources();
  assert.ok(sources.some((s) => s.chatId === "-1006046756625"));
  const rows = mapCollectUiCard({
    id: 92001,
    channelId: "-1006046756625",
    channelName: "核動力鈔級玩家",
    createdAt: "2026-12-01T08:00:00.000Z",
    parsedJson: { symbol: "ETH", direction: "多", entry: "市价" },
    body: "#ETH 市價多",
  });
  assert.equal(rows.length, 2);
  assert.ok(rows.some((r) => r.source === "tg_1006046756625"));
});

test("Telegram 气泡时间优先用频道 signalAt 而非入库 createdAt", () => {
  const rows = mapCollectUiCard({
    id: 1397196,
    channelId: "-1001908181865",
    channelName: "Aura_幣圈策略",
    signalAt: "2026-12-14T11:16:27.000Z",
    createdAt: "2026-12-19T02:58:47.589Z",
    parsedJson: { symbol: "BTC", direction: "long", entry: "44580-43910" },
    body: "BTC 限价多",
  });
  const tgRow = rows.find((r) => r.source === "tg_1001908181865");
  assert.ok(tgRow);
  assert.equal(tgRow.createdAt, "2026-12-14T11:16:27.000Z");
});