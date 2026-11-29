#!/usr/bin/env node
/**
 * collect:ui 启动前：释放 COLLECTOR_UI_PORT（默认 3851），自动改用附近空闲端口。
 * telegram/listen.py 由 collector-ui-server 内 telegram-supervisor 守护（与 /telegram 页面无关）。
 */
import { spawn } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

import dotenv from "dotenv";

import { killListenersOnPort, findFreePortNear } from "./kill-port.mjs";
import { restartTaskosLiveFeed } from "./restart-taskos-live-feed.mjs";

const __dir = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dir, "..");
dotenv.config({ path: resolve(ROOT, ".env") });

// ── collector-ui-server ──────────────────────────────────────────────────────────
const preferred = String(process.env.COLLECTOR_UI_PORT ?? "3851").trim() || "3851";

let port = preferred;
const freed = await killListenersOnPort(preferred, "collect:ui");
if (!freed) {
  const alt = await findFreePortNear(Number(preferred) || 3851, 20);
  if (alt == null) {
    console.error(`[collect:ui] 无法释放 127.0.0.1:${preferred}，附近也无空闲端口，已中止`);
    process.exit(1);
  }
  port = String(alt);
  console.warn(
    `[collect:ui] ${preferred} 无法释放（多为 Ctrl+Z 留下的僵死 node），改用 ${port}`
  );
  console.warn(`[collect:ui] → http://127.0.0.1:${port}/`);
}

try {
  await restartTaskosLiveFeed({ detached: true, quiet: false });
} catch (e) {
  console.warn(`[collect:ui] taskos:live-feed 未启动: ${/** @type {Error} */ (e).message}`);
}

const child = spawn(process.execPath, [resolve(ROOT, "src/collector-ui-server.js")], {
  cwd: ROOT,
  env: { ...process.env, COLLECTOR_UI_PORT: port },
  stdio: "inherit",
});

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    if (!child.killed) child.kill(sig);
  });
}
