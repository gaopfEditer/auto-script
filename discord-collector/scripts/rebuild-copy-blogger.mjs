#!/usr/bin/env node
/** 单博主 binance-copy-sig 镜像（倍数/MFE/MAE/捕获） */
import { loadOperateCopyCardsFromLocalDb } from "../src/binance-copy-operate-local.js";
import { filterCopyCardsBySigRange } from "../src/binance-copy-sig-range.js";
import { buildBloggerPayload } from "../src/binance-copy-sig-sync.js";
import { saveBinanceCopySigBlogger } from "../src/binance-copy-sig-store.js";

const name = process.argv[2];
const leadId = process.argv[3] || "";
const range = process.argv[4] || "30";
if (!name) {
  console.error("用法: rebuild-copy-blogger.mjs <博主名> [leadId] [range]");
  process.exit(1);
}

const pool = loadOperateCopyCardsFromLocalDb();
const cards = filterCopyCardsBySigRange(pool, range);
const blogger = buildBloggerPayload(name, cards, null, {}, {}, {
  sigRange: range,
  leadId,
});
await saveBinanceCopySigBlogger(name, range, blogger);
const hist = blogger.history || [];
const withEx = hist.filter((h) => h.mfe_pct != null).length;
const withMul = hist.filter((h) => h.open_notional_u != null).length;
console.log(
  JSON.stringify({
    name,
    range,
    history: hist.length,
    with_excursion: withEx,
    with_notional: withMul,
    stat: blogger.stat,
  }),
);