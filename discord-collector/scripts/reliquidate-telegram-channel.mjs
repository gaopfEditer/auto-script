#!/usr/bin/env node
/**
 * 按频道重解析 Telegram 卡片止盈止损并重新清算（用于 evalMessageTpslOnly 频道）。
 * 用法: node scripts/reliquidate-telegram-channel.mjs -1006046756625 [days=180]
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../src/load-env.js";
import { config } from "../src/config.js";
import { openStore } from "../src/store.js";
import { createLogger } from "../src/logger.js";
import { normalizeExecution } from "../src/discord-signal-execution.js";
import { runBatchClearLiquidation, runBatchLiquidation } from "../src/card-liquidation-engine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TELEGRAM_DIR = path.resolve(__dirname, "..", "..", "telegram");

const channelId = String(process.argv[2] ?? "").trim();
const days = Math.max(1, Number(process.argv[3] ?? 180) || 180);
if (!channelId) {
  console.error("用法: node scripts/reliquidate-telegram-channel.mjs -100… [days]");
  process.exit(1);
}

const log = createLogger("tg-reliquidate");
const fromMs = Date.now() - days * 24 * 60 * 60 * 1000;
const store = await openStore(config.mysql, log);

/** @param {string} raw */
function reparseViaPython(raw) {
  const py = path.join(TELEGRAM_DIR, "venv", "bin", "python");
  const script = `
import json, sys
from trade_signal_detect import parse_trade_text
text = sys.stdin.read()
sig = parse_trade_text(text)
if not sig:
    print(json.dumps({"ok": False}))
else:
    targets = [x.strip() for x in (sig.take_profit or "").replace("—","-").split("-") if x.strip()]
    if "," in (sig.take_profit or ""):
        targets = [x.strip() for x in sig.take_profit.split(",") if x.strip()]
    print(json.dumps({
        "ok": True,
        "symbol": sig.symbol,
        "direction": sig.direction,
        "entry": sig.entry,
        "stopLoss": sig.stop_loss,
        "targets": targets,
        "takeProfit": sig.take_profit,
    }))
`;
  const r = spawnSync(py, ["-c", script], {
    cwd: TELEGRAM_DIR,
    input: raw,
    encoding: "utf8",
    maxBuffer: 2 * 1024 * 1024,
  });
  if (r.status !== 0) return null;
  try {
    return JSON.parse(String(r.stdout || "{}"));
  } catch {
    return null;
  }
}

const rows = (await store.listSignalCards({ channelId, fromMs, limit: 800 })) ?? [];
/** @type {number[]} */
const touched = [];

for (const row of rows) {
  const id = Number(row.id ?? row.ID);
  if (!Number.isFinite(id)) continue;
  const raw = String(row.raw_content ?? row.rawContent ?? "").trim();
  if (!raw) continue;
  const rep = reparseViaPython(raw);
  if (!rep?.ok) continue;
  let parsed = {};
  let execution = {};
  try {
    parsed = JSON.parse(String(row.parsed_json ?? row.parsedJson ?? "{}"));
  } catch {
    parsed = {};
  }
  try {
    execution = JSON.parse(String(row.execution_json ?? row.executionJson ?? "{}"));
  } catch {
    execution = {};
  }
  const nextParsed = {
    ...parsed,
    symbol: rep.symbol ?? parsed.symbol,
    direction: rep.direction ?? parsed.direction,
    entry: rep.entry ?? parsed.entry,
    stopLoss: rep.stopLoss ?? "",
    targets: rep.targets?.length ? rep.targets : parsed.targets,
    takeProfits: rep.targets?.length ? rep.targets : parsed.takeProfits,
    evalMessageTpslOnly: true,
    exitPlan:
      Array.isArray(rep.targets) && rep.targets.length === 3
        ? { takeProfitSizePcts: [0.3, 0.3, 0.4] }
        : parsed.exitPlan,
  };
  const nextExecution = normalizeExecution(
    {
      ...execution,
      symbol: rep.symbol,
      direction: rep.direction,
      planned: {
        ...(execution.planned && typeof execution.planned === "object" ? execution.planned : {}),
        entryPrice: rep.entry ?? execution.planned?.entryPrice,
        stopLossPrice: rep.stopLoss ?? "",
        takeProfitPrices: rep.targets ?? [],
      },
    },
    nextParsed,
  );
  await store.updateSignalCard(id, {
    symbol: String(rep.symbol ?? row.symbol ?? "").toUpperCase(),
    parsedJson: nextParsed,
    executionJson: nextExecution,
    progressJson: null,
    backtestJson: null,
    note: `telegram_tpsl_reparse ${new Date().toISOString()}`,
  });
  touched.push(id);
}

await runBatchClearLiquidation(store, log, { cardIds: touched }).catch(() => ({}));
const liquidation = touched.length
  ? await runBatchLiquidation(store, log, { cardIds: touched })
  : { skipped: "no_cards" };

console.log(
  JSON.stringify(
    {
      channelId,
      days,
      scanned: rows.length,
      reparsed: touched.length,
      liquidation,
    },
    null,
    2,
  ),
);