#!/usr/bin/env node
/**
 * 扫描币安带单榜单：enrich 后累计收益>阈值、微笔(|ROE|≤5%)数量、合并前后行数。
 * 用法：node scripts/audit-copy-high-cumulative.mjs [range=30] [cumThreshold=100]
 */
import { loadBinanceCopySigBlogger, loadBinanceCopySigRank } from "../src/binance-copy-sig-store.js";
import { enrichBloggerDetailForDisplay } from "../src/kolvip-sig-blogger-display.js";

const range = String(process.argv[2] || "30").trim();
const cumThreshold = Number(process.argv[3]) > 0 ? Number(process.argv[3]) : 100;
const MICRO = 5;

const rank = await loadBinanceCopySigRank(range);
const list = rank?.list || [];
/** @type {Array<Record<string, unknown>>} */
const rows = [];

for (const row of list) {
  const name = String(row?.name ?? "").trim();
  if (!name) continue;
  const raw = await loadBinanceCopySigBlogger(name, range);
  if (!raw) continue;
  const hist = Array.isArray(raw.history) ? raw.history : [];
  let micro = 0;
  for (const r of hist) {
    if (String(r.status) !== "done") continue;
    const p = Math.abs(Number(r.pnl_pct));
    if (Number.isFinite(p) && p <= MICRO) micro += 1;
  }
  const en = enrichBloggerDetailForDisplay({ ...raw, sig_source: "binance_copy" });
  const cum = Number(en.stat?.total_pnl_pct);
  if (!Number.isFinite(cum) || cum <= cumThreshold) continue;
  rows.push({
    name,
    cum,
    wr: en.stat?.win_rate,
    n: en.stat?.count,
    rawRows: hist.length,
    enRows: (en.history || []).length,
    micro,
  });
}

rows.sort((a, b) => Number(b.cum) - Number(a.cum));
console.log(`range=${range} · enrich 后累计>${cumThreshold}% · ${rows.length} 人\n`);
for (const r of rows) {
  console.log(
    `${r.name}\t${r.cum}%\twr${r.wr}\tn${r.n}\thist ${r.rawRows}→${r.enRows}\tmicro≤${MICRO}%:${r.micro}`,
  );
}