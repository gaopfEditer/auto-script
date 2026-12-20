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
    let next = { ...row };
    if (name) {
      const blogger = await loadBinanceCopySigBlogger(name, range);
      const st = enrichBloggerDetailForDisplay(blogger)?.stat;
      const cum = Number(st?.total_pnl_pct ?? st?.r);
      if (Number.isFinite(cum)) {
        const rounded = Math.round(cum * 100) / 100;
        next.total_pnl_pct = rounded;
        next.r = rounded;
        if (st?.win_rate != null && Number.isFinite(Number(st.win_rate))) {
          next.win_rate = Number(st.win_rate);
        }
        if (st?.count != null && Number.isFinite(Number(st.count))) {
          next.count = Number(st.count);
        }
      }
    }
    const prev = row.total_pnl_pct;
    if (
      next.total_pnl_pct !== prev ||
      next.r !== row.r ||
      next.win_rate !== row.win_rate ||
      next.count !== row.count
    ) {
      n += 1;
      console.log(
        `${range}\t${name}\t${next.total_pnl_pct}% wr=${next.win_rate}% n=${next.count} (was ${prev}% r=${row.r} wr=${row.win_rate})`,
      );
    }
    list.push(next);
  }
  await saveBinanceCopySigRank(range, { ...raw, list });
  console.log(`saved rank-${range}.json · patched ${n}/${raw.list.length}`);
}