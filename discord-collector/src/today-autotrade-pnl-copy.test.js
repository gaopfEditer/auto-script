import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { resolveTodayPnlSourceBucket } from "./today-autotrade-pnl-sources.js";
import {
  buildTodayPnlTradesFromCopyDayCards,
  filterCopyCardsByShanghaiDay,
  findTodayPnlCopyTradeByCardId,
  historyRowToTodayPnlCopyTrade,
  isCopySyntheticCardId,
  omitCopyTradesAlreadyInMysql,
  loadTodayPnlCopyTrades,
  parseTodayPnlMarkCardId,
  syntheticCopyCardId,
} from "./today-autotrade-pnl-copy.js";
import { MERGE_TAG_ADD } from "./kolvip-sig-blogger-display.js";

const DAY_START = Date.parse("2026-12-01T00:00:00+08:00");
const DAY_END = Date.parse("2026-12-01T23:59:59+08:00");

function makeCopyCard(id, leadId, symbol, createdAt, pnl, role = "close") {
  return {
    tweet_id: id,
    id,
    author: `Lead${leadId}`,
    list_id: `binance:copy:${leadId}`,
    user_handle: `copy-${leadId}`,
    created_at: createdAt,
    source_mode: "binance_copy_trading",
    source_modes: ["binance_copy_trading"],
    text: `${role} ${symbol}`,
    signal: {
      direction: "long",
      copy_settlement: {
        status: "settled",
        role,
        pnl_pct: pnl,
        side: "long",
        close_time: createdAt,
        open_time: createdAt,
      },
    },
  };
}

describe("today-pnl copy trading join", () => {
  it("copy_trading bucket non-empty when operate cards exist (no MySQL)", () => {
    const cards = [
      makeCopyCard("pepe-a", "507", "PEPEUSDT", "2026-12-01T10:00:00+08:00", 2.5),
      makeCopyCard("pepe-b", "507", "PEPEUSDT", "2026-12-01T10:20:00+08:00", -1.2),
    ];
    const day = filterCopyCardsByShanghaiDay(cards, DAY_START, DAY_END);
    assert.equal(day.length, 2);
    const trades = buildTodayPnlTradesFromCopyDayCards(day);
    assert.ok(trades.length > 0);
    assert.equal(trades[0].sourceBucket, "copy_trading");
    assert.equal(resolveTodayPnlSourceBucket({ channelId: trades[0].channelId, parsedJson: trades[0].parsedJson }), "copy_trading");
  });

  it("1h same-lead+symbol merge collapses legs", () => {
    const cards = [
      makeCopyCard("m1", "99", "ETHUSDT", "2026-12-01T12:00:00+08:00", 1),
      makeCopyCard("m2", "99", "ETHUSDT", "2026-12-01T12:30:00+08:00", 2),
    ];
    const trades = buildTodayPnlTradesFromCopyDayCards(cards);
    assert.equal(trades.length, 1);
    assert.equal(trades[0].merged_leg_count, 2);
    assert.equal(trades[0].merge_tag, MERGE_TAG_ADD);
    assert.deepEqual(trades[0].merge_ids, ["m1", "m2"]);
  });

  it("no double-count when MySQL already has copy row", () => {
    const copyTrades = [
      historyRowToTodayPnlCopyTrade(
        { id: "dup-1", symbol: "BTCUSDT", lead_id: "1", pnl_pct: 3, status: "done" },
        { author: "A", list_id: "binance:copy:1" },
      ),
      historyRowToTodayPnlCopyTrade(
        { id: "fresh-2", symbol: "SOLUSDT", lead_id: "1", pnl_pct: -1, status: "done" },
        { author: "A", list_id: "binance:copy:1" },
      ),
    ];
    const mysqlTrades = [
      {
        sourceBucket: "copy_trading",
        copyContentId: "dup-1",
        uid: "COPY-dup-1",
        cardId: 42,
      },
    ];
    const out = omitCopyTradesAlreadyInMysql(mysqlTrades, copyTrades);
    assert.equal(out.length, 1);
    assert.equal(out[0].copyContentId, "fresh-2");
  });

  it("binance plaza stays hidden from settlement chips", () => {
    assert.equal(
      resolveTodayPnlSourceBucket({ sourceType: "binance", sourceRef: "plaza-123" }),
      "binance_plaza",
    );
    const trade = historyRowToTodayPnlCopyTrade(
      { id: "x", symbol: "XRPUSDT", lead_id: "2", pnl_pct: 1, status: "done" },
      { list_id: "binance:copy:2" },
    );
    assert.notEqual(trade.sourceType, "binance");
    assert.equal(trade.sourceBucket, "copy_trading");
  });

  it("loadTodayPnlCopyTrades uses injectable loader", () => {
    const injected = loadTodayPnlCopyTrades({
      fromMs: DAY_START,
      toMs: DAY_END,
      loadCards: () => [makeCopyCard("inj-1", "55", "BNBUSDT", "2026-12-01T08:10:00+08:00", 0.8)],
    });
    assert.equal(injected.dayCount, 1);
    assert.equal(injected.trades.length, 1);
    assert.equal(injected.source, "operate_cards.db+binance-copy-sig-sync");
  });

  it("parseTodayPnlMarkCardId accepts negative and string copy ids", () => {
    assert.equal(parseTodayPnlMarkCardId(-90210), -90210);
    assert.equal(parseTodayPnlMarkCardId("-90210"), -90210);
    assert.equal(parseTodayPnlMarkCardId(42), 42);
    assert.equal(parseTodayPnlMarkCardId("42"), 42);
    assert.equal(parseTodayPnlMarkCardId(0), null);
    assert.equal(parseTodayPnlMarkCardId("nope"), null);
    assert.ok(isCopySyntheticCardId(-1));
    assert.ok(!isCopySyntheticCardId(99));
  });

  it("findTodayPnlCopyTradeByCardId resolves synthetic id in day range", () => {
    const openCard = {
      tweet_id: "open-eth-1",
      author: "Lead9",
      list_id: "binance:copy:9",
      created_at: "2026-12-01T14:00:00+08:00",
      source_mode: "binance_copy_trading",
      signal: {
        direction: "long",
        copy_settlement: {
          status: "open",
          side: "long",
          open_time: "2026-12-01T14:00:00+08:00",
          entry_px: 3200,
        },
      },
    };
    const sid = syntheticCopyCardId("open-eth-1");
    assert.ok(sid < 0);
    const found = findTodayPnlCopyTradeByCardId(sid, {
      fromMs: DAY_START,
      toMs: DAY_END,
      loadCards: () => [openCard],
    });
    assert.ok(found);
    assert.equal(found.cardId, sid);
    assert.equal(found.closed, false);
    assert.equal(found.entryPrice, "3200");
  });

});