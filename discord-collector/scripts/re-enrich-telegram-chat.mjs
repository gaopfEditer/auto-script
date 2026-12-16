#!/usr/bin/env node
/**
 * 单频道重跑 telegram 回填 batch 回测并写回 month*.latest.json 中对应 group。
 * 用法: node scripts/re-enrich-telegram-chat.mjs --chat -1006046756625 [--file ../telegram/.backfill_cache/month6.latest.json]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { backtestBackfillGroupUnified } from "../src/backfill-batch-eval.js";
import { normalizeTelegramChatIdKey } from "../src/telegram-channel-profiles.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultFile = path.join(__dirname, "..", "..", "telegram", ".backfill_cache", "month6.latest.json");

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}

const chatId = normalizeTelegramChatIdKey(arg("--chat"));
const file = path.resolve(arg("--file") || defaultFile);
if (!chatId) {
  console.error("需要 --chat");
  process.exit(1);
}
if (!fs.existsSync(file)) {
  console.error("文件不存在:", file);
  process.exit(1);
}

const raw = JSON.parse(fs.readFileSync(file, "utf8"));
const groups = Array.isArray(raw.groups) ? raw.groups : [];
const idx = groups.findIndex((g) => normalizeTelegramChatIdKey(g?.chatId) === chatId);
if (idx < 0) {
  console.error("未找到 group", chatId);
  process.exit(1);
}

const enriched = await backtestBackfillGroupUnified(groups[idx], {
  maxBacktests: 500,
  skipBacktestCache: true,
  cardTimeoutMs: Number(process.env.BACKFILL_CARD_TIMEOUT_MS) || 45_000,
});

groups[idx] = enriched;
const out = {
  ...raw,
  groups,
  backtestEnrichedAt: new Date().toISOString(),
  backtestPartial: false,
};
fs.writeFileSync(file, JSON.stringify(out), "utf8");
console.log(
  JSON.stringify({
    file,
    chatId,
    backtestsRun: enriched.backtestsRun,
    wins: enriched.wins,
    losses: enriched.losses,
    winRate: enriched.winRate,
    totalPnlPct: enriched.totalPnlPct,
  }),
);