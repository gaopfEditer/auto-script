#!/usr/bin/env node
/**
 * 跟单 + Telegram 信号频道月度评估（默认写入 data/signal-channel-reviews/）。
 *
 *   node scripts/run-signal-channel-monthly-review.mjs
 *   node scripts/run-signal-channel-monthly-review.mjs --period 2025-12
 */
import process from "node:process";

import { runSignalChannelMonthlyReview } from "../src/signal-channel-monthly-review.js";

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? String(process.argv[i + 1] ?? "").trim() : "";
}

const period = arg("period") || undefined;

const { report, paths } = await runSignalChannelMonthlyReview({ period });
console.log(
  `[signal-channel-review] period=${report.period} channels=${report.channelCount} snapshot=${paths.snapPath}`,
);
console.log(`[signal-channel-review] report=${paths.mdPath}`);
console.log(report.monthOverMonthSummary);
const fav = report.channels.filter((c) => c.favorite);
for (const ch of fav.slice(0, 8)) {
  console.log(
    `  ★ ${ch.name}: 评分=${ch.score ?? "—"} 胜率=${ch.winRatePct ?? "—"}% 结论=${ch.verdict}`,
  );
}