#!/usr/bin/env node
/**
 * Seven-VIP 验收：messages_db 149 条 + 注入 message-minute 价（skipNetwork）
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { buildRowsFromBacktestItems } from "../src/telegram-backfill-sig-overlay.js";
import { enrichBloggerDetailForDisplay } from "../src/kolvip-sig-blogger-display.js";
import {
  formatKolvipSigCloseTime,
  formatKolvipSigOpenTime,
  parseKolvipSigTimeMs,
} from "../collector-ui-vue/src/lib/kolvipSigTimeFmt.js";
import { formatBloggerSideLabel } from "../collector-ui-vue/src/lib/kolvipSigBloggerRows.js";
import {
  messagePriceCacheKey,
} from "../src/telegram-sig-message-price.js";
import { parseSymbolFromTelegramMessage } from "../src/telegram-sig-message-classify.js";

const CHAT = "-1004431244373";
const SEVEN = { chatId: CHAT, evalSideDefault: "short" };
const MS_DB = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../telegram/.backfill_cache/messages_db/1004431244373.sqlite",
);

/** digest → 消息分钟 open 价（与用户注入 cache 一致） */
const DIGEST_PX = {
  d5d6397ff2d53cc08648: 3.4177,
  "1dd3d2ea18fc4dc0cad4": 3.48,
  "78396a73a09f5ebdadaa": 3.52,
  "6c09f29827eada28281f": 0.000844,
  e88b098fb28b8a7ebcd8: 0.00082,
  f6c35b8a7e9254606bd5: 0.00079,
  fb4ced955f63a7271b3a: 0.00077,
  "81d26a7d171c4f361a55": 0.10938,
  "8039ba5c0343c12bf793": 0.112,
  "793e2217c801ea7708f8": 0.114,
  ac57e3cf8f34e57b6912: 0.116,
  "9c43719f820c605652d6": 48086.2,
  "3023fb3710e7f235dcbb": 1475.77,
  cb396d840be5f2b0e010: 1482.54,
  "97a3ba44a9293e182b1c": 0.09246,
  ecf116eb1f09e71a38e0: 0.091,
  eca8c6dd41fa0d43835f: 0.089,
  "0b729b11ec034e1d6363": 0.087,
  "67e89babcd3a3a968a54": 0.01273,
  "3ec2f7500e3e50885f0c": 0.004272,
  a06a7d8b7c8ec56c6c2d: 0.00415,
  "590bae0c37f3fc273b2d": 0.0042,
  "8b9a2683a39298bcd2df": 0.00418,
  a805f3a44e5865ab20de: 0.1083,
  "5ad02e7470b62b2919de": 0.09961,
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
  /** @type {Record<string, unknown>} */
  const item = {
    digest: r.digest,
    symbol: (r.t.match(/#([A-Za-z0-9]+)/) || [])[1],
    signalAt: new Date(r.ts_ms).toISOString(),
    preview: r.t.slice(0, 240),
    entered: false,
    backtestInvalid: true,
    outcome: "pending",
    flat: { profiles: { card: { entered: false, outcome: "pending" } } },
  };
  if (r.digest === "9c43719f820c605652d6") {
    item.outcome = "stop_loss";
    item.flat = {
      profiles: {
        card: {
          entered: false,
          outcome: "stop_loss",
          settlementAt: "2026-12-09T14:35:00.000Z",
          slHitAt: "2026-12-09T14:35:00.000Z",
        },
      },
    };
  }
  return item;
});

/** @type {Map<string, number>} */
const priceCache = new Map();
for (const it of items) {
  const px = DIGEST_PX[it.digest];
  if (px == null) continue;
  const sym = parseSymbolFromTelegramMessage(it.preview) || String(it.symbol ?? "");
  const key = messagePriceCacheKey(sym, parseKolvipSigTimeMs(it.signalAt));
  if (key) priceCache.set(key, px);
}
priceCache.set(messagePriceCacheKey("BTC", Date.parse("2026-12-09T14:35:00.000Z")), 50000);

const mapped = await buildRowsFromBacktestItems(items, SEVEN, {
  skipNetwork: true,
  priceCache,
});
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
      priceKeys: priceCache.size,
      mapped: mapped.length,
      mappedSides: sides,
      afterEnrich: rows.length,
    },
    null,
    2,
  ),
);

function pickRow(sym) {
  const u = sym.toUpperCase();
  const list = rows.filter((r) => String(r.symbol).toUpperCase() === u);
  const dec = new Date("2026-12-01T00:00:00Z").getTime();
  const inDec = list.filter((r) => (parseKolvipSigTimeMs(r.open_time) || 0) >= dec);
  const pool = inDec.length ? inDec : list;
  pool.sort((a, b) => (parseKolvipSigTimeMs(b.open_time) || 0) - (parseKolvipSigTimeMs(a.open_time) || 0));
  return pool[0] || null;
}

for (const sym of SYMBOLS) {
  const r = pickRow(sym);
  if (!r) {
    console.log(`\n## ${sym}\nMISSING`);
    continue;
  }
  console.log(`\n## ${sym}`);
  console.log(
    `side=${formatBloggerSideLabel(r.side)} open=${formatKolvipSigOpenTime(r).display} close=${formatKolvipSigCloseTime(r).display} entry=${r.entry_px} exit=${r.exit_px ?? "–"} pnl=${r.pnl_pct ?? "–"} status=${r.status}`,
  );
  console.log(`text=${String(r.text ?? "").replace(/\s+/g, " ").slice(0, 120)}`);
}