import test from "node:test";
import assert from "node:assert/strict";
import {
  applyCopyExcursionPricesToRow,
  copyExcursionPricesFromCard,
} from "./binance-copy-exit-resolve.js";

test("copyExcursionPricesFromCard uses path excursion entry/exit", () => {
  const px = copyExcursionPricesFromCard({
    signal: {
      copy_path: {
        excursion: { ok: true, entry_px: 0.9102, exit_px: 0.6002157 },
      },
      copy_settlement: { entry_px: 0.9102, exit_px: 0.6002157, pnl_pct: 34 },
    },
  });
  assert.deepEqual(px, { entry: 0.9102, exit: 0.6002157 });
});

test("applyCopyExcursionPricesToRow fixes stale fill equal exit", () => {
  const card = {
    signal: {
      copy_path: {
        excursion: { ok: true, entry_px: 0.9102, exit_px: 0.6002157 },
      },
    },
  };
  const row = applyCopyExcursionPricesToRow(
    {
      id: "x",
      coin: "EVAA",
      side: "short",
      status: "done",
      entry_px: 0.6002157,
      exit_px: 0.6002157,
      pnl_pct: 34.06,
      lead_id: "1",
    },
    card,
  );
  assert.equal(row.entry_px, 0.9102);
  assert.ok(Math.abs(Number(row.exit_px) - 0.6002157) < 0.00001);
  assert.ok(Math.abs(Number(row.entry_px) - Number(row.exit_px)) > 0.01);
  assert.equal(row.prices_from_path_excursion, true);
});