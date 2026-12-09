import assert from "node:assert/strict";
import test from "node:test";
import { archiveCardToClient } from "./card-archive-service.js";

test("active telegram card with entry plans becomes show/rank open row", async () => {
  const res = await fetch("http://127.0.0.1:3851/api/cards/3535");
  if (!res.ok) {
    test.skip("collect:ui or SC-3535 unavailable");
    return;
  }
  const { card } = await res.json();
  const client = archiveCardToClient(card);
  const mod = await import("./telegram-sig-sync.js");
  const row = mod.cardToShowRankOpenRow?.(client);
  assert.ok(row, "expected open row for SC-3535");
  assert.equal(row.id, "3535");
  assert.equal(row.coin, "TRUST");
  assert.equal(row.entry_px, 0.07255);
  assert.equal(row.status, "open");
  assert.ok(row.open_time);
});