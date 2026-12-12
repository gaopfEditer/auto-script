/** Telegram 群组评估窗口（与 card-eval-api resolveTelegramGroupEvalWindows 一致，轻量拷贝）。 */
export const TELEGRAM_GROUP_EVAL_TZ = "Asia/Shanghai";

/** @param {string} range */
function evalRangeMs(range) {
  const now = Date.now();
  const day = 86_400_000;
  const r = String(range).toLowerCase();
  if (r === "7d") return { fromMs: now - 7 * day, toMs: now };
  if (r === "30d") return { fromMs: now - 30 * day, toMs: now };
  return { fromMs: 0, toMs: now };
}

export function resolveTelegramGroupEvalWindows() {
  const now = Date.now();
  const month = evalRangeMs("30d");
  const week = evalRangeMs("7d");
  const toMs = Math.max(now, month.toMs, week.toMs);
  return {
    month: {
      key: "month",
      label: "近一个月",
      fromMs: month.fromMs,
      toMs,
      timezone: TELEGRAM_GROUP_EVAL_TZ,
      allTime: false,
    },
    week: {
      key: "week",
      label: "七天",
      fromMs: week.fromMs,
      toMs,
      timezone: TELEGRAM_GROUP_EVAL_TZ,
      allTime: false,
    },
    all: {
      key: "all",
      label: "总计",
      fromMs: 0,
      toMs,
      timezone: TELEGRAM_GROUP_EVAL_TZ,
      allTime: true,
    },
  };
}