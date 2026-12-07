#!/usr/bin/env node
/**
 * 将 task-os 桌面 priority-footer.js 同步到 Telegram Mini App vendor（保留 Mini App 禁用 auto-boot 的尾部）。
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const src = path.resolve(
  root,
  "../../task-os/desktop/board-extras/priority-footer.js",
);
const dest = path.join(root, "telegram-priority-miniapp/vendor/priority-footer.js");
const tail =
  "\n// Auto-boot disabled in auto-script Telegram Mini App (see telegram-priority-miniapp/).\n";

let body = readFileSync(src, "utf8");
body = body.replace(
  /\nif \(typeof document !== 'undefined'\) \{[\s\S]*?\}\n?$/,
  "\n",
);
writeFileSync(dest, body.trimEnd() + tail, "utf8");
console.log("[sync-priority-footer] wrote", dest);