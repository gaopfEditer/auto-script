#!/usr/bin/env node
/**
 * 为 data/binance-copy-sig/rank-*.json 补 total_pnl_pct（与明细「累计收益」同口径）。
 * 用法：node scripts/patch-copy-rank-total-pnl-pct.mjs
 */
import { BINANCE_COPY_SIG_RANGES, loadBinanceCopySigBlogger, loadBinanceCopySigRank, saveBinanceCopySigRank } from "../src/binance-copy-sig-store.js";
import { bloggerCumulativeReturnPct } from "../src/kolvip-sig-blogger-display.js";

for (const range of BINANCE_COPY_SIG_RANGES) {
  const raw = await loadBinanceCopySigRank(range);
  if (!raw || !Array.isArray(raw.list)) {
    console.log(`skip ${range}: no list`);
    continue;
  }
  let n = 0;
  const list = [];
  for (const row of raw.list) {
    if (!row || typeof row !== "object") {
      list.push(row);
      continue;
    }
    if (row.total_pnl_pct != null && Number.isFinite(Number(row.total_pnl_pct))) {
      list.push(row);
      continue;
    }
    const name = String(row.name ?? "").trim();
    if (!name) {
      list.push(row);
      continue;
    }
    const blogger = await loadBinanceCopySigBlogger(name, range);
    const cum = bloggerCumulativeReturnPct(blogger);
    if (cum != null) {
      list.push({ ...row, total_pnl_pct: cum });
      n += 1;
      console.log(`${range}\t${name}\t${cum}% (was r=${row.r})`);
    } else {
      list.push(row);
    }
  }
  await saveBinanceCopySigRank(range, { ...raw, list });
  console.log(`saved rank-${range}.json · patched ${n}/${raw.list.length}`);
}