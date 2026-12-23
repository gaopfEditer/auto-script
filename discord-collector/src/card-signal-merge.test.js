import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeSymbol } from "./card-fields.js";
import {
  findMergeTargetCard,
  buildSignalCardMergePatch,
  symbolsAllowMerge,
  resolveCardRowSymbol,
} from "./card-signal-merge.js";

describe("findMergeTargetCard placeholder", () => {
  it("补全币种后合并到待补充卡并保留止损", async () => {
    const now = Date.now();
    const placeholder = {
      id: 9,
      symbol: "",
      author_key: "alice",
      signal_at: new Date(now).toISOString(),
      status: "active",
      outcome: "pending",
      parsed_json: JSON.stringify({
        symbol: "待补充",
        direction: "long",
        stopLoss: "0.0394",
        takeProfits: ["0.04258"],
        authorKey: "alice",
      }),
    };
    const store = {
      listRecentSignalCardsBySymbolChannel: async () => [],
      listRecentSignalCardsByChannel: async () => [placeholder],
    };
    const hit = await findMergeTargetCard(store, {
      channelId: "ch",
      symbol: "RUNE",
      authorKey: "alice",
      direction: "long",
      signalAtMs: now,
    });
    assert.equal(hit?.id, 9);
    const patch = buildSignalCardMergePatch({
      prevRow: hit,
      authorKey: "alice",
      parsedJson: { symbol: "RUNE", direction: "long", entry: "0.041" },
    });
    assert.match(String(patch.symbol), /RUNE/);
    assert.equal(patch.parsedJson.stopLoss, "0.0394");
  });

  it("不同币种不合并（含中文币名）", () => {
    const algo = {
      id: 1,
      symbol: "ALGOUSDT",
      parsed_json: JSON.stringify({ symbol: "ALGO", direction: "short", authorKey: "bob" }),
    };
    assert.equal(normalizeSymbol("龍蝦"), "龍蝦");
    assert.equal(symbolsAllowMerge(algo, "龍蝦"), false);
    assert.equal(symbolsAllowMerge(algo, "ALGO"), true);
    const lobsterRow = {
      symbol: "",
      parsed_json: JSON.stringify({ symbol: "龍蝦", direction: "short", authorKey: "bob" }),
    };
    assert.equal(resolveCardRowSymbol(lobsterRow), "龍蝦");
  });

  it("findMergeTargetCard：龍蝦止盈止损不并进 ALGO", async () => {
    const now = Date.now();
    const algo = {
      id: 2645931,
      symbol: "ALGOUSDT",
      author_key: "hexin",
      signal_at: new Date(now - 7 * 60 * 1000).toISOString(),
      status: "active",
      parsed_json: JSON.stringify({
        symbol: "ALGO",
        direction: "short",
        authorKey: "hexin",
        entry: "0.10937",
      }),
    };
    const store = {
      listRecentSignalCardsBySymbolChannel: async ({ symbol }) => (symbol === "龍蝦" ? [] : [algo]),
      listRecentSignalCardsByChannel: async () => [algo],
    };
    const hit = await findMergeTargetCard(store, {
      channelId: "-1006046756625",
      symbol: "龍蝦",
      authorKey: "hexin",
      direction: "short",
      signalAtMs: now,
    });
    assert.equal(hit, null);
  });

  it("合并时 signalAt 保留较早的频道信号时间", () => {
    const earlier = "2025-12-19T03:03:00.000Z";
    const later = "2025-12-19T03:15:00.000Z";
    const patch = buildSignalCardMergePatch({
      prevRow: { signal_at: earlier, parsed_json: "{}" },
      parsedJson: { symbol: "ARK" },
      signalAt: later,
    });
    assert.equal(patch.signalAt, earlier);
  });
});
