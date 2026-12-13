#!/usr/bin/env node
/**
 * 为 data/binance-copy-sig/rank-*.json 补 total_pnl_pct（与明细「累计收益」同口径）。
 * 用法：node scripts/patch-copy-rank-total-pnl-pct.mjs
 */
import { BINANCE_COPY_SIG_RANGES, loadBinanceCopySigBlogger, loadBinanceCopySigRank, saveBinanceCopySigRank } from "../src/binance-copy-sig-store.js";
import { enrichBloggerDetailForDisplay } from "../src/kolvip-sig-blogger-display.js";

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
    const name = String(row.name ?? "").trim();
    const rowR = Number(row.r);
    let cum = Number.isFinite(rowR) ? Math.round(rowR * 100) / 100 : null;
    if (cum == null && name) {
      const blogger = await loadBinanceCopySigBlogger(name, range);
      const st = enrichBloggerDetailForDisplay(blogger)?.stat;
      const r = Number(st?.r);
      if (Number.isFinite(r)) cum = Math.round(r * 100) / 100;
    }
    const prev = row.total_pnl_pct;
    if (cum != null && prev !== cum) {
      list.push({ ...row, total_pnl_pct: cum });
      n += 1;
      console.log(`${range}\t${name}\t${cum}% (was total_pnl_pct=${prev}, r=${row.r})`);
    } else {
      list.push(row);
    }
  }
  await saveBinanceCopySigRank(range, { ...raw, list });
  console.log(`saved rank-${range}.json · patched ${n}/${raw.list.length}`);
}