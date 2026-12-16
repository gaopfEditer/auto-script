/**
 * 本机对外优先队列兼容服务（与胖猫 msg-relay 协议对齐）：
 *   GET /queue/priority/sources
 *   GET /queue/priority?source=&limit=
 *   POST /queue/priority/push  { cards: operate卡片[] | priority_card[] }
 *   GET /health
 *   WS  /ws/priority?token=
 * 只读文件与 collect:ui，不重启、不接入第二套实盘。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import dotenv from "dotenv";
import { enqueuePriorityCard } from "./priority-queue-client.js";
import {
  DEFAULT_FEED_PORT,
  QUEUE_LIMIT,
  clampQueueLimit,
  memoryLimitForSource,
  defaultPipelineAuditDir,
  defaultPublishLogDir,
  defaultRangePendingPath,
  defaultTradeAuditDir,
  hongKongDay,
  itemsForSource,
  loadFeedItemsFromFiles,
  loadRangePendingItems,
  mapCollectUiCard,
  mapCollectUiMessage,
  mapPipelineAuditRow,
  mapPublishLogRow,
  mapTradeAuditRow,
  KOLVIP_STRATEGY_CHANNELS,
  mergePriorityItems,
  mapOperateCopyTradeCard,
  mapTelegramLiveMessage,
  orderItemMeaningfullyChanged,
  queuePayload,
  readJsonlFile,
  sourcesPayload,
  isCopyFeedSourceId,
  dedupeCopyPriorityItems,
  buildCopyLeadSourceEntries,
  defaultCopyLeadCatalogFromDisk,
  loadBinanceCopySigRankSync,
  COPY_CARDS_API_RANGE,
  COPY_CARDS_POLL_LIMIT,
  leadIdFromOperateCard,
} from "./taskos-live-feed.js";
import { loadOperateCopyCardsFromLocalDb } from "./binance-copy-operate-local.js";
import { shouldAutotradeCopyOperateCard } from "./binance-copy-autotrade.js";
import {
  enrichCopyClosePriorityItemsWithPositionHistory,
  fetchLeadPositionHistory,
} from "./binance-copy-position-history.js";

const __dir = path.dirname(fileURLToPath(import.meta.url));
const COLLECTOR_ROOT = path.resolve(__dir, "..");
const REPO_ROOT = path.resolve(COLLECTOR_ROOT, "..");

dotenv.config({ path: path.join(COLLECTOR_ROOT, ".env") });
dotenv.config({ path: path.join(REPO_ROOT, ".env") });

const SECRET_ENV_KEYS = ["TASKOS_LIVE_FEED_TOKEN", "PRIORITY_QUEUE_SECRET"];

function feedSecret() {
  for (const key of SECRET_ENV_KEYS) {
    const v = String(process.env[key] ?? "").trim();
    if (v) return v;
  }
  return "";
}

function feedPort() {
  const n = Number(process.env.TASKOS_LIVE_FEED_PORT ?? DEFAULT_FEED_PORT);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_FEED_PORT;
}

function collectUiBase() {
  const port = String(process.env.COLLECTOR_UI_PORT ?? "5178").trim() || "5178";
  return `http://127.0.0.1:${port}`;
}

async function forwardCopyAutotradeToCollectUi(rawCards) {
  const batch = (rawCards || []).filter(
    (c) => c && typeof c === "object" && shouldAutotradeCopyOperateCard(c),
  );
  if (!batch.length) return;
  const url = `${collectUiBase()}/api/internal/copy-autotrade`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cards: batch }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} ${text.slice(0, 120)}`);
    }
  } catch (err) {
    throw err;
  }
}

async function forwardCopyCardsArchiveToCollectUi(rawCards) {
  const batch = (rawCards || []).filter((c) => c && typeof c === "object");
  if (!batch.length) return;
  const url = `${collectUiBase()}/api/internal/copy-cards-archive`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cards: batch }),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new Error(`HTTP ${res.status} ${text.slice(0, 120)}`);
    }
  } catch (err) {
    throw err;
  }
}

function operateConsoleBase() {
  const raw = String(process.env.TRADE_SIGNAL_AI_PUBLISH_URL ?? process.env.OPERATE_CONSOLE_URL ?? "http://127.0.0.1:8787").trim();
  return raw.replace(/\/$/, "") || "http://127.0.0.1:8787";
}

function isLoopback(addr) {
  const s = String(addr || "");
  return s === "127.0.0.1" || s === "::1" || s === ":ffff:127.0.0.1" || s.endsWith("127.0.0.1");
}

function tokenFromRequest(req, url) {
  const header = String(req.headers.authorization ?? "").trim();
  const bearer = header.match(/^Bearer\s+(.+)$/i);
  if (bearer) return bearer[1].trim();
  const relay = String(req.headers["x-relay-secret"] ?? "").trim();
  if (relay) return relay;
  return String(url.searchParams.get("token") ?? "").trim();
}

function requestAllowed(req, url, secret) {
  const remote = req.socket && req.socket.remoteAddress;
  if (isLoopback(remote)) return true;
  if (!secret) return false;
  return tokenFromRequest(req, url) === secret;
}

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
  });
  res.end(text);
}

function readRequestBody(req, limitBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (buf) => {
      size += buf.length;
      if (size > limitBytes) {
        reject(new Error("body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** @param {unknown[]} cards operate /api/signals/cards 行或已映射 priority_card */
