import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  buildOperateCopyCardsSelectSql,
  listSignalCardsTableColumns,
  loadOperateCopyCardsFromLocalDb,
  resolveSqliteExecMaxBuffer,
} from "./binance-copy-operate-local.js";

/**
 * @param {string} sql
 */
function sqliteExec(dbPath, sql) {
  execFileSync("sqlite3", [dbPath], { input: sql, encoding: "utf8" });
}

test("buildOperateCopyCardsSelectSql omits raw_text and display_blurb when absent", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copy-cards-db-"));
  const db = path.join(dir, "cards.db");
  sqliteExec(
    db,
    [
      "CREATE TABLE signal_cards (",
      "tweet_id TEXT, id TEXT, author TEXT, user_handle TEXT, list_id TEXT,",
      "created_at TEXT, display_time TEXT, text TEXT, signal_json TEXT",
      ");",
      "INSERT INTO signal_cards VALUES (",
      "'tid1','tid1','','copy-5221328836951983617',",
      "'binance:copy:5221328836951983617','2026-11-24T13:23:19+08:00',NULL,",
      "'close eth','{\"copy_settlement\":{\"status\":\"settled\",\"role\":\"close\"}}'",
      ");",
    ].join("\n"),
  );
  const cols = listSignalCardsTableColumns(db);
  assert.ok(!cols.includes("raw_text"));
  assert.ok(!cols.includes("display_blurb"));
  const sql = buildOperateCopyCardsSelectSql(db);
  assert.ok(sql);
  assert.match(sql, /^SELECT tweet_id, id, author/);
  assert.doesNotMatch(sql, /raw_text|display_blurb/);
  const rows = loadOperateCopyCardsFromLocalDb({ dbPath: db });
  assert.equal(rows.length, 1);
  const card = /** @type {Record<string, unknown>} */ (rows[0]);
  assert.equal(card.list_id, "binance:copy:5221328836951983617");
  assert.equal(card.user_handle, "copy-5221328836951983617");
  const sig = /** @type {Record<string, unknown>} */ (card.signal);
  const st = /** @type {Record<string, unknown>} */ (sig.copy_settlement);
  assert.equal(st.status, "settled");
  assert.equal(st.role, "close");
});

test("resolveSqliteExecMaxBuffer exceeds Node 1 MB default for real cards.db scale", () => {
  assert.ok(resolveSqliteExecMaxBuffer() > 1024 * 1024);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copy-cards-db-"));
  const db = path.join(dir, "cards.db");
  sqliteExec(db, "CREATE TABLE signal_cards (tweet_id TEXT, list_id TEXT, signal_json TEXT);");
  assert.ok(resolveSqliteExecMaxBuffer(db) >= 16 * 1024 * 1024);
});

test("loadOperateCopyCardsFromLocalDb parses sqlite JSON output larger than 1 MB", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copy-cards-db-"));
  const db = path.join(dir, "cards.db");
  const pad = "x".repeat(7000);
  sqliteExec(
    db,
    [
      "CREATE TABLE signal_cards (",
      "tweet_id TEXT, id TEXT, author TEXT, user_handle TEXT, list_id TEXT,",
      "created_at TEXT, text TEXT, signal_json TEXT",
      ");",
    ].join("\n"),
  );
  const insert = ["BEGIN;"];
  for (let i = 0; i < 200; i++) {
    const tid = `large-${i}`;
    const sig = JSON.stringify({
      copy_settlement: { status: "settled", role: "close", pad },
      list_id: "binance:copy:99",
    }).replace(/'/g, "''");
    insert.push(
      `INSERT INTO signal_cards VALUES ('${tid}','${tid}','','copy-99',`,
      `'binance:copy:99','2026-11-24T12:00:00+08:00','t','${sig}');`,
    );
  }
  insert.push("COMMIT;");
  sqliteExec(db, insert.join("\n"));
  const rawJson = execFileSync(
    "sqlite3",
    ["-json", db, "SELECT tweet_id, signal_json FROM signal_cards LIMIT 200"],
    { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
  );
  assert.ok(Buffer.byteLength(rawJson, "utf8") > 1024 * 1024, "fixture should exceed 1MB json");
  const rows = loadOperateCopyCardsFromLocalDb({ dbPath: db });
  assert.equal(rows.length, 200);
});