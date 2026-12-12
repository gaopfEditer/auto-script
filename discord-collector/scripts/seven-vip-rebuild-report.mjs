#!/usr/bin/env node
/**
 * Seven-VIP 回溯行重建报告（buildRowsFromBacktestItems + enrichBloggerDetailForDisplay）
 * 用法: node scripts/seven-vip-rebuild-report.mjs [backfill.json] [--skip-network]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { buildRowsFromBacktestItems } from "../src/telegram-backfill-sig-overlay.js";
import { enrichBloggerDetailForDisplay } from "../src/kolvip-sig-blogger-display.js";
import {
  formatKolvipSigCloseTime,
  formatKolvipSigOpenTime,
} from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";
import { formatBloggerSideLabel } from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";

const CHAT_ID = "-1004431244373";
const SEVEN = { chatId: CHAT_ID, evalSideDefault: "short", name: "Seven-VIP" };
const SYMBOLS = ["BTW", "TAG", "AT", "BTC", "ETH", "POWER", "WOO", "IOTX", "ENA"];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const TELEGRAM = path.join(ROOT, "telegram");
const BACKTEST_DIR = path.join(TELEGRAM, ".backfill_cache", "backtest", CHAT_ID);
const MS_DB = path.join(TELEGRAM, ".backfill_cache", "messages_db", "1004431244373.sqlite");

const skipNetwork = process.argv.includes("--skip-network");
const jsonPath = process.argv.find((a) => a.endsWith(".json") && !a.includes("node_modules"));

function loadItemsFromBackfillJson(p) {
  const payload = JSON.parse(fs.readFileSync(p, "utf8"));
  const g = (payload.groups || []).find((x) => String(x.chatId) === CHAT_ID);
  if (!g?.backtestItems?.length) {
    throw new Error(`未在 ${p} 找到 chatId=${CHAT_ID} 的 backtestItems`);
  }
  return g.backtestItems;
}

function loadItemsFromSqliteAndBacktestCache() {
  if (!fs.existsSync(MS_DB)) throw new Error(`缺少 messages_db: ${MS_DB}`);
  const db = new DatabaseSync(MS_DB, { readOnly: true });
  const since = Date.parse("2026-09-12T00:00:00Z");
  const rows = db
    .prepare(
      `SELECT c.digest AS digest, m.ts_ms AS ts_ms, m.text AS text
       FROM cards c
       INNER JOIN messages m ON m.msg_id = c.msg_id
       WHERE m.ts_ms >= ?
         AND (
           m.text LIKE '%市價進%' OR m.text LIKE '%市价进%'
           OR m.text LIKE '%TP%觸%' OR m.text LIKE '%TP%触%'
           OR m.text LIKE '%止盈平%'
         )
       ORDER BY m.ts_ms ASC`,
    )
    .all(since);
  /** @type {Array<Record<string, unknown>>} */
  const items = [];
  for (const row of rows) {
    const digest = String(row.digest ?? "").trim();
    if (!digest) continue;
    const text = String(row.text ?? "").trim();
    const sym = text.match(/#([A-Za-z0-9]+)/)?.[1]?.toUpperCase() ?? "";
    const cacheFile = path.join(BACKTEST_DIR, `${digest}.json`);
    if (fs.existsSync(cacheFile)) {
      const doc = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
      const it = doc.item ?? doc;
      if (it && typeof it === "object") {
        items.push(it);
        continue;
      }
    }
    if (!sym) continue;
    items.push({
      digest,
      symbol: sym,
      signalAt: new Date(Number(row.ts_ms)).toISOString(),
      preview: text,
      entered: false,
      outcome: "pending",
      flat: { profiles: { card: { entered: false, outcome: "pending" } } },
    });
  }
  return items;
}

function pickBestRow(allRows, sym) {
  const upper = sym.toUpperCase();
  const list = allRows.filter((r) => String(r.symbol ?? r.coin ?? "").toUpperCase() === upper);
  if (!list.length) return null;
  list.sort((a, b) => (Number(b.pnl_pct) || 0) - (Number(a.pnl_pct) || 0));
  const done = list.filter((r) => r.status === "done");
  if (done.length) return done[0];
  return list[0];
}

function fmtRow(r) {
  if (!r) return { missing: true };
  return {
    side: formatBloggerSideLabel(r.side),
    open: formatKolvipSigOpenTime(r).display,
    close: formatKolvipSigCloseTime(r).display,
    entry: r.entry_px,
    exit: r.exit_px,
    pnl: r.pnl_pct,
    status: r.status,
  };
}

async function main() {
  let items;
  if (jsonPath) {
    items = loadItemsFromBackfillJson(path.resolve(jsonPath));
  } else {
    items = loadItemsFromSqliteAndBacktestCache();
  }
  console.log(
    JSON.stringify(
      { source: jsonPath || "sqlite+cache", backtestItems: items.length, skipNetwork },
      null,
      2,
    ),
  );

  const mapped = await buildRowsFromBacktestItems(items, SEVEN, {
    cacheLabel: "month3",
    skipNetwork,
  });
  const detail = enrichBloggerDetailForDisplay({
    stat: { count: 0 },
    history: mapped.filter((r) => r.status === "done"),
    open: mapped.filter((r) => r.status === "open"),
  });
  const displayRows = [...detail.history, ...detail.open];

  const sides = { 多: 0, 空: 0 };
  for (const r of mapped) {
    const s = formatBloggerSideLabel(r.side);
    if (s === "多" || s === "空") sides[s] += 1;
  }

  console.log(
    JSON.stringify(
      {
        mapped: mapped.length,
        mappedSides: sides,
        afterEnrich: displayRows.length,
        checks: Object.fromEntries(SYMBOLS.map((s) => [s, fmtRow(pickBestRow(displayRows, s))])),
      },
      null,
      2,
    ),
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});