#!/usr/bin/env node
/**
 * 扫描博主明细行：拆股后入场价与现价量级不符的未平仓/已平仓记录。
 * 用法：node scripts/audit-stock-split-rows.mjs [--json path]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  STOCK_SPLIT_EVENTS,
  adjustHistoricalStockPrice,
  bareEquitySymbol,
  entryNeedsSplitAdjust,
} from "../src/stock-split-adjust.js";
import {
  priceMovePnlPct,
  rowOpenTimeMs,
  rowSymbolKey,
} from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import { isPlausibleMarkPriceForEntry } from "../src/today-pnl-price-sanity.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function collectRows(node) {
  const out = [];
  const walk = (v) => {
    if (Array.isArray(v)) {
      for (const x of v) walk(x);
      return;
    }
    if (v && typeof v === "object") {
      if (v.entry_px != null || v.entry_price != null) {
        if (v.symbol || v.coin) out.push(v);
      }
      for (const k of Object.keys(v)) walk(v[k]);
    }
  };
  walk(node);
  return out;
}

function auditRow(row) {
  const sym = bareEquitySymbol(rowSymbolKey(row));
  if (!STOCK_SPLIT_EVENTS[sym]) return null;
  const entry = Number(row.entry_px ?? row.entry_price);
  const mark = Number(row.exit_px ?? row.mark_price ?? row.exit_price);
  if (!Number.isFinite(entry) || !Number.isFinite(mark)) return null;
  const entryMs = rowOpenTimeMs(row);
  if (!entryNeedsSplitAdjust(sym, entry, mark, entryMs)) return null;
  const adj = adjustHistoricalStockPrice(sym, entry, entryMs);
  const rawPnl = priceMovePnlPct({ ...row, entry_px: entry, exit_px: mark });
  const fixed = priceMovePnlPct({
    ...row,
    entry_px: adj,
    mark_price: mark,
    exit_px: null,
  });
  return {
    sym,
    side: row.side,
    open_time: row.open_time ?? row.entry_time,
    entry_raw: entry,
    entry_adj: adj,
    mark,
    pnl_raw_wrong: isPlausibleMarkPriceForEntry(`${sym}USDT`, entry, mark)
      ? null
      : Math.round(((mark - entry) / entry) * 10000) / 100,
    pnl_after_split: fixed ?? rawPnl,
    lead: row.lead_id ?? row.lead_name ?? row.source,
  };
}

const jsonPath = process.argv.includes("--json")
  ? process.argv[process.argv.indexOf("--json") + 1]
  : null;

const roots = [];
if (jsonPath && fs.existsSync(jsonPath)) {
  roots.push(JSON.parse(fs.readFileSync(jsonPath, "utf8")));
} else {
  const cacheDir = path.join(__dirname, "..", "data", "kolvip-blogger-display");
  if (fs.existsSync(cacheDir)) {
    for (const name of fs.readdirSync(cacheDir)) {
      if (!name.endsWith(".json")) continue;
      try {
        roots.push(JSON.parse(fs.readFileSync(path.join(cacheDir, name), "utf8")));
      } catch {
        /* skip */
      }
    }
  }
}

const rows = roots.flatMap(collectRows);
const hits = rows.map(auditRow).filter(Boolean);

console.log(
  JSON.stringify(
    {
      symbols: Object.keys(STOCK_SPLIT_EVENTS),
      rowsScanned: rows.length,
      needsAdjust: hits.length,
      samples: hits.slice(0, 40),
    },
    null,
    2,
  ),
);