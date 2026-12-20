/** 卡片页展示用：同一天、同一带单员、同一币种方向的开/平仓叠成一张，底层卡片不删。 */

const ARCHIVE_TZ = "Asia/Shanghai";
const POSITION_REMAINING_FULL_THRESHOLD = 0.2;

/**
 * @param {Record<string, unknown> | null | undefined} card
 */
export function isCopyArchiveCard(card) {
  if (!card || typeof card !== "object") return false;
  const channelId = String(card.channelId ?? "").trim();
  if (channelId.startsWith("copy_lead_")) return true;
  const sourceType = String(card.sourceType ?? card.source ?? "").trim().toLowerCase();
  if (sourceType === "python-ai-operate:binance" || sourceType.endsWith(":binance")) return true;
  const parsed = card.parsedJson && typeof card.parsedJson === "object"
    ? /** @type {Record<string, unknown>} */ (card.parsedJson)
    : null;
  return String(parsed?.sourceMode ?? "").trim() === "binance_copy_trading";
}

/** @param {Record<string, unknown>} card */
function copySignalMs(card) {
  const raw = card.signalAt;
  if (!raw) return NaN;
  const ms = new Date(String(raw)).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

/** @param {number} ms */
function shanghaiDayKey(ms) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: ARCHIVE_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

/** @param {Record<string, unknown>} card */
function copySideToken(card) {
  const execution = card.execution && typeof card.execution === "object"
    ? /** @type {Record<string, unknown>} */ (card.execution)
    : {};
  const parsed = card.parsedJson && typeof card.parsedJson === "object"
    ? /** @type {Record<string, unknown>} */ (card.parsedJson)
    : {};
  const raw = String(execution.direction ?? parsed.direction ?? card.direction ?? "")
    .trim()
    .toLowerCase();
  if (raw === "long" || raw === "buy" || raw === "做多" || raw === "多") return "long";
  if (raw === "short" || raw === "sell" || raw === "做空" || raw === "空") return "short";
  const text = String(card.rawContent ?? card.body ?? "");
  if (/做多|开多|平空/.test(text)) return "long";
  if (/做空|开空|平多/.test(text)) return "short";
  return "unknown";
}

/** @param {Record<string, unknown>} card */
export function copyActionBucket(card) {
  const parsed = card.parsedJson && typeof card.parsedJson === "object"
    ? /** @type {Record<string, unknown>} */ (card.parsedJson)
    : {};
  const action = String(parsed.raw_action ?? parsed.action ?? "").replace(/\s/g, "");
  const head = String(card.rawContent ?? card.body ?? "").split(/\n/)[0] ?? "";
  if (parsed.isClose === true || /平/.test(action) || /平多|平空|平仓|【平仓】|全部平仓/.test(head)) {
    return "close";
  }
  return "open";
}

/** @param {Record<string, unknown>} card */
function copySymbol(card) {
  const execution = card.execution && typeof card.execution === "object"
    ? /** @type {Record<string, unknown>} */ (card.execution)
    : {};
  const parsed = card.parsedJson && typeof card.parsedJson === "object"
    ? /** @type {Record<string, unknown>} */ (card.parsedJson)
    : {};
  return String(card.symbol ?? execution.symbol ?? parsed.symbol ?? "")
    .trim()
    .toUpperCase();
}

/** 持仓键：lead + 币 + 方向（开/平共用，与 task-os 气泡一致） */
export function copyArchivePositionKey(card) {
  const lead = String(card.channelId ?? card.parsedJson?.copyLeadId ?? "").trim();
  return `${lead}|${copySymbol(card)}|${copySideToken(card)}`;
}

/** @param {string} text */
function parseNotionalMultipleFromText(text) {
  const blob = String(text ?? "");
  const m = blob.match(/倍数[：:\s]*([\d.]+)/);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const parsed = blob.match(/倍数[：:\s]*([\d.]+)[^（\n]*（[^/]*\/\s*平均\s*([\d.]+)/);
  if (parsed) {
    const nu = Number(parsed[1]);
    const mean = Number(parsed[2]);
    if (Number.isFinite(nu) && Number.isFinite(mean) && mean > 0) {
      return Math.round((nu / mean) * 100) / 100;
    }
  }
  return null;
}

/** @param {Record<string, unknown>} card */
function parseArchiveCardNotionalMultiple(card) {
  const text = String(card.rawContent ?? card.body ?? "");
  const fromText = parseNotionalMultipleFromText(text);
  if (fromText != null) return fromText;
  const pj = card.parsedJson && typeof card.parsedJson === "object"
    ? /** @type {Record<string, unknown>} */ (card.parsedJson)
    : null;
  const n = Number(pj?.open_notional_multiple ?? pj?.notionalMultiple);
  if (Number.isFinite(n) && n > 0) return n;
  return null;
}

/** @param {Record<string, unknown>} card */
function isFullCloseCard(card) {
  const text = String(card.rawContent ?? card.body ?? "");
  return /全部平仓|全平|清仓/.test(text);
}

/**
 * 按时间顺序模拟持仓腿数：开仓/补仓 +1，部分平仓 -1（或按倍数余额），全平归零。
 * @param {Array<Record<string, unknown>>} cards
 */
export function computeCopyArchiveLegDepthByCardId(cards) {
  const list = Array.isArray(cards) ? cards : [];
  /** @type {Array<{ card: Record<string, unknown>, ms: number, id: number }>} */
  const rows = [];
  for (const card of list) {
    if (!isCopyArchiveCard(card)) continue;
    const id = Number(card.id);
    const ms = copySignalMs(card);
    if (!Number.isFinite(id) || id <= 0 || !Number.isFinite(ms)) continue;
    rows.push({ card, ms, id });
  }
  rows.sort((a, b) => a.ms - b.ms || a.id - b.id);

  /** @type {Record<string, { legCount: number, multSum: number }>} */
  const pos = {};
  /** @type {Record<number, number>} */
  const depths = {};
  /** @type {Record<number, number>} */
  const prevDepth = {};

  for (const { card, id } of rows) {
    const pk = copyArchivePositionKey(card);
    if (!pk || pk.includes("|unknown")) continue;
    const bucket = copyActionBucket(card);
    const st = pos[pk] || { legCount: 0, multSum: 0 };

    prevDepth[id] = st.legCount;

    if (bucket === "open") {
      let openMult = parseArchiveCardNotionalMultiple(card);
      if (openMult == null) openMult = 1;
      st.multSum += openMult;
      st.legCount += 1;
      pos[pk] = st;
      depths[id] = st.legCount;
      continue;
    }

    if (bucket === "close") {
      const beforeMult = st.multSum;
      let closeMult = parseArchiveCardNotionalMultiple(card);
      if (closeMult == null && st.legCount > 0 && beforeMult > 0) {
        closeMult = beforeMult / st.legCount;
      }
      if (closeMult == null) closeMult = beforeMult > 0 ? beforeMult : 1;

      const fullByText = isFullCloseCard(card);
      closeMult = Math.min(closeMult, beforeMult > 0 ? beforeMult : closeMult);
      const remainingRatio =
        beforeMult > 0 ? Math.max(0, (beforeMult - closeMult) / beforeMult) : 0;
      const fullByRatio = beforeMult > 0 && remainingRatio < POSITION_REMAINING_FULL_THRESHOLD;
      const fullByMult = fullByText || beforeMult <= 0 || closeMult >= beforeMult;

      if (fullByRatio || fullByMult) {
        st.multSum = 0;
        st.legCount = 0;
      } else {
        st.multSum = Math.max(0, beforeMult - closeMult);
        st.legCount = Math.max(0, st.legCount - 1);
      }
      pos[pk] = st;
      depths[id] = st.legCount;
    }
  }

  /** @type {Record<number, { depth: number, delta: number }>} */
  const meta = {};
  for (const id of Object.keys(depths)) {
    const numId = Number(id);
    const depth = depths[numId];
    const before = prevDepth[numId] ?? 0;
    meta[numId] = { depth, delta: depth - before };
  }

  return { depths, meta };
}

/**
 * @param {Record<string, unknown>} card
 * @param {number} ms
 */
export function copyArchiveDisplayMergeKey(card, ms) {
  const lead = String(card.channelId ?? card.parsedJson?.copyLeadId ?? "").trim();
  return `${lead}|${copySymbol(card)}|${copySideToken(card)}|${copyActionBucket(card)}|${shanghaiDayKey(ms)}`;
}

/**
 * 同一天同 lead+币+方向+开/平 叠到最早一笔；列表顺序保持原样。
 * @param {Array<Record<string, unknown>>} cards
 */
export function mergeSameDayCopyOpensForDisplay(cards) {
  const list = Array.isArray(cards) ? cards : [];
  const { depths: legDepthByCardId, meta: legMetaByCardId } =
    computeCopyArchiveLegDepthByCardId(list);

  /** @type {Record<number, { extraLegs: number, latestAtMs: number, legIds: number[], legDepth?: number, legDelta?: number }>} */
  const mergeById = {};
  if (list.length < 2) {
    return { items: list, mergeById, folded: 0, legDepthByCardId, legMetaByCardId };
  }

  /** @type {Map<string, Array<{ card: Record<string, unknown>, ms: number, id: number }>>} */
  const byKey = new Map();
  for (const card of list) {
    if (!isCopyArchiveCard(card)) continue;
    const id = Number(card.id);
    const ms = copySignalMs(card);
    if (!Number.isFinite(id) || id <= 0 || !Number.isFinite(ms)) continue;
    const key = copyArchiveDisplayMergeKey(card, ms);
    const rows = byKey.get(key);
    const row = { card, ms, id };
    if (rows) rows.push(row);
    else byKey.set(key, [row]);
  }

  const hideIds = new Set();
  let folded = 0;
  for (const rows of byKey.values()) {
    if (rows.length < 2) continue;
    rows.sort((a, b) => a.ms - b.ms || a.id - b.id);
    const head = rows[0];
    const latest = rows[rows.length - 1];
    const lastMeta = legMetaByCardId[latest.id];
    mergeById[head.id] = {
      extraLegs: rows.length - 1,
      latestAtMs: latest.ms,
      legIds: rows.map((row) => row.id),
      legDepth: lastMeta?.depth,
      legDelta: lastMeta?.delta,
    };
    for (let i = 1; i < rows.length; i++) hideIds.add(rows[i].id);
    folded += rows.length - 1;
  }

  if (!hideIds.size) {
    return { items: list, mergeById, folded: 0, legDepthByCardId, legMetaByCardId };
  }
  return {
    items: list.filter((card) => !hideIds.has(Number(card.id))),
    mergeById,
    folded,
    legDepthByCardId,
    legMetaByCardId,
  };
}

/**
 * 本笔相对上一状态的增减（+1 补仓 / -1 部分平），非「从首笔累计 +N」。
 * @param {{ extraLegs?: number, latestAtMs?: number, legDelta?: number } | null | undefined} mergeMeta
 */
export function formatCopyCardAddOnMarker(mergeMeta) {
  const latest = Number(mergeMeta?.latestAtMs);
  if (!Number.isFinite(latest)) return "";
  const delta = Number(mergeMeta?.legDelta);
  if (Number.isFinite(delta) && delta !== 0) {
    const sign = delta > 0 ? `+${delta}` : String(delta);
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: ARCHIVE_TZ,
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date(latest));
    const pick = (type) => parts.find((part) => part.type === type)?.value ?? "";
    return `（${sign}）${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")}`;
  }
  const extra = Number(mergeMeta?.extraLegs);
  if (Number.isFinite(extra) && extra >= 1) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: ARCHIVE_TZ,
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(new Date(latest));
    const pick = (type) => parts.find((part) => part.type === type)?.value ?? "";
    return `（+${extra}）${pick("month")}-${pick("day")} ${pick("hour")}:${pick("minute")}`;
  }
  return "";
}

/** 倍数旁持仓腿数，如 6.27 (2) */
export function formatCopyArchiveMultipleWithLegDepth(multipleLabel, legDepth) {
  const m = String(multipleLabel ?? "").trim();
  const d = Number(legDepth);
  if (!m) return d > 0 ? `(${d})` : "";
  if (!Number.isFinite(d) || d <= 0) return m;
  return `${m} (${d})`;
}

/**
 * @param {Record<number, { legIds?: number[] }>} mergeById
 * @param {number} id
 */
export function copyStackLegIds(mergeById, id) {
  const legs = mergeById?.[id]?.legIds;
  if (Array.isArray(legs) && legs.length) return legs.map((n) => Number(n)).filter((n) => n > 0);
  return [id];
}