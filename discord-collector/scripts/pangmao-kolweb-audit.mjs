#!/usr/bin/env node
/**
 * 胖猫社区：kolweb Show 消息数 vs 本地信号卡 vs 官网 sig 榜（30 天）。
 *   node scripts/pangmao-kolweb-audit.mjs
 *   node scripts/pangmao-kolweb-audit.mjs --days 7
 */
import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs/promises";

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dir, "..");
dotenv.config({ path: path.join(ROOT, ".env") });
dotenv.config({ path: path.join(ROOT, "..", ".env") });

const { mysql } = await import("../src/config.js");
const { createLogger } = await import("../src/logger.js");
const { openStore } = await import("../src/store.js");
const { loadKolvipSigRank } = await import("../src/kolvip-sig-store.js");
const { PANGMAO_CHANNEL_ID } = await import("../src/community-content-access.js");

const PANGMAO_KOLVIP = "16";
const DISCORD_CH = PANGMAO_CHANNEL_ID;

function argDays() {
  const i = process.argv.indexOf("--days");
  if (i >= 0) {
    const n = Number(process.argv[i + 1]);
    if (Number.isFinite(n) && n > 0) return Math.min(180, Math.floor(n));
  }
  return 30;
}

const days = argDays();
const now = Date.now();
const fromMs = now - days * 86_400_000;

const log = createLogger("pangmao-audit");
const store = await openStore(mysql, log);

const messages = await store.listDiscordMessagesInTimeRange(DISCORD_CH, fromMs, now, 50_000);
const kolvipMsgs = messages.filter((m) => String(m.source ?? "").includes("kolvip"));
const cards = await store.listCardsForEval({
  channelId: DISCORD_CH,
  fromMs,
  toMs: now,
  limit: 20_000,
});

const sig = await loadKolvipSigRank("30");
const sigList = Array.isArray(sig?.list) ? sig.list : [];
const sigRow = sigList.find((r) => /胖猫|pangmao/i.test(String(r.name ?? r.channel ?? "")));

const withTpSl = cards.filter((c) => {
  try {
    const p = typeof c.parsed_json === "string" ? JSON.parse(c.parsed_json) : c.parsed_json;
    const o = p && typeof p === "object" ? p : {};
    const sl = o.stopLoss ?? o.sl ?? o.stop_loss;
    const tp = o.takeProfits ?? o.tp ?? o.take_profit;
    return sl != null && (Array.isArray(tp) ? tp.length : tp != null);
  } catch {
    return false;
  }
});

const lines = [
  `# 胖猫社区 kolweb 对照（近 ${days} 天）`,
  ``,
  `生成：${new Date().toISOString()}`,
  ``,
  `| 口径 | 数量 | 说明 |`,
  `| --- | ---: | --- |`,
  `| Show 入库消息（discord_messages） | ${messages.length} | 频道 \`${DISCORD_CH}\`，含 kolvip 源 ${kolvipMsgs.length} 条 |`,
  `| 本地信号卡（signal_cards） | ${cards.length} | 解析成功才建卡 |`,
  `| 其中含 TP+SL 字段 | ${withTpSl.length} | /eval 频道条带 hasTpStrategy 门槛 |`,
  `| 官网 sig 榜（30 天） | ${sigRow ? Number(sigRow.count) || 0 : "—"} | 已结算笔数，非原始消息数；胜率 ${sigRow?.win_rate ?? "—"}% |`,
  ``,
  `**转化**：消息→卡 ≈ ${messages.length ? ((100 * cards.length) / messages.length).toFixed(1) : 0}%（胖猫大量晒单图/OCR≥40% 不出开仓卡、首次 ingest 只 seed 不建卡）`,
  ``,
];

const outDir = path.join(ROOT, "data");
await fs.mkdir(outDir, { recursive: true });
const outPath = path.join(outDir, "pangmao-kolweb-audit.md");
await fs.writeFile(outPath, lines.join("\n"), "utf8");

console.log(lines.join("\n"));
console.log(`\nwritten: ${outPath}`);