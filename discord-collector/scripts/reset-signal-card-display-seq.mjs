#!/usr/bin/env node
/**
 * 1) 删除同频道同正文 hash 的重复卡
 * 2) 按 signal_at 重排 display_no 从 00001
 * 3) 提示重启 live-feed / 刷新 Task OS 气泡
 */
import process from "node:process";
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dir = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dir, "..");
dotenv.config({ path: path.join(root, ".env") });
dotenv.config({ path: path.join(root, "..", ".env") });

const { config } = await import("../src/config.js");
const { createLogger } = await import("../src/logger.js");
const { openStore } = await import("../src/store.js");

const log = createLogger("reset-card-display-seq");
const prune = !process.argv.includes("--no-prune");

const store = await openStore(config.mysql, log);
try {
  const { spawnSync } = await import("node:child_process");
  const repair = spawnSync(process.execPath, ["scripts/repair-telegram-card-signal-at.mjs"], {
    cwd: root,
    encoding: "utf8",
    env: process.env,
  });
  if (repair.stdout) log.info(repair.stdout.trim());
  if (repair.status !== 0) log.warn(`signal_at 修复脚本退出码 ${repair.status}: ${repair.stderr || ""}`);

  let removed = 0;
  if (prune) {
    removed = await store.pruneDuplicateSignalCardsByContentHash();
    log.info(`已删除重复卡 ${removed} 条`);
  }
  const { count, next } = await store.reassignAllSignalCardDisplayNumbers();
  log.info(`已重排 display_no：${count} 张卡，下一号=${next}`);
  console.log(JSON.stringify({ ok: true, removed, count, next }));
} finally {
  await store.close();
}