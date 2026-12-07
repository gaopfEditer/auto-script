/**
 * 币安带单未平仓浮动盈亏：每 30 分钟快照（Binance 标记价，只读）。
 * 写入 data/binance-copy-sig/pnl-snapshots/。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { config } from "./config.js";
import { createLogger } from "./logger.js";
import {
  enrichCopyCardsOpenSnapshots,
  isCopySettlementOpen,
  resolveCopyOpenMarkInputs,
} from "./binance-copy-open-snapshot.js";
import { loadOperateCopyCardsFromLocalDb } from "./binance-copy-operate-local.js";
import { BINANCE_COPY_SIG_DATA_DIR } from "./binance-copy-sig-store.js";
import { copyCardRowId, copyCardTradeAnchorMs } from "./binance-copy-sig-range.js";
import { resolveCopyTradeSymbol } from "./binance-copy-trade-symbol.js";
import { cardToHistoryRow } from "./binance-copy-sig-sync.js";

const log = createLogger("binance-copy-pnl-snapshot");
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const COPY_PNL_SNAPSHOT_DIR = path.join(BINANCE_COPY_SIG_DATA_DIR, "pnl-snapshots");
const INDEX_PATH = path.join(COPY_PNL_SNAPSHOT_DIR, "index.json");

async function ensureDir() {
  await fs.mkdir(COPY_PNL_SNAPSHOT_DIR, { recursive: true });
}

/**
 * 快照只保留每个带单员·币种·方向最新一笔未平，避免历史未标记平仓的卡片累加成百上千条。
 * @param {unknown[]} openCards
 */
export function dedupeCopyOpenCardsForSnapshot(openCards) {
  /** @type {Map<string, Record<string, unknown>>} */
  const byKey = new Map();
  for (const card of openCards || []) {
    if (!card || typeof card !== "object") continue;
    const c = /** @type {Record<string, unknown>} */ (card);
    const name = String(c.author || "").trim() || "–";
    const sym = resolveCopyTradeSymbol(c).symbol.trim().toUpperCase() || "–";
    const row = cardToHistoryRow(c);
    const side = String(row.side ?? "").trim() || "–";
    const key = `${name}|${sym}|${side}`;
    const ms = copyCardTradeAnchorMs(c);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, c);
      continue;
    }
    const prevMs = copyCardTradeAnchorMs(prev);
    if (Number.isFinite(ms) && (!Number.isFinite(prevMs) || ms >= prevMs)) {
      byKey.set(key, c);
    }
  }
  return [...byKey.values()];
}

/**
 * @param {unknown[]} openCards
 * @param {Record<string, unknown>} overlays
 */
export function buildCopyPnlSnapshotPayload(openCards, overlays, snapshotAtMs = Date.now()) {
  const at = new Date(snapshotAtMs).toISOString();
  /** @type {Map<string, { name: string, rows: Array<Record<string, unknown>>, total_pnl_pct: number, count: number }>} */
  const byLead = new Map();

  for (const card of openCards || []) {
    if (!isCopySettlementOpen(card)) continue;
    const name = String(card?.author || "").trim() || "–";
    const row = cardToHistoryRow(card, overlays[copyCardRowId(card)] ?? null);
    const inputs = resolveCopyOpenMarkInputs(card);
    /** @type {Record<string, unknown>} */
    const snapRow = {
      id: row.id,
      coin: row.coin,
      symbol: row.symbol,
      side: row.side,
      entry_px: row.entry_px ?? inputs?.entry ?? null,
      mark_price: overlays[row.id]?.mark_price ?? row.mark_price ?? null,
      pnl_pct: row.pnl_pct ?? overlays[row.id]?.pnl_pct ?? null,
      open_time: row.open_time,
    };
    let bucket = byLead.get(name);
    if (!bucket) {
      bucket = { name, rows: [], total_pnl_pct: 0, count: 0 };
      byLead.set(name, bucket);
    }
    bucket.rows.push(snapRow);
    const pnl = Number(snapRow.pnl_pct);
    if (Number.isFinite(pnl)) bucket.total_pnl_pct += pnl;
    bucket.count += 1;
  }

  const leads = [...byLead.values()].map((b) => ({
    name: b.name,
    open_count: b.count,
    total_unrealized_pnl_pct: Math.round(b.total_pnl_pct * 100) / 100,
    rows: b.rows,
  }));

  return {
    snapshot_at: at,
    timezone: "Asia/Shanghai",
    lead_count: leads.length,
    open_rows: leads.reduce((s, l) => s + (l.open_count || 0), 0),
    leads,
  };
}

