import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildSignalCardArchiveRangeSql,
  isoToMysqlDatetimeShanghai,
  msToMysqlDatetimeShanghai,
  mysqlDatetimeToArchiveIso,
  shanghaiCalendarDayStartIso,
  shanghaiCalendarDayStartMs,
} from "./card-archive-mysql-time.js";

test("shanghaiCalendarDayStartMs aligns to +08:00 midnight", () => {
  const anchor = Date.parse("2026-11-23T10:30:00+08:00");
  const fromMs = shanghaiCalendarDayStartMs(anchor);
  assert.equal(fromMs, Date.parse("2026-11-23T00:00:00+08:00"));
  assert.equal(shanghaiCalendarDayStartIso(anchor), "2026-11-22T16:00:00.000Z");
});

test("msToMysqlDatetimeShanghai uses wall clock not UTC", () => {
  const ms = Date.parse("2026-11-23T03:54:00+08:00");
  assert.equal(msToMysqlDatetimeShanghai(ms), "2026-11-23 03:54:00.000");
  const fromMs = Date.parse("2026-11-23T00:00:00+08:00");
  assert.equal(msToMysqlDatetimeShanghai(fromMs), "2026-11-23 00:00:00.000");
});

test("isoToMysqlDatetimeShanghai keeps absolute instant as Shanghai wall clock", () => {
  // UTC 15:52 = 上海 23:52，禁止再写成 15:52 后被读成 +08
  assert.equal(
    isoToMysqlDatetimeShanghai("2026-11-27T15:52:05.000Z"),
    "2026-11-27 23:52:05.000"
  );
  assert.equal(
    isoToMysqlDatetimeShanghai("2026-11-27T15:52:05+00:00"),
    "2026-11-27 23:52:05.000"
  );
  assert.equal(
    isoToMysqlDatetimeShanghai("2026-11-27T23:52:05+08:00"),
    "2026-11-27 23:52:05.000"
  );
  assert.equal(
    mysqlDatetimeToArchiveIso(isoToMysqlDatetimeShanghai("2026-11-27T15:52:05.000Z")),
    "2026-11-27T23:52:05.000+08:00"
  );
});

test("buildSignalCardArchiveRangeSql does not reference discord_messages", () => {
  const fromMs = Date.parse("2026-11-23T00:00:00+08:00");
  const toMs = Date.parse("2026-11-23T12:00:00+08:00");
  const { sql, params } = buildSignalCardArchiveRangeSql(fromMs, toMs);
  assert.doesNotMatch(sql, /dm\./);
  assert.match(sql, /COALESCE\(sc\.signal_at, sc\.created_at\)/);
  assert.doesNotMatch(sql, /OR \(sc\.created_at/);
  assert.equal(params.length, 2);
  assert.equal(params[0], "2026-11-23 00:00:00.000");
  assert.equal(params[1], "2026-11-23 12:00:00.000");
});

test("mysqlDatetimeToArchiveIso tags naive CST with +08:00", () => {
  assert.equal(
    mysqlDatetimeToArchiveIso("2026-11-23 03:54:00"),
    "2026-11-23T03:54:00.000+08:00"
  );
  // Date 对象：按本机 offset 取「墙钟数字」再标 +08（与 MySQL DATETIME 无时区约定一致）
  const d = new Date(2026, 10, 23, 3, 59, 42, 765);
  assert.equal(mysqlDatetimeToArchiveIso(d), "2026-11-23T03:59:42.765+08:00");
});