function mapIncomingPushCards(cards) {
  const out = [];
  for (const raw of cards || []) {
    if (!raw || typeof raw !== "object") continue;
    if (raw.type === "priority_card" && raw.id && raw.source) {
      out.push(raw);
      continue;
    }
    const mapped = mapOperateCopyTradeCard(raw);
    if (mapped) out.push(mapped);
  }
  return out;
}

function capItems(items, limit) {
  const bySource = new Map();
  for (const item of items || []) {
    if (!item || !item.source) continue;
    if (!bySource.has(item.source)) bySource.set(item.source, []);
    bySource.get(item.source).push(item);
  }
  const out = [];
  for (const [source, rows] of bySource) {
    const cap = limit == null || limit === "" || !Number.isFinite(Number(limit)) || Number(limit) <= 0
      ? memoryLimitForSource(source)
      : clampQueueLimit(limit, source);
    out.push(...itemsForSource(rows, source, cap));
  }
  return dedupeCopyPriorityItems(out);
}

function copyCardsQueryUrl(base, extraParams = "") {
  const qs = [
    `limit=${COPY_CARDS_POLL_LIMIT}`,
    "merge=1",
    "source_mode=binance_copy_trading",
    `range=${encodeURIComponent(COPY_CARDS_API_RANGE)}`,
    extraParams,
  ].filter(Boolean).join("&");
  return `${base.replace(/\/$/, "")}/api/signals/cards?${qs}`;
}

/**
 * @param {{
 *   port?: number,
 *   host?: string,
 *   secret?: string,
 *   paths?: Record<string, string>,
 *   collectUiBase?: string,
 *   mirrorRelay?: boolean,
 *   log?: { info?: Function, warn?: Function },
 * }} [opts]
 */
