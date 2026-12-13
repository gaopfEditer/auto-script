import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  backfillItemInEvalWindow,
  backfillItemPriceMovePct,
  isDecidedBackfillBacktestItem,
  loadBackfillBacktestItemsForChat,
  buildTelegramSigOverlayForChat,
  dedupeBackfillBacktestItems,
} from "./telegram-backfill-sig-overlay.js";
import { rowDisplayYieldPct } from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";

describe("telegram-backfill-sig-overlay", () => {
  it("loads Seven backtest items from cache", () => {
    const items = loadBackfillBacktestItemsForChat("-1001503727738");
    assert.ok(items.length >= 300, `expected many items, got ${items.length}`);
  });

  it("rank win_rate matches detail rows (1x yield, not leveraged pnl)", () => {
    const overlay = buildTelegramSigOverlayForChat("-1001720924085", "30");
  assert.ok(overlay?.history?.length);
    let wins = 0;
    let n = 0;
    for (const row of overlay.history) {
      const y = rowDisplayYieldPct(row);
      if (y == null || !Number.isFinite(y)) continue;
      n += 1;
      if (y > 0.01) wins += 1;
    }
    const wr = n ? Math.round((wins / n) * 1000) / 10 : 0;
    assert.equal(overlay.stat.win_rate, wr);
    assert.equal(overlay.stat.count, n);
  });

  it("builds 30d overlay with history", () => {
    const overlay = buildTelegramSigOverlayForChat("-1001503727738", "30");
    assert.ok(overlay);
    assert.ok(overlay.stat.count >= 5);
    assert.equal(overlay.history.length, overlay.stat.count);
    assert.ok(overlay.history.every((h) => h.status === "done"));
    const cum = Number(overlay.stat.r);
    assert.ok(Number.isFinite(cum));
    assert.ok(cum > -500 && cum < 500, `30d cumulative should be 1x price-move sum, got ${cum}`);
    assert.ok(
      overlay.history.every((h) => h.yield_basis === "price_move_1x" || h.pnl_pct_leveraged == null),
    );
  });

  it("dedupes same settlement and uses price move not 500% leverage", () => {
    const items = loadBackfillBacktestItemsForChat("-1001503727738");
    const in30 = items.filter((it) => {
      const ms = Date.parse(String(it.signalAt ?? ""));
      return Number.isFinite(ms) && ms >= Date.now() - 30 * 86400000;
    });
    const deduped = dedupeBackfillBacktestItems(in30);
    assert.ok(deduped.length < in30.length || in30.length < 20);
    const overlay = buildTelegramSigOverlayForChat("-1001503727738", "30");
    const sample = overlay?.history?.find((h) => h.coin === "ETH" && Math.abs(Number(h.pnl_pct)) < 50);
    if (sample) {
      assert.ok(Math.abs(Number(sample.pnl_pct)) <= 50);
      assert.notEqual(Number(sample.pnl_pct), 500);
    }
    const ethLever = items.find((it) => it.symbol === "ETH" && Number(it.pnlPct) === -500);
    if (ethLever) {
      const pm = backfillItemPriceMovePct(ethLever);
      assert.ok(pm != null && Math.abs(pm) < 20);
    }
  });

  it("filters by eval window", () => {
    const item = {
      signalAt: "2026-12-10T00:00:00.000Z",
      entered: true,
      outcome: "take_profit",
      pnlPct: 10,
    };
    const now = Date.now();
    assert.ok(backfillItemInEvalWindow(item, now - 7 * 86400000, now));
    const old = {
      signalAt: "2020-01-01T00:00:00.000Z",
      entered: true,
      outcome: "take_profit",
      pnlPct: 10,
    };
    assert.ok(!backfillItemInEvalWindow(old, now - 7 * 86400000, now));
  });

  it("classifies decided backfill rows", () => {
    assert.ok(
      isDecidedBackfillBacktestItem({
        entered: true,
        outcome: "stop_loss",
        pnlPct: -80,
      }),
    );
    assert.ok(
      !isDecidedBackfillBacktestItem({
        entered: true,
        backtestInvalid: true,
        pnlPct: 50,
      }),
    );
  });
});