/**
 * 币安带单 KPI：窗口内卡片聚合与 operate round_trip_summary.by_lead 对齐。
 */

/**
 * @param {string|undefined} pl
 */
function plStringToU(pl) {
  if (pl == null) return null;
  const s = String(pl).trim();
  if (!s || s === "–") return null;
  const m = s.match(/^(-?[\d.]+)U$/i);
  if (m) return Number(m[1]);
  return null;
}

/**
 * @param {number|null|undefined} sumU
 */
function formatPlU(sumU) {
  if (sumU == null || !Number.isFinite(Number(sumU))) return "–";
  return `${Math.round(Number(sumU) * 10) / 10}U`;
}

/**
 * @param {string} sigRange
 * @param {{ count: number, wins: number, losses: number, sumR: number, sumU: number|null, winRate: number }} fromCards
 * @param {Record<string, unknown>|null} leadRow
 */
export function augmentCopyStatFromLeadRow(sigRange, fromCards, leadRow) {
  const lr = leadRow && typeof leadRow === "object" ? leadRow : null;
  if (!lr) return fromCards;
  const leadCount = lr.trip_count != null ? Number(lr.trip_count) : NaN;
  if (!Number.isFinite(leadCount) || leadCount <= 0) return fromCards;
  const cardCount = fromCards.count;

  const applyOfficial =
    leadCount > cardCount &&
    (cardCount <= 0 || leadCount <= cardCount * 1.15 + 2 || sigRange === "all");
  const officialR =
    lr.sum_actual_r != null && Number.isFinite(Number(lr.sum_actual_r))
      ? Number(lr.sum_actual_r)
      : null;
  const cardsR = Number(fromCards.sumR) || 0;
  const countsAligned =
    cardCount > 0 &&
    leadCount > 0 &&
    leadCount <= cardCount * 1.15 + 2 &&
    cardCount <= leadCount * 1.15 + 2;

  if (sigRange === "7" || sigRange === "30") {
    /** 卡片无 actual_r（sumR≈0）但 Operate 窗口汇总有 R：近 7/30 天常见，不能用价幅零覆盖后的本地和。 */
    if (
      officialR != null &&
      Math.abs(cardsR) < 0.01 &&
      Math.abs(officialR) > 0.01 &&
      (applyOfficial || countsAligned)
    ) {
      return {
        ...fromCards,
        count: Math.max(cardCount, leadCount),
        sumR: officialR,
        sumU: lr.sum_net_u != null ? Number(lr.sum_net_u) : fromCards.sumU,
        winRate:
          lr.win_rate_pct != null && Number.isFinite(Number(lr.win_rate_pct))
            ? Number(lr.win_rate_pct)
            : fromCards.winRate,
      };
    }
    if (!applyOfficial) return fromCards;
    return {
      ...fromCards,
      count: leadCount,
      sumR: officialR != null ? officialR : fromCards.sumR,
      sumU: lr.sum_net_u != null ? Number(lr.sum_net_u) : fromCards.sumU,
      winRate:
        lr.win_rate_pct != null && Number.isFinite(Number(lr.win_rate_pct))
          ? Number(lr.win_rate_pct)
          : fromCards.winRate,
    };
  }

  if (sigRange === "all") {
    const count = Math.max(cardCount, leadCount);
    if (count <= cardCount) return fromCards;
    return {
      ...fromCards,
      count,
      sumR:
        lr.sum_actual_r != null && leadCount >= cardCount
          ? Number(lr.sum_actual_r)
          : fromCards.sumR,
      sumU:
        lr.sum_net_u != null && leadCount >= cardCount ? Number(lr.sum_net_u) : fromCards.sumU,
      winRate:
        lr.win_rate_pct != null && leadCount > cardCount
          ? Number(lr.win_rate_pct)
          : fromCards.winRate,
    };
  }

  return fromCards;
}

/**
 * 「全部」计数不低于近 30 天官方汇总（可与 leadRow 为 7d 场景并存）。
 * @param {{ count: number, wins: number, losses: number, sumR: number, sumU: number|null, winRate: number }} stats
 * @param {Record<string, unknown>|null} leadRow30
 */
export function floorCopyStatWith30dLeadRow(stats, leadRow30) {
  if (!leadRow30 || typeof leadRow30 !== "object") return stats;
  return augmentCopyStatFromLeadRow("all", stats, leadRow30);
}

/**
 * @param {string} sigRange
 * @param {Record<string, unknown>} row
 * @param {Record<string, unknown>|null} leadRow
 * @param {{ byLead30?: Record<string, unknown>|null, minRankCount?: number }} [opts]
 */
export function augmentCopyRankRowFromLeadRow(sigRange, row, leadRow, opts = {}) {
  const minRankCount = opts.minRankCount ?? 3;
  const cardCount = Number(row.count) || 0;
  const sumU = plStringToU(row.pl);
  let stats = augmentCopyStatFromLeadRow(sigRange, {
    count: cardCount,
    wins: 0,
    losses: 0,
    sumR: Number(row.r) || 0,
    sumU,
    winRate: row.win_rate != null && Number.isFinite(Number(row.win_rate)) ? Number(row.win_rate) : 0,
  }, leadRow);

  if (sigRange === "all" && opts.byLead30 && typeof opts.byLead30 === "object") {
    stats = floorCopyStatWith30dLeadRow(stats, opts.byLead30);
  }

  const next = {
    ...row,
    count: stats.count,
    win_rate: stats.count ? stats.winRate : row.win_rate,
    r: Math.round(stats.sumR * 100) / 100,
    pl: stats.sumU != null && Number.isFinite(Number(stats.sumU)) ? formatPlU(stats.sumU) : row.pl,
    ranked: stats.count >= minRankCount,
  };
  return next;
}

/**
 * @param {number} officialCount
 * @param {number} localHistoryCount
 */
export function buildCopySettledCountNote(officialCount, localHistoryCount) {
  const off = Number(officialCount);
  const loc = Number(localHistoryCount);
  if (!Number.isFinite(off) || off <= 0) return null;
  if (!Number.isFinite(loc) || loc >= off) return null;
  return `官方已结算 ${off}，本地明细 ${loc}`;
}

/**
 * 官方 by_lead 有明确 win/loss 时用于 KPI（不从胜率反推臆造笔数）。
 * @param {Record<string, unknown>|null} leadRow
 * @param {number} officialCount
 */
export function pickOfficialCopyWinsLosses(leadRow, officialCount) {
  if (!leadRow || typeof leadRow !== "object") return null;
  const lwRaw = leadRow.wins ?? leadRow.win_count;
  const llRaw = leadRow.losses ?? leadRow.loss_count;
  if (lwRaw == null || llRaw == null) return null;
  const wins = Number(lwRaw);
  const losses = Number(llRaw);
  if (!Number.isFinite(wins) || !Number.isFinite(losses) || wins < 0 || losses < 0) return null;
  const trip = leadRow.trip_count != null ? Number(leadRow.trip_count) : Number(officialCount);
  if (Number.isFinite(trip) && trip > 0 && wins + losses !== trip) return null;
  return { wins, losses };
}