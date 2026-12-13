#!/usr/bin/env node
/**
 * 将 .backfill_cache 回填回测写入 data/telegram-sig（不依赖 MySQL）。
 * 用法: node scripts/publish-telegram-backfill-sig.mjs [--chat -1001503727738] [--ranges 7,30,all]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TELEGRAM_SIG_RANGES, TELEGRAM_SIG_DATA_DIR } from "../src/telegram-sig-store.js";
import { buildTelegramSigOverlayForChat } from "../src/telegram-backfill-sig-overlay.js";
import { normalizeTelegramChatIdKey, readTelegramChannelProfiles } from "../src/telegram-channel-profiles.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const out = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--chat" || a === "--ranges") {
      out[a.slice(2)] = argv[++i] ?? "";
    }
  }
  return out;
}

const args = parseArgs(process.argv);
const chatFilter = args.chat ? normalizeTelegramChatIdKey(args.chat) : null;
const ranges = args.ranges
  ? args.ranges.split(",").map((s) => s.trim()).filter(Boolean)
  : [...TELEGRAM_SIG_RANGES];

const profiles = readTelegramChannelProfiles();
const channels = (profiles.channels || []).filter((ch) => {
  const id = normalizeTelegramChatIdKey(ch.chatId);
  return id && (!chatFilter || id === chatFilter);
});

if (!channels.length) {
  console.error("无匹配频道");
  process.exit(1);
}

const now = new Date().toISOString();
let updated = 0;

for (const range of ranges) {
  const rp = path.join(TELEGRAM_SIG_DATA_DIR, `rank-${range}.json`);
  let rankDoc;
  try {
    rankDoc = JSON.parse(fs.readFileSync(rp, "utf8"));
  } catch {
    rankDoc = { range, syncedAt: now, data: { list: [], open: 0, min_count: 5 } };
  }
  rankDoc.syncedAt = now;
  const list = Array.isArray(rankDoc.data?.list) ? rankDoc.data.list : [];

  for (const ch of channels) {
    const chatId = normalizeTelegramChatIdKey(ch.chatId);
    const name = String(ch.name || chatId).trim() || chatId;
    const overlay = buildTelegramSigOverlayForChat(chatId, range);
    if (!overlay) {
      console.warn(`skip ${name} range=${range}: 无回填数据`);
      continue;
    }
    const bp = path.join(
      TELEGRAM_SIG_DATA_DIR,
      "blogger",
      encodeURIComponent(name),
      `${range}.json`,
    );
    fs.mkdirSync(path.dirname(bp), { recursive: true });
    fs.writeFileSync(
      bp,
      `${JSON.stringify(
        {
          name,
          range,
          syncedAt: now,
          data: {
            stat: overlay.stat,
            history: overlay.history,
            open: overlay.open,
          },
        },
        null,
        2,
      )}\n`,
      "utf8",
    );

    const row = {
      name,
      sigSource: "telegram",
      sourceTag: "Telegram",
      chatId,
      ...overlay.rankRow,
    };
    const idx = list.findIndex((x) => normalizeTelegramChatIdKey(x.chatId) === chatId);
    if (idx >= 0) list[idx] = { ...list[idx], ...row };
    else list.push(row);
    updated += 1;
    const rangeLabel = range === "all" ? "总计" : `${range}d`;
    console.log(
      `${name} @${rangeLabel} · count=${overlay.stat.count} hist=${overlay.history.length}`,
    );
  }

  list.sort((a, b) => (Number(b.r) || 0) - (Number(a.r) || 0));
  rankDoc.data = { ...rankDoc.data, list, backfillOverlayAt: now };
  fs.writeFileSync(rp, `${JSON.stringify(rankDoc, null, 2)}\n`, "utf8");
}

console.log(`done · ${updated} blogger/rank 补丁`);