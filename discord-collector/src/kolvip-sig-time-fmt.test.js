import assert from "node:assert/strict";
import { test } from "node:test";
import {
  filterCopyCardsBySigRange,
} from "./binance-copy-sig-range.js";
import {
  formatKolvipSigOpenTime,
  formatKolvipSigCloseTime,
  formatKolvipSigTimeMs,
  parseKolvipSigTimeMs,
} from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";

test("parseKolvipSigTimeMs accepts ISO with offset", () => {
  const ms = parseKolvipSigTimeMs("2026-11-30T20:37:24+08:00");
  assert.ok(Number.isFinite(ms));
  assert.equal(formatKolvipSigTimeMs(ms), "2026-11-30 20:37");
});

test("formatKolvipSigOpenTime formats ISO open_time (not raw echo)", () => {
  const { display, title } = formatKolvipSigOpenTime({
    open_time: "2026-11-30T20:37:24+08:00",
  });
  assert.equal(display, "2026-11-30 20:37");
  assert.match(title, /2026-11-30T20:37:24\+08:00/);
  assert.doesNotMatch(display, /T/);
});

test("formatKolvipSigOpenTime unix seconds", () => {
  const sec = Math.floor(Date.parse("2026-06-01T12:00:00+08:00") / 1000);
  const { display } = formatKolvipSigOpenTime({ open_time: String(sec) });
  assert.equal(display, "2026-06-01 12:00");
});

test("formatKolvipSigCloseTime ISO", () => {
  const { display } = formatKolvipSigCloseTime({
    close_time: "2026-11-28T09:15:00+08:00",
  });
  assert.equal(display, "2026-11-28 09:15");
});

test("formatKolvipSigCloseTime mm-dd label uses open year not 2001", () => {
  const { display } = formatKolvipSigCloseTime({
    open_time: "2026-11-30T20:10:00+08:00",
    close_time: "11-30, 20:10:00",
  });
  assert.equal(display, "2026-11-30 20:10:00");
  assert.doesNotMatch(display, /^2001-/);
});

test("formatKolvipSig history times show seconds when same minute", () => {
  const row = {
    open_time: "2026-11-28T15:02:03+08:00",
    close_time: "2026-11-28T15:02:47+08:00",
  };
  assert.equal(formatKolvipSigOpenTime(row).display, "2026-11-28 15:02:03");
  assert.equal(formatKolvipSigCloseTime(row).display, "2026-11-28 15:02:47");
});

test("formatKolvipSigCloseTime missing close stays dash not open echo", () => {
  const { display } = formatKolvipSigCloseTime({
    open_time: "2026-11-30T09:33:00+08:00",
    close_time: "",
  });
  assert.equal(display, "–");
});

test("filterCopyCardsBySigRange 7/30/all differ for old cards", () => {
  const NOW = Date.parse("2026-11-30T12:00:00+08:00");
  const old = {
    tweet_id: "old",
    signal: { copy_settlement: { open_time: "2026-10-01T08:00:00+08:00" } },
  };
  const mid = {
    tweet_id: "mid",
    signal: { copy_settlement: { open_time: "2026-11-20T08:00:00+08:00" } },
  };
  const recent = {
    tweet_id: "new",
    signal: { copy_settlement: { open_time: "2026-11-28T08:00:00+08:00" } },
  };
  const pool = [old, mid, recent];
  const r7 = filterCopyCardsBySigRange(pool, "7", NOW);
  const r30 = filterCopyCardsBySigRange(pool, "30", NOW);
  const rall = filterCopyCardsBySigRange(pool, "all", NOW);
  assert.equal(r7.length, 1);
  assert.equal(r7[0].tweet_id, "new");
  assert.equal(r30.length, 2);
  assert.equal(r30.map((c) => c.tweet_id).sort().join(","), "mid,new");
  assert.equal(rall.length, 3);
});