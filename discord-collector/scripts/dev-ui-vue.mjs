#!/usr/bin/env node
/**
 * 单入口开发：本机 API（内部端口）+ Vite 5178；无需再开 collect:ui。
 * 终端主输出为 Vite；API 日志带 [api] 前缀，避免「只剩后台刷屏」。
 */
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

import dotenv from "dotenv";

import {
  COLLECTOR_API_INTERNAL_PORT,
  COLLECTOR_UI_BROWSER_PORT,
} from "./collector-ui-ports.mjs";
import { killListenersOnPort } from "./kill-port.mjs";

const __dir = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dir, "..");
dotenv.config({ path: resolve(ROOT, ".env") });

const devPort = String(
  process.env.VITE_DEV_PORT ?? process.env.COLLECTOR_VUE_DEV_PORT ?? COLLECTOR_UI_BROWSER_PORT,
).trim() || String(COLLECTOR_UI_BROWSER_PORT);

const apiPort = String(process.env.COLLECTOR_API_INTERNAL_PORT ?? COLLECTOR_API_INTERNAL_PORT).trim()
  || String(COLLECTOR_API_INTERNAL_PORT);

const apiBase = `http://127.0.0.1:${apiPort}`;

/** @param {import("node:child_process").ChildProcess} child @param {string} prefix */
function prefixChildLines(child, prefix) {
  const attach = (stream, outFn) => {
    if (!stream) return;
    const rl = readline.createInterface({ input: stream });
    rl.on("line", (line) => outFn(`${prefix}${line}`));
    rl.on("close", () => rl.close());
  };
  attach(child.stdout, (l) => process.stdout.write(`${l}\n`));
  attach(child.stderr, (l) => process.stderr.write(`${l}\n`));
}

/** @param {string} base @param {number} maxMs */
async function waitForApi(base, maxMs = 90_000) {
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 2500);
      const r = await fetch(`${base}/api/youtube-archives/health`, { signal: ctrl.signal });
      clearTimeout(t);
      if (r.ok) return true;
    } catch {
      /* retry */
    }
    await sleep(350);
  }
  return false;
}

await killListenersOnPort(apiPort, "dev:ui-api");
await killListenersOnPort(devPort, "dev:ui-vue");

const apiChild = spawn(process.execPath, [resolve(ROOT, "src/collector-ui-server.js")], {
  cwd: ROOT,
  env: {
    ...process.env,
    COLLECTOR_API_INTERNAL_PORT: apiPort,
    COLLECTOR_UI_DEV_MANAGED: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
prefixChildLines(apiChild, "[api] ");

let apiExited = false;
apiChild.on("exit", (code, signal) => {
  apiExited = true;
  if (code && code !== 0) {
    console.error(`[dev:ui-vue] API 已退出 code=${code}${signal ? ` signal=${signal}` : ""}`);
  }
});

console.info(`[dev:ui-vue] 等待 API ${apiBase} …（日志带 [api] 前缀）`);
const ready = await waitForApi(apiBase);
if (!ready) {
  console.error(`[dev:ui-vue] API 未在 90s 内就绪`);
  apiChild.kill("SIGTERM");
  process.exit(1);
}

// 只清 Vite 端口；勿再用会误杀其它端口的 pkill
await killListenersOnPort(devPort, "dev:ui-vue");

const viteBin = resolve(ROOT, "node_modules/vite/bin/vite.js");
console.info(`[dev:ui-vue] API 就绪 · 启动 Vite → http://127.0.0.1:${devPort}/`);

const viteChild = spawn(process.execPath, [viteBin, "--config", "collector-ui-vue/vite.config.js"], {
  cwd: ROOT,
  env: {
    ...process.env,
    COLLECTOR_API_INTERNAL_PORT: apiPort,
    VITE_DEV_PORT: devPort,
  },
  stdio: "inherit",
});

function shutdown(signal) {
  if (!viteChild.killed) viteChild.kill(signal);
  if (!apiExited && !apiChild.killed) apiChild.kill(signal);
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => shutdown(sig));
}

viteChild.on("exit", (code, signal) => {
  if (!apiExited && !apiChild.killed) {
    console.info("[dev:ui-vue] Vite 已结束，正在关闭 API …");
    apiChild.kill("SIGTERM");
  }
  const c = code ?? (signal ? 1 : 0);
  process.exit(c);
});

apiChild.on("exit", () => {
  if (!viteChild.killed && viteChild.exitCode == null) {
    console.error("[dev:ui-vue] API 意外退出，正在关闭 Vite …");
    viteChild.kill("SIGTERM");
  }
});