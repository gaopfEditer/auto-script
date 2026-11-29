#!/usr/bin/env node
/**
 * 启动 / 重启 Task OS live-feed（默认 :3852）。
 * collect:ui 重启时应一并调用，否则气泡仍连旧进程里的快照。
 */
import { execSync, spawn } from "node:child_process";
import fs from "node:fs";
import { createWriteStream } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

import dotenv from "dotenv";

import { killListenersOnPort } from "./kill-port.mjs";

const __dir = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dir, "..");
dotenv.config({ path: resolve(ROOT, ".env") });

const LOG_FILE = resolve(ROOT, "logs/taskos-live-feed.log");
const PORT = String(process.env.TASKOS_LIVE_FEED_PORT ?? "3852").trim() || "3852";

/**
 * @param {{ detached?: boolean, quiet?: boolean }} [opts]
 * @returns {Promise<{ port: number, pid?: number }>}
 */
export async function restartTaskosLiveFeed(opts = {}) {
  const detached = opts.detached !== false;
  const quiet = opts.quiet === true;
  try {
    execSync("pkill -9 -f taskos-live-feed-server.js", { stdio: "ignore" });
  } catch {
    /* 无旧进程 */
  }
  await killListenersOnPort(PORT, "taskos:live-feed");
  fs.mkdirSync(dirname(LOG_FILE), { recursive: true });
  const logStream = createWriteStream(LOG_FILE, { flags: "a" });
  const stamp = new Date().toISOString();
  logStream.write(`\n--- taskos-live-feed spawn ${stamp} port=${PORT} ---\n`);

  const child = spawn(process.execPath, [resolve(ROOT, "src/taskos-live-feed-server.js")], {
    cwd: ROOT,
    env: { ...process.env, TASKOS_LIVE_FEED_PORT: PORT },
    stdio: ["ignore", "pipe", "pipe"],
    detached,
  });

  child.stdout?.pipe(logStream, { end: false });
  child.stderr?.pipe(logStream, { end: false });
  child.unref();

  if (!quiet) {
    console.log(`[taskos:live-feed] 已启动 http://127.0.0.1:${PORT}/ log=${LOG_FILE} pid=${child.pid ?? "?"}`);
  }
  return { port: Number(PORT) || 3852, pid: child.pid };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  restartTaskosLiveFeed({ detached: true }).catch((e) => {
    console.error(`[taskos:live-feed] ${e?.message ?? e}`);
    process.exit(1);
  });
}