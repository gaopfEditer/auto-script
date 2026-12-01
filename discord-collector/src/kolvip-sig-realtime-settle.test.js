import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  applyRealtimeSettlementToOpenRows,
  buildRealtimeSettlementState,
  computeOpenFloatingSummary,
  formatRealtimeSettledAtDisplay,
  isRealtimeLockedRow,
  openTableExitColumnLabel,
} from "../collector-ui-vue/src/lib/kolvipSigRealtimeSettle.js";

describe("kolvip sig realtime settle", () => {
  test("openTableExitColumnLabel switches 平仓价 → 结算价 when locked", () => {
    assert.equal(openTableExitColumnLabel([]), "平仓价");
    assert.equal(
      openTableExitColumnLabel([
        { settlement_state: "unsettled", pnl_kind: "snapshot" },
      ]),
      "平仓价",
    );
    assert.equal(
      openTableExitColumnLabel([{ settlement_state: "realtime_locked", pnl_kind: "realtime_settle" }]),
      "结算价",
    );
  });

  test("buildRealtimeSettlementState locks short yield at mark", () => {
    const at = "2026-12-01T12:00:00.000Z";
    const { open, rows, settledAt } = buildRealtimeSettlementState(
      [
        {
          id: "leg-1",
          coin: "SOXL",
          side: "short",
          status: "open",
          entry_px: 100,
          pnl_kind: "snapshot",
          settlement_state: "unsettled",
        },
      ],
      { SOXL: 95 },
      at,
    );
    assert.equal(settledAt, at);
    assert.ok(rows["leg-1"]);
    assert.equal(rows["leg-1"].settlement_px, 95);
    assert.equal(open.length, 1);
    assert.equal(open[0].pnl_pct, 5);
    assert.ok(isRealtimeLockedRow(open[0]));
  });

  test("applyRealtimeSettlementToOpenRows keeps locked yield after snapshot refresh", () => {
    const state = {
      settledAt: "2026-12-01T12:00:00.000Z",
      rows: {
        "leg-1": { settlement_px: 95, pnl_pct: 5, rowKey: "leg-1" },
      },
    };
    const open = applyRealtimeSettlementToOpenRows(
      [
        {
          id: "leg-1",
          coin: "SOXL",
          side: "short",
          status: "open",
          entry_px: 100,
          mark_price: 99,
          pnl_pct: 1,
          pnl_kind: "snapshot",
        },
      ],
      state,
    );
    assert.equal(open[0].pnl_pct, 5);
    assert.equal(open[0].realtime_settlement_px, 95);
    assert.ok(isRealtimeLockedRow(open[0]));
  });

  test("computeOpenFloatingSummary prefers row sum when realtime locked", () => {
    const snap = computeOpenFloatingSummary(
      [
        { pnl_pct: 2, settlement_state: "realtime_locked", pnl_kind: "realtime_settle" },
        { pnl_pct: -1, settlement_state: "realtime_locked", pnl_kind: "realtime_settle" },
      ],
      { snapshotTotal: 99, snapshotAt: "2026-12-01T08:00:00Z" },
    );
    assert.equal(snap.total, 1);
    assert.equal(snap.snapshotAt, null);
    assert.equal(snap.useRealtimeLock, true);

    const live = computeOpenFloatingSummary(
      [{ pnl_pct: 2, pnl_kind: "snapshot", settlement_state: "unsettled" }],
      { snapshotTotal: 5, snapshotAt: "2026-12-01T08:00:00Z" },
    );
    assert.equal(live.total, 5);
    assert.ok(live.snapshotAt);
  });

  test("formatRealtimeSettledAtDisplay 尚未结算 vs Shanghai clock", () => {
    assert.equal(formatRealtimeSettledAtDisplay(null), "尚未结算");
    assert.equal(formatRealtimeSettledAtDisplay(""), "尚未结算");
    const label = formatRealtimeSettledAtDisplay("2026-12-01T04:00:00.000Z");
    assert.match(label, /^2026-12-01 12:00:00$/);
  });
});