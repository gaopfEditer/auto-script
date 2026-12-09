import test from "node:test";
import assert from "node:assert/strict";

import {
  appendMultipleLine,
  computeCopyOpenNotionalMeansByLead,
  copyOpenNotionalMultipleForCard,
} from "./taskos-copy-open-notional-multiple.js";
import { buildBloggerPayload } from "./binance-copy-sig-sync.js";
import { formatOpenNotionalMultiple } from "./binance-copy-open-notional.js";

function shanghaiIso(y, m, d, hh = 12) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${y}-${pad(m)}-${pad(d)}T${pad(hh)}:00:00+08:00`;
}

function priorMonth() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit" }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === "year").value);
  const m = Number(parts.find((p) => p.type === "month").value);
  return m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 };
}

function card(id, lead, name, at, notional) {
  return {
    tweet_id: id,
    id,
    author: name,
    user_handle: `copy-${lead}`,
    list_id: `binance:copy:${lead}`,
    created_at: at,
    source_mode: "binance_copy_trading",
    source_modes: ["binance_copy_trading"],
    text: `📈 BTCUSDT 做多\n入场：50000 USDT\n开单价值：${notional} USDT`,
    signal: {
      coins: ["BTC"],
      direction: "long",
      entry: "50000",
      notional_usdt: String(notional),
      symbol_pair: "BTCUSDT",
      raw_action: "开多",
      summary: `📈 BTCUSDT 做多\n入场：50000 USDT\n开单价值：${notional} USDT`,
    },
  };
}

test("means by lead follow auto-script blogger default (prior calendar month)", () => {
  const pm = priorMonth();
  const cards = [
    card("a1", "111", "甲", shanghaiIso(pm.y, pm.m, 3), 100),
    card("a2", "111", "甲", shanghaiIso(pm.y, pm.m, 9), 300),
    card("b1", "222", "乙", shanghaiIso(pm.y, pm.m, 5), 50),
  ];
  const means = computeCopyOpenNotionalMeansByLead(cards);
  const expectedA = buildBloggerPayload("甲", cards, null, {}, {}, { sigRange: "all", leadId: "111" })
    .open_notional_meta.default_open_notional_u;
  assert.equal(means.get("111").mean, expectedA);
  assert.equal(means.get("111").mean, 200);
  assert.equal(means.get("222").mean, 50);
});

test("multiple line = card open notional / lead mean, same rounding as auto-script", () => {
  const means = new Map([["111", { mean: 2860, sample: 10, name: "甲" }]]);
  const c = card("x", "111", "甲", "2026-12-09T11:00:00+08:00", 2635.6);
  const r = copyOpenNotionalMultipleForCard(c, "111", { means });
  assert.equal(r.multiple, formatOpenNotionalMultiple({ open_notional_u: 2635.6 }, 2860));
  assert.equal(r.multiple, "0.92");
  assert.ok(r.line.startsWith("倍数：0.92"));
});

test("no mean or no notional → no line", () => {
  const means = new Map([["111", { mean: null, sample: 0, name: "甲" }]]);
  const c = card("x", "111", "甲", "2026-12-09T11:00:00+08:00", 100);
  assert.equal(copyOpenNotionalMultipleForCard(c, "111", { means }), null);
  const noNu = { ...c, text: "📈 BTCUSDT 做多", signal: { coins: ["BTC"] } };
  assert.equal(copyOpenNotionalMultipleForCard(noNu, "111", { means: new Map([["111", { mean: 10 }]]) }), null);
});

test("appendMultipleLine does not duplicate", () => {
  const t = appendMultipleLine("a\nb", "倍数：1.2（x）");
  assert.equal(t, "a\nb\n倍数：1.2（x）");
  assert.equal(appendMultipleLine(t, "倍数：1.3（y）"), t);
});