/**
 * @param {Record<string, unknown>} payload
 */
export async function persistCopyPnlSnapshot(payload) {
  await ensureDir();
  const stamp = String(payload.snapshot_at || new Date().toISOString())
    .replace(/[:.]/g, "-")
    .slice(0, 19);
  const file = path.join(COPY_PNL_SNAPSHOT_DIR, `${stamp}.json`);
  await fs.writeFile(file, `${JSON.stringify(payload, null, 2)}\n`, "utf8");

  let index = { snapshots: /** @type {Array<{ at: string, file: string }>} */ ([]) };
  try {
    const raw = await fs.readFile(INDEX_PATH, "utf8");
    index = JSON.parse(raw);
  } catch {
    /* new */
  }
  const entry = { at: String(payload.snapshot_at), file: path.basename(file) };
  index.snapshots = [entry, ...(Array.isArray(index.snapshots) ? index.snapshots : [])].slice(0, 96);
  await fs.writeFile(INDEX_PATH, `${JSON.stringify(index, null, 2)}\n`, "utf8");
  return { file, index: index.snapshots.length };
}

/**
 * @param {string} leadName
 * @param {number} [limit]
 */
export async function loadCopyPnlSnapshotHistoryForLead(leadName, limit = 6) {
  const name = String(leadName || "").trim();
  if (!name) return { latest: null, history: [] };
  await ensureDir();
  let index = { snapshots: [] };
  try {
    index = JSON.parse(await fs.readFile(INDEX_PATH, "utf8"));
  } catch {
    return { latest: null, history: [] };
  }
  const files = (Array.isArray(index.snapshots) ? index.snapshots : []).slice(0, limit * 2);
  /** @type {Array<Record<string, unknown>>} */
  const history = [];
  let latest = null;
  for (const ent of files) {
    try {
      const raw = await fs.readFile(path.join(COPY_PNL_SNAPSHOT_DIR, ent.file), "utf8");
      const j = JSON.parse(raw);
      const lead = (Array.isArray(j.leads) ? j.leads : []).find((l) => String(l.name) === name);
      if (!lead) continue;
      /** @type {Record<string, unknown>} */
      const item = {
        snapshot_at: j.snapshot_at,
        total_unrealized_pnl_pct: lead.total_unrealized_pnl_pct,
        open_count: lead.open_count,
        rows: lead.rows,
      };
      if (!latest) latest = item;
      history.push(item);
      if (history.length >= limit) break;
    } catch {
      /* skip corrupt */
    }
  }
  return { latest, history };
}

async function fetchOperateCardsJson(base, path, timeoutMs = 20000) {
  const url = `${String(base).replace(/\/$/, "")}${path}`;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      headers: { Accept: "application/json", "User-Agent": "auto-script-binance-copy-pnl/1" },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

export async function runCopyPnlSnapshotTick() {
  const base = String(config.operateConsoleBaseUrl || "http://127.0.0.1:8787").replace(/\/$/, "");
  /** @type {unknown[]} */
  let cards = loadOperateCopyCardsFromLocalDb();
  try {
    const data = await fetchOperateCardsJson(
      base,
      `/api/signals/cards?limit=2000&merge=1&source_mode=binance_copy_trading&range=last_90d`,
      25000,
    );
    const items = Array.isArray(data?.items) ? data.items : [];
    cards = [...items, ...cards];
  } catch (e) {
    log.warn(`快照拉取 Operate 失败，仅本地库: ${/** @type {Error} */ (e).message}`);
  }
  const openCards = dedupeCopyOpenCardsForSnapshot(cards.filter((c) => isCopySettlementOpen(c)));
  const snap = await enrichCopyCardsOpenSnapshots(openCards, {});
  const payload = buildCopyPnlSnapshotPayload(openCards, snap.overlays);
  const saved = await persistCopyPnlSnapshot(payload);
  log.info(
    `带单浮动盈亏快照 · ${payload.lead_count} 位 · ${payload.open_rows} 笔未平 → ${saved.file}`,
  );
  return { ok: true, ...payload, ...saved };
}

/**
 * @param {number} intervalMs
 */
export function startBinanceCopyPnlSnapshotJob(intervalMs) {
  const ms = Math.max(60_000, Number(intervalMs) || 0);
  if (!ms) return () => {};
  let busy = false;
  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await runCopyPnlSnapshotTick();
    } catch (e) {
      log.warn(`快照任务失败: ${/** @type {Error} */ (e).message}`);
    } finally {
      busy = false;
    }
  };
  const t = setInterval(() => void tick(), ms);
  void tick();
  return () => clearInterval(t);
}