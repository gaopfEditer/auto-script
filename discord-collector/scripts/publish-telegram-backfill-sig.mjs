#!/usr/bin/env node
/**
 * 将已 batch 回测的 Telegram 回溯 JSON 发布到 data/telegram-sig（/show/rank）。
 *
 *   node scripts/publish-telegram-backfill-sig.mjs --file ../telegram/.backfill_cache/month2.latest.json
 *   node scripts/publish-telegram-backfill-sig.mjs --period month2
 */
import "../src/load-env.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  publishTelegramBackfillSigFile,
  TELEGRAM_BACKFILL_CACHE_DIR,
} from "../src/telegram-backfill-sig-overlay.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TELEGRAM_CACHE = path.resolve(__dirname, "../../telegram/.backfill_cache");

function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const o = {};
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--file" && argv[i + 1]) {
      o.file = argv[++i];
    } else if (a === "--period" && argv[i + 1]) {
      o.period = argv[++i];
    } else if (a === "--chat-ids" && argv[i + 1]) {
      o.chatIds = argv[++i];
    } else if (a === "--all-channels") {
      o.favoriteOnly = "0";
    }
  }
  return o;
}

const args = parseArgs(process.argv);
let filePath = args.file ? path.resolve(args.file) : "";
const period = args.period || "month2";

if (!filePath) {
  const candidates = [
    path.join(TELEGRAM_CACHE, `${period}.latest.json`),
    path.join(TELEGRAM_CACHE, `seven-${period}.json`),
    path.join(TELEGRAM_BACKFILL_CACHE_DIR, `${period}.latest.json`),
  ];
  filePath = candidates.find((p) => fs.existsSync(p)) ?? "";
}
if (!filePath || !fs.existsSync(filePath)) {
  console.error("缺少回溯 JSON：请 --file <path> 或 --period month2（需 .backfill_cache 已有产物）");
  process.exit(1);
}

const chatIds = args.chatIds
  ? args.chatIds.split(",").map((s) => s.trim()).filter(Boolean)
  : undefined;

const result = await publishTelegramBackfillSigFile(filePath, {
  period,
  chatIds,
  favoriteOnly: args.favoriteOnly !== "0",
});

console.log(JSON.stringify({ ...result, file: filePath }, null, 2));