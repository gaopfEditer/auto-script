import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { normalizeExecution } from "./discord-signal-execution.js";
import {
  extractTelegramTradeFields,
  extractTelegramTradeFieldsLatest,
  prepareAutoTradeForOrder,
  telegramTradeRequiresStopLoss,
} from "./telegram-auto-trade.js";

describe("prepareAutoTradeForOrder", () => {
  it("有数字入场且信号带止损时保留信号止损和止盈", async () => {
    const parsed = {
      parser: "telegram",
      symbol: "RUNE",
      direction: "long",
      entry: "0.041",
      stopLoss: "0.0394",
      takeProfits: ["0.04258", "0.0451"],
    };
    const execution = normalizeExecution(
      { entryPrice: "", stopLossPrice: "", takeProfitPrices: [] },
      parsed
    );
    const out = await prepareAutoTradeForOrder(parsed, execution, "RUNE", {
      fetchPrice: async () => {
        throw new Error("proxy down");
      },
    });
    assert.equal(telegramTradeRequiresStopLoss(out.execution), true);
    assert.notEqual(out.parsed.tradeTpslFromMark, true);
    assert.equal(String(out.parsed.stopLoss), "0.0394");
    assert.deepEqual(out.parsed.takeProfits, ["0.04258", "0.0451"]);
  });

  it("市价且没有止损时用注入价格补 5% 止损，不发明止盈", async () => {
    const parsed = { parser: "telegram", symbol: "WLD", direction: "long", entry: "市价" };
    const execution = normalizeExecution(null, parsed);
    const out = await prepareAutoTradeForOrder(parsed, execution, "WLD", {
      fetchPrice: async () => ({ price: 2.5 }),
    });
    assert.equal(telegramTradeRequiresStopLoss(out.execution), true);
    const sl = Number(out.parsed.stopLoss);
    assert.ok(Math.abs(sl - 2.5 * 0.95) < 1e-8);
    assert.equal((out.parsed.takeProfits ?? []).length, 0);
  });

  it("正文里的止损优先于默认 5%", async () => {
    const parsed = {
      parser: "telegram",
      symbol: "RUNE",
      direction: "long",
      entry: "0.041",
      rawContent: "止盈：0.04258—0.0451 / 止损：0.0394",
    };
    const execution = normalizeExecution(
      { entryPrice: "", stopLossPrice: "", takeProfitPrices: [] },
      parsed
    );
    const out = await prepareAutoTradeForOrder(parsed, execution, "RUNE", {
      fetchPrice: async () => {
        throw new Error("no network");
      },
    });
    assert.notEqual(out.parsed.tradeTpslFromMark, true);
    assert.equal(String(out.parsed.stopLoss), "0.0394");
    assert.equal(telegramTradeRequiresStopLoss(out.execution), true);
  });
});

describe("extractTelegramTradeFields 币种", () => {
  it("单字母 #O 与進場价", () => {
    const f = extractTelegramTradeFields("#O 市價空 進場：0.2169");
    assert.equal(f.symbol, "O");
    assert.equal(f.direction, "short");
    assert.match(f.entry, /0\.2169/);
  });
  it("中文 #龍蝦 市价空", () => {
    const f = extractTelegramTradeFields("#龍蝦 市價空 0.015073");
    assert.equal(f.symbol, "龍蝦");
    assert.equal(f.direction, "short");
    assert.equal(f.entry, "0.015073");
  });
});

describe("extractTelegramTradeFieldsLatest", () => {
  it("多段正文取最后一组止盈止损", () => {
    const body =
      "止盈：0.02774—0.02867—0.03043\n止損：0.02589\n#SAPIEN 輕倉市價多 0.04126\n補倉：0.0396\n止盈：0.0431-0.0449-0.0479\n止損：0.03794\n接近TP1 手動止盈";
    const f = extractTelegramTradeFieldsLatest(body);
    assert.deepEqual(f.takeProfits, ["0.0431", "0.0449", "0.0479"]);
    assert.equal(f.stopLoss, "0.03794");
    assert.equal(f.addEntry, "0.0396");
  });
});

describe("normalizeExecution flat aliases", () => {
  it("扁平 entry/stopLoss/targets 写入 planned", () => {
    const ex = normalizeExecution({
      entry: "0.041",
      stopLoss: "0.0394",
      targets: ["0.04258", "0.0451"],
    });
    assert.equal(ex.planned.entryPrice, "0.041");
    assert.equal(ex.planned.stopLossPrice, "0.0394");
    assert.deepEqual(ex.planned.takeProfitPrices, ["0.04258", "0.0451"]);
  });
});
