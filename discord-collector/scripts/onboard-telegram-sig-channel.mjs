#!/usr/bin/env node
/**
 * 新 Telegram 频道：半年回溯 → 批量盈亏 → 写入 show/rank（telegram-sig）。
 * 用法:
 *   node scripts/onboard-telegram-sig-channel.mjs --chat -1006046756625 [--period month6]
 * 前置：telegram/ 下 Telethon 已登录（listen.py 或 backfill_scan 能连上）。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { enrichTelegramBackfillFile } from "../src/telegram-backfill-enrich.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TELEGRAM_DIR = path.resolve(__dirname, "..", "..", "telegram");
const CACHE = path.join(TELEGRAM_DIR, ".backfill_cache");
const SCAN = path.join(TELEGRAM_DIR, "backfill_scan.py");

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? String(process.argv[i + 1] ?? "").trim() : fallback;
}

const chatId = arg("chat");
const period = arg("period", "month6") || "month6";
if (!chatId) {
  console.error("用法: node scripts/onboard-telegram-sig-channel.mjs --chat -100… [--period month6]");
  process.exit(1);
}

function pythonBin() {
  const venv = path.join(
    TELEGRAM_DIR,
    "venv",
    process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
  );
  return fs.existsSync(venv) ? venv : process.platform === "win32" ? "python" : "python3";
}

function run(cmd, args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      cwd: TELEGRAM_DIR,
      env: { ...process.env, ...env },
      stdio: "inherit",
    });
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exit ${code}`))));
  });
}

const outFile = path.join(CACHE, `${period}.latest.json`);
const backfillStem = (
  process.env.TELEGRAM_BACKFILL_SESSION_NAME || "telegram_client_backfill"
).replace(/\.session$/i, "");

console.log(`[1/3] 拉取 ${period} 消息 chat=${chatId} …`);
await run(
  pythonBin(),
  [SCAN, "--period", period, "--out", outFile, "--chat-ids", chatId, "--force"],
  { TELEGRAM_SESSION_NAME: backfillStem },
);

console.log("[2/3] 批量回溯盈亏 …");
await enrichTelegramBackfillFile(outFile, {
  maxBacktestsPerGroup: Number(process.env.TELEGRAM_BACKFILL_MAX_BACKTEST_SIGNALS) || 200,
});

console.log("[3/3] 写入 telegram-sig 榜单 …");
const pub = path.join(__dirname, "publish-telegram-backfill-sig.mjs");
await run(process.execPath, [pub, "--chat", chatId], {});

console.log("完成。请在 Show → rank → Telegram 刷新查看。");