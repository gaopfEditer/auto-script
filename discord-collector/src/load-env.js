/**
 * 固定从 discord-collector/.env 加载（不依赖 cwd，避免误读上级目录 .env）。
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import dotenv from "dotenv";

const _dir = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.join(_dir, "..", ".env");
/** 仓库根 .env（如 TELEGRAM_BOT_TOKEN）；discord-collector/.env 同名项优先 */
const repoRootEnvPath = path.join(_dir, "..", "..", ".env");

dotenv.config({ path: repoRootEnvPath, override: false });
dotenv.config({ path: envPath, override: true });

/** dev:ui-vue 子进程：.env 里旧 COLLECTOR_UI_PORT 不得覆盖内部 API 端口 */
const apiInternal = String(process.env.COLLECTOR_API_INTERNAL_PORT ?? "").trim();
if (apiInternal) {
  process.env.COLLECTOR_UI_PORT = apiInternal;
}

/**
 * 本机 CDP(9222) / oi / collect:ui 绝不能走 HTTP(S)_PROXY。
 * 否则 Playwright connectOverCDP 会经 Clash 访问 127.0.0.1 并收到 400：
 * “Unexpected status 400 … /json/version/ … does not look like a DevTools server”
 */
const LOCAL_NO_PROXY = [
  "127.0.0.1",
  "localhost",
  "::1",
  "0.0.0.0",
  "*.local",
];
for (const key of ["NO_PROXY", "no_proxy"]) {
  const cur = String(process.env[key] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const merged = [...new Set([...LOCAL_NO_PROXY, ...cur])];
  process.env[key] = merged.join(",");
}
