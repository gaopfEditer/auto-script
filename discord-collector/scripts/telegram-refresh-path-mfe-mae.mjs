#!/usr/bin/env node
/**
 * 刷新 Telegram 榜单/明细用的路径 MFE/MAE（含单元格着色字段 mfe_before_mae，5m 口径）。
 * - 核動力：重算 channel_tpsl 并清页面 memo
 * - 其它频道：依赖 fixed SL10/TP20 在下次打开明细时重算（本脚本仅校验）
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readTelegramChannelProfiles } from "../src/telegram-channel-profiles.js";
import { applyFixedSl10Tp20Blogger, fixedSl10HistoryNeedsPathRebuild } from "../src/telegram-fixed-sl10-tp20-page.js";
import { invalidateChannelTpslPageMemo, isChannelTpslPageName } from "../src/telegram-channel-tpsl-page.js";
import { loadTelegramSigBlogger } from "../src/telegram-sig-store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RANGE = process.argv.includes("--range")
  ? process.argv[process.argv.indexOf("--range") + 1]
  : "30";

async function main() {
  invalidateChannelTpslPageMemo();
  const scriptPath = path.join(__dirname, "telegram-channel-settle-methods.mjs");
  const settle = await import(scriptPath);
  await settle.computeChannelSettleMethods({
    channel: "-1006046756625",
    days: Number(RANGE) || 30,
    write: true,
    cacheOnlyIfPresent: true,
  });
  console.log("channel_tpsl 30d JSON refreshed (核動力, --no-fetch style cache)");

  const profiles = readTelegramChannelProfiles();
  for (const ch of profiles.channels || []) {
    const name = String(ch.name || "").trim();
    if (!name || isChannelTpslPageName(name)) continue;
    let data = await loadTelegramSigBlogger(name, RANGE);
    if (!data?.history?.length) {
      console.log(`${name}: no history`);
      continue;
    }
    const needs = fixedSl10HistoryNeedsPathRebuild(data.history);
    if (needs) data = applyFixedSl10Tp20Blogger(data, name);
    const h = data.history || [];
    const colored = h.filter((r) => r.mfe_before_mae === true || r.mfe_before_mae === false).length;
    console.log(`${name}: hist ${h.length} · 可着色 ${colored} · basis5m ${h.filter((r) => r.path_mfe_mae_basis === "5m").length}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});