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