export function createTaskosLiveFeedServer(opts = {}) {
  const log = opts.log || console;
  const secret = String(opts.secret ?? feedSecret()).trim();
  const disableCollect = opts.disableCollectUi === true;
  const paths = {
    pipelineDir: opts.paths?.pipelineDir || defaultPipelineAuditDir(),
    tradeDir: opts.paths?.tradeDir || defaultTradeAuditDir(),
    publishDir: opts.paths?.publishDir || defaultPublishLogDir(),
    pendingPath: opts.paths?.pendingPath || defaultRangePendingPath(),
  };
  let items = [];
  let copyLeadCatalog = defaultCopyLeadCatalogFromDisk();
  /** @type {Set<string>} */
  const knownIds = new Set();
  /** @type {Set<import("ws").WebSocket>} */
  const sockets = new Set();
  let fileOffsets = new Map();
  let closed = false;
  let timer = null;
  let lastWatchDay = "";
  let collectWs = null;
  let collectRetry = null;
  /** @type {Map<string, { at: number, rows: Record<string, unknown>[] }>} */
  const positionHistoryCache = new Map();
  const POSITION_HISTORY_TTL_MS = 5 * 60 * 1000;

  async function loadPositionHistoryCached(portfolioId) {
    const pid = String(portfolioId || "").trim();
    if (!pid) return [];
    const hit = positionHistoryCache.get(pid);
    if (hit && Date.now() - hit.at < POSITION_HISTORY_TTL_MS) return hit.rows;
    const rows = await fetchLeadPositionHistory(pid);
    positionHistoryCache.set(pid, { at: Date.now(), rows });
    return rows;
  }

  function copyClosePositionAvgEnrichEnabled() {
    return String(process.env.COPY_CLOSE_POSITION_AVG_ENRICH ?? "1").trim() !== "0";
  }

  function snapshot() {
    items = capItems(loadFeedItemsFromFiles(paths));
    for (const it of items) if (it.id) knownIds.add(it.id);
    return items;
  }

  async function refreshCopyLeadCatalog() {
    const rank = loadBinanceCopySigRankSync("30") || loadBinanceCopySigRankSync("all");
    const rankRows = Array.isArray(rank?.list) ? rank.list : [];
    if (disableCollect) {
      copyLeadCatalog = buildCopyLeadSourceEntries({ rankRows });
      if (!copyLeadCatalog.length) copyLeadCatalog = defaultCopyLeadCatalogFromDisk();
      return copyLeadCatalog;
    }
    try {
      const base = operateConsoleBase();
      const cfg = await fetchJson(`${base}/api/signals/binance-copy/config`, 12000);
      const leads = Array.isArray(cfg?.config?.leads) ? cfg.config.leads : [];
      const byLead = cfg?.round_trip_summary?.by_lead && typeof cfg.round_trip_summary.by_lead === "object"
        ? cfg.round_trip_summary.by_lead
        : {};
      copyLeadCatalog = buildCopyLeadSourceEntries({ leads, byLead, rankRows });
    } catch (err) {
      log.warn?.(`copy lead catalog: ${err && err.message ? err.message : err}`);
      copyLeadCatalog = defaultCopyLeadCatalogFromDisk();
      if (!copyLeadCatalog.length) copyLeadCatalog = buildCopyLeadSourceEntries({ rankRows });
    }
    if (!copyLeadCatalog.length) copyLeadCatalog = defaultCopyLeadCatalogFromDisk();
    return copyLeadCatalog;
  }

  function ingestMappedCopyCards(mapped, cards) {
    for (const raw of cards || []) {
      const item = mapOperateCopyTradeCard(raw);
      if (item?.id) mapped.set(item.id, item);
    }
  }

  async function fetchOperateCopyCards() {
    const mapped = new Map();
    try {
      ingestMappedCopyCards(mapped, loadOperateCopyCardsFromLocalDb());
    } catch (err) {
      log.warn?.(`copy cards local db: ${err && err.message ? err.message : err}`);
    }
    const base = operateConsoleBase();
    let cards = [];
    try {
      const data = await fetchJson(copyCardsQueryUrl(base), 20000);
      cards = Array.isArray(data?.items)
        ? data.items
        : Array.isArray(data?.cards)
          ? data.cards
          : [];
      ingestMappedCopyCards(mapped, cards);
    } catch {
      /* operate console may be slow; local db already loaded */
    }
    const leadIds = copyLeadCatalog.map((row) => String(row.id || "").trim()).filter(Boolean);
    await Promise.all(leadIds.map(async (leadId) => {
      const already = [...mapped.values()].some((it) => String(it.source || "") === `copy_lead_${leadId}` || String(it.source || "").endsWith(leadId));
      // Skip HTTP if this lead already has a 30d-scale local/global set; still fill empty leads.
      if (already) return;
      if (cards.some((c) => leadIdFromOperateCard(c) === leadId)) return;
      try {
        const perLead = await fetchJson(
          copyCardsQueryUrl(base, `list_id=${encodeURIComponent(`binance:copy:${leadId}`)}`),
          12000,
        );
        const rows = Array.isArray(perLead?.items) ? perLead.items : Array.isArray(perLead?.cards) ? perLead.cards : [];
        ingestMappedCopyCards(mapped, rows);
      } catch {
        /* ignore per-lead */
      }
    }));
    return [...mapped.values()];
  }

  function ingestCopyFeedSnapshot(mapped, { mirror = false } = {}) {
    const deduped = dedupeCopyPriorityItems(mapped || []);
    const prevCopy = items.filter((it) => isCopyFeedSourceId(it?.source));
    // A transient empty operate/DB poll must not wipe the last good copy rows;
    // the next 5s tick would otherwise flash clients empty then refill them.
    if (!deduped.length && prevCopy.length) {
      log.warn?.("copy trade snapshot: skipped empty replace of existing copy rows");
      return [];
    }
    const prevCopyIds = new Set(prevCopy.map((it) => it.id));
    const nextCopyIds = new Set(deduped.map((it) => it.id));
    for (const id of prevCopyIds) {
      if (!nextCopyIds.has(id)) knownIds.delete(id);
    }
    const nonCopy = items.filter((it) => it && !isCopyFeedSourceId(it.source));
    const next = capItems(mergePriorityItems(nonCopy, deduped));
    const fresh = [];
    const changed = [];
    const byId = new Map(items.map((it) => [it.id, it]));
    for (const it of next) {
      if (!it?.id) continue;
      knownIds.add(it.id);
      if (!prevCopyIds.has(it.id) && isCopyFeedSourceId(it.source)) {
        fresh.push(it);
        continue;
      }
      if (prevCopyIds.has(it.id)) {
        const prev = byId.get(it.id);
        if (orderItemMeaningfullyChanged(prev, it)) changed.push(it);
      }
    }
    items = next;
    const outgoing = fresh.concat(changed);
    if (!outgoing.length) return [];
    const payloadLines = outgoing.map((it) => JSON.stringify(it));
    for (const ws of sockets) {
      if (ws.readyState !== 1) continue;
      for (const line of payloadLines) {
        try { ws.send(line); } catch { /* ignore */ }
      }
    }
    if (mirror && opts.mirrorRelay !== false) {
      for (const it of fresh) {
        enqueuePriorityCard(
          { source: it.source, card: it.card, meta: it.meta },
          { log: { info: () => {}, warn: (m) => log.warn?.(m) } },
        ).catch(() => {});
      }
    }
    return outgoing;
  }

  async function snapshotCopyFromOperate() {
    if (disableCollect) return;
    try {
      const mapped = await fetchOperateCopyCards();
      ingestCopyFeedSnapshot(mapped, { mirror: false });
    } catch (err) {
      log.warn?.(`copy trade snapshot: ${err && err.message ? err.message : err}`);
    }
  }

  function publishNew(incoming, { mirror = true } = {}) {
    const fresh = [];
    const changed = [];
    const byId = new Map((items || []).map((it) => [it.id, it]));
    for (const it of incoming || []) {
      if (!it || !it.id) continue;
      if (!knownIds.has(it.id)) {
        knownIds.add(it.id);
        fresh.push(it);
        byId.set(it.id, it);
        continue;
      }
      const prev = byId.get(it.id);
      if (!orderItemMeaningfullyChanged(prev, it)) continue;
      changed.push(it);
      byId.set(it.id, it);
    }
    if (!fresh.length && !changed.length) return [];
    const outgoing = fresh.concat(changed);
    items = capItems(mergePriorityItems(items, outgoing));
    const payloadLines = outgoing.map((it) => JSON.stringify(it));
    for (const ws of sockets) {
      if (ws.readyState !== 1) continue;
      for (const line of payloadLines) {
        try { ws.send(line); } catch { /* ignore */ }
      }
    }
    if (mirror && opts.mirrorRelay !== false) {
      for (const it of fresh) {
        enqueuePriorityCard(
          { source: it.source, card: it.card, meta: it.meta },
          { log: { info: () => {}, warn: (m) => log.warn?.(m) } },
        ).catch(() => {});
      }
    }
    return outgoing;
  }

  function ingestNewLines(filePath, mapFn, lastSize) {
    let st;
    try { st = fs.statSync(filePath); } catch { return lastSize || 0; }
    const start = Math.min(lastSize || 0, st.size);
    if (st.size < start) return 0;
    if (st.size === start) return st.size;
    const buf = Buffer.alloc(st.size - start);
    const fd = fs.openSync(filePath, "r");
    try { fs.readSync(fd, buf, 0, buf.length, start); }
    finally { fs.closeSync(fd); }
    const chunk = buf.toString("utf8");
    const lines = chunk.split(/\n/).filter((l) => l.trim());
    const mapped = [];
    for (const line of lines) {
      try {
        const row = JSON.parse(line);
        const got = mapFn(row);
        if (Array.isArray(got)) mapped.push(...got.filter(Boolean));
        else if (got) mapped.push(got);
      } catch { /* skip */ }
    }
    publishNew(mapped);
    return st.size;
  }

  function watchFile(filePath, mapFn, key) {
    const k = key || filePath;
    try {
      const st = fs.statSync(filePath);
      fileOffsets.set(k, st.size);
    } catch {
      fileOffsets.set(k, 0);
    }
    try {
      return fs.watch(filePath, () => {
        const prev = fileOffsets.get(k) || 0;
        fileOffsets.set(k, ingestNewLines(filePath, mapFn, prev));
      });
    } catch {
      return null;
    }
  }

  const watchers = [];

  function todayFiles() {
    const day = hongKongDay();
    return [
      [path.join(paths.pipelineDir, `${day}.jsonl`), mapPipelineAuditRow],
      [path.join(paths.tradeDir, `${day}.jsonl`), mapTradeAuditRow],
      [path.join(paths.publishDir, `publish_${day}.log`), mapPublishLogRow],
    ];
  }

  function refreshWatches() {
    for (const w of watchers) {
      try { w.close(); } catch { /* ignore */ }
    }
    watchers.length = 0;
    for (const [file, mapFn] of todayFiles()) {
      const w = watchFile(file, mapFn);
      if (w) watchers.push(w);
    }
    const pending = paths.pendingPath;
    try {
      const w = fs.watch(path.dirname(pending), (_ev, name) => {
        if (name && !String(name).includes("range-entry-pending")) return;
        publishNew(loadRangePendingItems(pending));
      });
      watchers.push(w);
    } catch { /* pending dir may not exist yet */ }
  }

  async function fetchJson(url, timeoutMs = 5000) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: ac.signal, headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(t);
    }
  }

  async function pollCollectUi() {
    const base = opts.collectUiBase || collectUiBase();
    const sinceMs = Date.now() - 7 * 24 * 60 * 60 * 1000;
    try {
      const data = await fetchJson(`${base}/api/cards?days=7&limit=400`);
      const cards = Array.isArray(data?.cards) ? data.cards : [];
      const mapped = cards.flatMap((c) => mapCollectUiCard(c));
      publishNew(mapped, { mirror: false });
    } catch { /* collect:ui may be busy */ }
    try {
      const data = await fetchJson(
        `${base}/api/telegram/live/messages?limit=1200&sinceMs=${sinceMs}`,
        12000,
      );
      const messages = Array.isArray(data?.messages) ? data.messages : [];
      publishNew(messages.map(mapTelegramLiveMessage).filter(Boolean), { mirror: false });
    } catch { /* telegram live sqlite may be busy */ }
    try {
      const mapped = await fetchOperateCopyCards();
      ingestCopyFeedSnapshot(mapped, { mirror: false });
    } catch { /* operate console may be down */ }
    const channels = [
      "kolvip-scan-39", "kolvip-scan-13", "kolvip-scan-33",
      "kolvip-scan-31", "kolvip-scan-37", "kolvip-scan-27",
      "1444967575858581545", "1559133861617602630", "1444967547169669160",
      ...KOLVIP_STRATEGY_CHANNELS.flatMap((ch) => ch.channelIds),
    ];
    for (const channelId of channels) {
      try {
        const data = await fetchJson(
          `${base}/api/discord/messages?channelId=${encodeURIComponent(channelId)}&limit=80&order=desc&days=2`,
        );
        const rows = Array.isArray(data?.rows) ? data.rows : [];
        publishNew(rows.map(mapCollectUiMessage).filter(Boolean), { mirror: false });
      } catch { /* ignore per-channel */ }
    }
  }

  function openCollectWs() {
    if (closed) return;
    const base = opts.collectUiBase || collectUiBase();
    let wsUrl;
    try {
      const u = new URL("/ws", base);
      u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
      wsUrl = u.toString();
    } catch { return; }
    import("ws").then(({ default: WS }) => {
      if (closed) return;
      try {
        collectWs = new WS(wsUrl);
      } catch { scheduleCollectRetry(); return; }
      collectWs.on("message", (raw) => {
        let msg;
        try { msg = JSON.parse(String(raw)); } catch { return; }
        if (!msg || typeof msg !== "object") return;
        if (msg.kind === "signal_card_created" && msg.card) {
          publishNew(mapCollectUiCard(msg.card));
        }
        if (msg.kind === "discord_message_batch" && Array.isArray(msg.rows)) {
          publishNew(msg.rows.map(mapCollectUiMessage).filter(Boolean));
        }
        if (msg.kind === "telegram_message" && msg.message) {
          const mapped = mapTelegramLiveMessage(msg.message);
          if (mapped) publishNew([mapped]);
        }
        if (msg.kind === "telegram_live" && msg.message) {
          const mapped = mapTelegramLiveMessage(msg.message);
          if (mapped) publishNew([mapped]);
        }
      });
      collectWs.on("close", () => { collectWs = null; scheduleCollectRetry(); });
      collectWs.on("error", () => { try { collectWs?.close(); } catch { /* ignore */ } });
    }).catch(() => scheduleCollectRetry());
  }

  function scheduleCollectRetry() {
    if (closed || collectRetry) return;
    collectRetry = setTimeout(() => {
      collectRetry = null;
      openCollectWs();
    }, 8000);
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "Authorization, X-Relay-Secret, Content-Type",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      });
      res.end();
      return;
    }
    if (url.pathname === "/health") {
      sendJson(res, 200, {
        ok: true,
        sources: sourcesPayload().sources.length,
        items: items.length,
        port: feedPort(),
      });
      return;
    }
    if (url.pathname === "/queue/priority/push" && req.method === "POST") {
      if (!requestAllowed(req, url, secret)) {
        sendJson(res, 401, { error: "unauthorized" });
        return;
      }
      readRequestBody(req)
        .then((text) => {
          let body;
          try {
            body = text ? JSON.parse(text) : {};
          } catch {
            sendJson(res, 400, { error: "invalid_json" });
            return;
          }
          const list = Array.isArray(body?.cards)
            ? body.cards
            : Array.isArray(body?.items)
              ? body.items
              : body?.card && typeof body.card === "object"
                ? [body.card]
                : [];
          const mapped = mapIncomingPushCards(list);
          const pushed = publishNew(mapped, { mirror: false });
          Promise.all([
            forwardCopyAutotradeToCollectUi(list),
            forwardCopyCardsArchiveToCollectUi(list),
          ])
            .then(() => {
              sendJson(res, 200, {
                ok: true,
                received: list.length,
                mapped: mapped.length,
                emitted: (pushed || []).length,
              });
            })
            .catch((err) => {
              log.warn?.(`copy forward collect:ui: ${err && err.message ? err.message : err}`);
              sendJson(res, 200, {
                ok: true,
                received: list.length,
                mapped: mapped.length,
                emitted: (pushed || []).length,
                collectForwardError: err && err.message ? err.message : String(err),
              });
            });
        })
        .catch((err) => {
          const code = err && err.message === "body_too_large" ? 413 : 500;
          sendJson(res, code, { error: err && err.message ? err.message : "push_failed" });
        });
      return;
    }
    if (!requestAllowed(req, url, secret)) {
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    if (url.pathname === "/queue/priority/sources") {
      sendJson(res, 200, sourcesPayload({ copyLeads: copyLeadCatalog }));
      return;
    }
    if (url.pathname === "/queue/priority") {
      const source = String(url.searchParams.get("source") || "").trim();
      const rawLimit = Number(url.searchParams.get("limit") || QUEUE_LIMIT);
      const limit = clampQueueLimit(rawLimit, source || "");
      const baseItems = source
        ? itemsForSource(items, source, limit)
        : capItems(items, rawLimit);
      if (!copyClosePositionAvgEnrichEnabled()) {
        sendJson(res, 200, source ? queuePayload(items, source, limit) : { items: baseItems });
        return;
      }
      enrichCopyClosePriorityItemsWithPositionHistory(baseItems, {
        loadHistory: loadPositionHistoryCached,
      })
        .then((enriched) => {
          sendJson(res, 200, { items: enriched });
        })
        .catch((err) => {
          log.warn?.(`copy close position avg enrich: ${err && err.message ? err.message : err}`);
          sendJson(res, 200, { items: baseItems });
        });
      return;
    }
    sendJson(res, 404, { error: "not_found" });
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    if (url.pathname !== "/ws/priority") {
      socket.destroy();
      return;
    }
    if (!requestAllowed(req, url, secret)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      sockets.add(ws);
      ws.on("close", () => sockets.delete(ws));
    });
  });

  function start() {
    snapshot();
    lastWatchDay = hongKongDay();
    refreshWatches();
    const host = opts.host || (secret ? "0.0.0.0" : "127.0.0.1");
    const port = opts.port ?? feedPort();
    return new Promise((resolve, reject) => {
      server.listen(port, host, () => {
        refreshCopyLeadCatalog().catch(() => {});
        snapshotCopyFromOperate().catch(() => {});
        setInterval(() => {
          if (!closed) refreshCopyLeadCatalog().catch(() => {});
        }, 60000);
        timer = setInterval(() => {
          try {
            const dayFiles = todayFiles();
            for (const [file, mapFn] of dayFiles) {
              const prev = fileOffsets.get(file);
              if (prev == null) {
                try { fileOffsets.set(file, fs.statSync(file).size); }
                catch { fileOffsets.set(file, 0); }
                watchFile(file, mapFn);
              } else {
                fileOffsets.set(file, ingestNewLines(file, mapFn, prev));
              }
            }
            publishNew(loadRangePendingItems(paths.pendingPath), { mirror: false });
          } catch (err) {
            log.warn?.(`taskos-live-feed tick: ${err && err.message ? err.message : err}`);
          }
          const day = hongKongDay();
          if (day !== lastWatchDay) {
            lastWatchDay = day;
            refreshWatches();
          }
        }, 8000);
        if (!disableCollect) {
          pollCollectUi().catch(() => {});
          setInterval(() => { if (!closed) pollCollectUi().catch(() => {}); }, 20000);
          setInterval(() => { if (!closed) snapshotCopyFromOperate().catch(() => {}); }, 5000);
          openCollectWs();
        }
        const addr = server.address();
        log.info?.(
          `task-os live feed  http://${host === "0.0.0.0" ? "0.0.0.0" : "127.0.0.1"}:${addr.port}/` +
          `  WS ws://127.0.0.1:${addr.port}/ws/priority` +
          (secret ? " (token required for non-local)" : " (localhost only)"),
        );
        resolve(server);
      });
      server.on("error", reject);
    });
  }

  async function close() {
    closed = true;
    if (timer) clearInterval(timer);
    if (collectRetry) clearTimeout(collectRetry);
    for (const w of watchers) {
      try { w.close(); } catch { /* ignore */ }
    }
    try { collectWs?.close(); } catch { /* ignore */ }
    for (const ws of sockets) {
      try { ws.close(); } catch { /* ignore */ }
    }
    await new Promise((resolve) => wss.close(() => resolve()));
    await new Promise((resolve) => server.close(() => resolve()));
  }

  return {
    server,
    start,
    close,
    snapshot,
    publishNew,
    getItems: () => items,
    getCopyLeadCatalog: () => copyLeadCatalog.slice(),
    refreshCopyLeadCatalog,
    ingestCopyFeedSnapshot,
  };
}

async function main() {
  const svc = createTaskosLiveFeedServer();
  await svc.start();
  for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
      svc.close().finally(() => process.exit(0));
    });
  }
}

if (process.argv[1] && path.normalize(fileURLToPath(import.meta.url)) === path.normalize(process.argv[1])) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
