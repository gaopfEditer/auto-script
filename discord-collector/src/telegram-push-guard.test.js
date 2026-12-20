import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  evaluateTelegramPushBlock,
  isBatchBacktestSignalCard,
  isNonLiveTelegramPushSource,
  isPushSignalTooOld,
  resolvePushSignalTimeMs,
} from "./telegram-push-guard.js";

describe("telegram-push-guard", () => {
  it("blocks historical and backfill ingest sources", () => {
    assert.equal(isNonLiveTelegramPushSource("telegram_backfill"), true);
    assert.equal(isNonLiveTelegramPushSource("kolvip_api_backfill"), true);
    assert.equal(isNonLiveTelegramPushSource("gateway_ws"), false);
    assert.equal(isNonLiveTelegramPushSource("gateway_ws", { debugSimulate: true }), true);
  });

  it("detects batch backtest cards", () => {
    assert.equal(isBatchBacktestSignalCard({ backtestJson: { mode: "batch_backtest" } }), true);
    assert.equal(isBatchBacktestSignalCard({ progress: { mode: "batch_backtest" } }), true);
    assert.equal(isBatchBacktestSignalCard({ backtestJson: { mode: "live" } }), false);
  });

  it("rejects signals older than 15 minutes", () => {
    const now = Date.now();
    const old = now - 20 * 60_000;
    assert.equal(isPushSignalTooOld(old, now, 15 * 60_000), true);
    assert.equal(isPushSignalTooOld(now - 5 * 60_000, now, 15 * 60_000), false);
  });

  it("resolvePushSignalTimeMs prefers message_created_at_ms", () => {
    const ms = 1_700_000_000_000;
    assert.equal(
      resolvePushSignalTimeMs({ row: { message_created_at_ms: ms } }),
      ms,
    );
  });

  it("evaluateTelegramPushBlock combines rules", () => {
    const now = Date.now();
    const fresh = evaluateTelegramPushBlock({
      source: "gateway_ws",
      messageCreatedAtMs: now - 60_000,
      nowMs: now,
      maxAgeMs: 15 * 60_000,
    });
    assert.equal(fresh.blocked, false);

    const stale = evaluateTelegramPushBlock({
      source: "gateway_ws",
      messageCreatedAtMs: now - 30 * 60_000,
      nowMs: now,
      maxAgeMs: 15 * 60_000,
    });
    assert.equal(stale.blocked, true);
    assert.equal(stale.reason, "signal_too_old");

    const backfill = evaluateTelegramPushBlock({
      source: "telegram_backfill",
      messageCreatedAtMs: now,
      nowMs: now,
    });
    assert.equal(backfill.reason, "non_live_ingest");
  });
});