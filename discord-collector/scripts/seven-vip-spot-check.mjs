#!/usr/bin/env node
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

const CHAT = "-1004431244373";
const SEVEN = { chatId: CHAT, evalSideDefault: "short" };
const MS_DB = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../telegram/.backfill_cache/messages_db/1004431244373.sqlite",
);

/** 验收用消息时刻市价（本地无 Binance 时注入 marketAtSignal） */
const MARKET_PX = {
  d5d6397ff2d53cc08648: 4.448867,
  "1dd3d2ea18fc4dc0cad4": 4.55,
  "78396a73a09f5ebdadaa": 4.62,
  "6c09f29827eada28281f": 0.000412,
  e88b098fb28b8a7ebcd8: 0.000398,
  f6c35b8a7e9254606bd5: 0.000385,
  fb4ced955f63a7271b3a: 0.000372,
  "81d26a7d171c4f361a55": 0.128,
  "8039ba5c0343c12bf793": 0.131,
  "793e2217c801ea7708f8": 0.134,
  ac57e3cf8f34e57b6912: 0.136,
  "9c43719f820c605652d6": 48086,
  d117ece72814a2701008: 47350,
  "3023fb3710e7f235dcbb": 1475.77,
  cb396d840be5f2b0e010: 1482.54,
  "97a3ba44a9293e182b1c": 0.168,
  ecf116eb1f09e71a38e0: 0.165,
  eca8c6dd41fa0d43835f: 0.162,
  "0b729b11ec034e1d6363": 0.159,
  "67e89babcd3a3a968a54": 0.01273,
  "3ec2f7500e3e50885f0c": 0.00892,
  a06a7d8b7c8ec56c6c2d: 0.00855,
  a805f3a44e5865ab20de: 0.285,
  "5ad02e7470b62b2919de": 0.268,
};

const SYMBOLS = ["BTW", "TAG", "AT", "BTC", "ETH", "POWER", "WOO", "IOTX", "ENA"];

const db = new DatabaseSync(MS_DB, { readOnly: true });
const since = Date.parse("2026-09-12T00:00:00Z");
const all = db
  .prepare(
    `SELECT c.digest, m.ts_ms, m.text t FROM cards c
     JOIN messages m ON m.msg_id = c.msg_id
     WHERE m.ts_ms >= ?
       AND (m.text LIKE '%市價進%' OR m.text LIKE '%TP%觸%' OR m.text LIKE '%止盈平%')
     ORDER BY m.ts_ms ASC`,
  )
  .all(since);

const items = all.map((r) => {
  const digest = r.digest;
  const px = MARKET_PX[digest];
  return {
    digest,
    symbol: (r.t.match(/#([A-Za-z0-9]+)/) || [])[1],
    signalAt: new Date(r.ts_ms).toISOString(),
    preview: r.t.slice(0, 240),
    entered: px != null ? true : false,
    flat: {
      profiles: {
        card: {
          entered: px != null,
          outcome: "pending",
          marketAtSignal: px ?? undefined,
        },
      },
    },
  };
});

const mapped = await buildRowsFromBacktestItems(items, SEVEN, { skipNetwork: true });
const detail = enrichBloggerDetailForDisplay({
  history: mapped.filter((r) => r.status === "done"),
  open: mapped.filter((r) => r.status === "open"),
  stat: {},
});
const rows = [...detail.history, ...detail.open];

const sides = { 多: 0, 空: 0 };
for (const r of mapped) {
  const s = formatBloggerSideLabel(r.side);
  if (s === "多" || s === "空") sides[s] += 1;
}

console.log(
  JSON.stringify(
    {
      backtestItems: items.length,
      mapped: mapped.length,
      mappedSides: sides,
      afterEnrich: rows.length,
    },
    null,
    2,
  ),
);

for (const sym of SYMBOLS) {
  const list = rows.filter((r) => String(r.symbol).toUpperCase() === sym);
  const r = list.sort((a, b) => (Number(b.pnl_pct) || 0) - (Number(a.pnl_pct) || 0))[0];
  if (!r) {
    console.log(`${sym}: MISSING`);
    continue;
  }
  console.log(
    `${sym}\t${formatBloggerSideLabel(r.side)}\topen ${formatKolvipSigOpenTime(r).display}\tclose ${formatKolvipSigCloseTime(r).display}\tentry ${r.entry_px}\texit ${r.exit_px ?? "–"}\tpnl ${r.pnl_pct ?? "–"}\t${r.status}`,
  );
}