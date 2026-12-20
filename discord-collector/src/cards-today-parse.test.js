import { test } from "node:test";
import assert from "node:assert/strict";
import {
  formatCardFallback,
  parseBiquanSuozhang,
  parseBuyingSetupSignal,
  parseSignalText,
} from "./discord-signal-parsers.js";

test("币圈所长反弹单按正文品种和跌破价解析", () => {
  const btc = parseBiquanSuozhang(
    "比特币 45650 附近 做个小反弹 止损：15分钟有效跌破45100 以收盘价为准 止盈：46000-46350-46950",
  );
  assert.equal(btc?.symbol, "BTC");
  assert.equal(btc?.direction, "做多");
  assert.equal(btc?.entry, "45650");
  assert.equal(btc?.stopLoss, "45100");
  assert.deepEqual(btc?.takeProfits, ["46000", "46350", "46950"]);

  const eth = parseSignalText(
    "以太币 1450 多单反弹 止损：小时级别 有效跌破1420 止盈：1475-1495-1525",
    "biquan_suozhang",
  );
  assert.equal(eth?.symbol, "ETH");
  assert.equal(eth?.direction, "做多");
  assert.equal(eth?.entry, "1450");
  assert.equal(eth?.stopLoss, "1420");
});

test("Buying Setup 用 $ 代码而不是作者标签", () => {
  const fet = parseBuyingSetupSignal(
    "$FET Buying Setup:\nEntry: CMP till 878\nTP: 0.1128\nSL: 854 daily closure below\n#TraderGauls",
  );
  assert.equal(fet?.symbol, "FET");
  assert.equal(fet?.direction, "做多");
  assert.equal(fet?.stopLoss, "854");
  assert.equal(fet?.entry, "CMP till 878");
  assert.deepEqual(fet?.takeProfits, ["0.1128"]);

  const via = parseSignalText(
    "$AR Buying Setup: Entry: CMP till 1.951 TP: 2.805 SL: 1.858 #TraderGauls",
    "generic",
  );
  assert.equal(via?.symbol, "AR");
  assert.notEqual(via?.symbol, "TRADERGAULS");

  const short = parseSignalText(
    "🚨 $BTC Short Setup 📍 Entry: CMP to 44,700 🎯 Target: 37,600 🛡️ Stop Loss: H1 candle close above 45,500 #TraderGauls",
    "generic",
  );
  assert.equal(short?.symbol, "BTC");
  assert.equal(short?.direction, "做空");
  assert.equal(short?.stopLoss, "45500");
  assert.equal(short?.parser, "buying_setup");
  assert.deepEqual(short?.takeProfits, ["37600"]);
  const brief = formatCardFallback(via, "cn_brief");
  assert.match(brief, /AR/);
  assert.doesNotMatch(brief, /"parser"/);
});
