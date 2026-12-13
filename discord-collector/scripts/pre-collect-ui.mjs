#!/usr/bin/env node
/**
 * collect:ui 启动前：释放 COLLECTOR_UI_PORT（默认 5178），自动改用附近空闲端口。
 * telegram/listen.py 由 collector-ui-server 内 telegram-supervisor 守护（与 /telegram 页面无关）。
 */
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import process from "node:process";

import dotenv from "dotenv";

import { killListenersOnPort, findFreePortNear } from "./kill-port.mjs";
import { restartTaskosLiveFeed } from "./restart-taskos-live-feed.mjs";

const __dir = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dir, "..");
dotenv.config({ path: resolve(ROOT, ".env") });

/** 本机 collect:ui 默认带「本地」tab（今日盈亏等）；设 COLLECTOR_UI_DEPLOY_ONLY=1 则用现有 deploy 包 */
async function ensureLocalCollectorUiBuild() {
  if (String(process.env.COLLECTOR_UI_DEPLOY_ONLY ?? "").trim() === "1") return;
  const marker = resolve(ROOT, "public/collector-ui/.ui-build-mode");
  let mode = "";
  try {
    mode = readFileSync(marker, "utf8").trim().toLowerCase();
  } catch {
    /* no bundle yet */
  }
  if (mode === "local") return;
  console.warn(
    "[collect:ui] 当前静态 UI 不是 local 包（顶栏无「本地」/ today-pnl）；正在 pnpm run build:ui-vue:local …"
  );
  await new Promise((resolveP, reject) => {
    const p = spawn("pnpm", ["run", "build:ui-vue:local"], {
      cwd: ROOT,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    p.on("exit", (code) => (code === 0 ? resolveP() : reject(new Error(`build:ui-vue:local exit ${code}`))));
  });
}

await ensureLocalCollectorUiBuild();

// ── collector-ui-server ──────────────────────────────────────────────────────────
const preferred = String(process.env.COLLECTOR_UI_PORT ?? "5178").trim() || "5178";

let port = preferred;
const freed = await killListenersOnPort(preferred, "collect:ui");
if (!freed) {
  const alt = await findFreePortNear(Number(preferred) || 5178, 20);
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
