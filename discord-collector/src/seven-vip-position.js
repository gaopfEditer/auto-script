/**
 * Seven VIP — WEEX 持仓/挂单读取（专用账户）。
 */
import { normalizeHumanSymbol } from "./card-fields.js";
import { isShortDirection } from "./card-direction.js";

/** @typedef {{ ok: true; size: number } | { ok: false; size: 0; error?: string }} WeexHoldSizeResult */

/** @param {unknown} raw */
function unwrapPositionRows(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    const o = /** @type {Record<string, unknown>} */ (raw);
    if (Array.isArray(o.data)) return o.data;
    if (Array.isArray(o.list)) return o.list;
    if ("symbol" in o) return [o];
  }
  return [];
}

/**
 * @param {unknown} posResp
 * @param {string} symbol
 * @param {Set<string>} sideAlts
 */
function readSizeFromResponse(posResp, symbol, sideAlts) {
  for (const row of unwrapPositionRows(posResp)) {
    if (!row || typeof row !== "object") continue;
    const r = /** @type {Record<string, unknown>} */ (row);
    if (String(r.symbol ?? "").toUpperCase() !== symbol) continue;
    const hs = String(r.holdSide ?? r.positionSide ?? r.side ?? "").toLowerCase();
    if (
      hs &&
      !sideAlts.has(hs) &&
      !(sideAlts.has("long") && hs === "buy") &&
      !(sideAlts.has("short") && hs === "sell")
    ) {
      continue;
    }
    const total = Number(r.positionAmt ?? r.holdVol ?? r.size ?? r.quantity ?? r.total ?? 0);
    return Math.abs(total);
  }
  return 0;
}

/**
 * @param {ReturnType<typeof import("./weex-api.js").createWeexClient>} client
 * @param {{ symbol: string; direction: string }} p
 * @returns {Promise<WeexHoldSizeResult>}
 */
export async function readWeexHoldSizeResult(client, p) {
  const symbol = normalizeHumanSymbol(p.symbol).toUpperCase();
  const wantShort = isShortDirection(p.direction);
  const sideAlts = wantShort ? new Set(["short", "sell"]) : new Set(["long", "buy"]);
  let lastErr = "";
  try {
    const n = readSizeFromResponse(await client.getPositionList({ symbol }), symbol, sideAlts);
    if (n > 0) return { ok: true, size: n };
  } catch (e) {
    lastErr = String(/** @type {Error} */ (e).message ?? e);
  }
  try {
    const n = readSizeFromResponse(await client.getPositionList({}), symbol, sideAlts);
    return { ok: true, size: n };
  } catch (e) {
    return { ok: false, size: 0, error: lastErr || String(/** @type {Error} */ (e).message ?? e) };
  }
}

/**
 * @param {ReturnType<typeof import("./weex-api.js").createWeexClient>} client
 * @param {{ symbol: string; direction: string }} p
 */
export async function readWeexHoldSize(client, p) {
  const r = await readWeexHoldSizeResult(client, p);
  return r.ok ? r.size : 0;
}

/** @param {Record<string, unknown>} row */
function normalizeAlgoStatus(row) {
  const st = String(row.algoStatus ?? row.status ?? "").toUpperCase();
  if (st.includes("FILL")) return "FILLED";
  if (st.includes("CANCEL")) return "CANCELED";
  if (st.includes("UNTRIGGER") || st.includes("NEW") || st.includes("PENDING")) return "OPEN";
  return st || "UNKNOWN";
}

/**
 * @param {ReturnType<typeof import("./weex-api.js").createWeexClient>} client
 * @param {import("./seven-vip-engine.js").SevenVipCycle} cycle
 */
export async function readSevenVipAlgoSnap(client, cycle) {
  const symbol = normalizeHumanSymbol(cycle.symbol).toUpperCase();
  const ids = cycle.exchangeOrders ?? {};
  /** @type {Map<string, string>} */
  const byId = new Map();
  try {
    const rows = unwrapPositionRows(await client.getOpenAlgoOrders({ symbol }));
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const r = /** @type {Record<string, unknown>} */ (row);
      const oid = String(r.orderId ?? r.algoId ?? "");
      if (oid) byId.set(oid, normalizeAlgoStatus(r));
    }
  } catch {
    return { tp1: "UNKNOWN", tp2: "UNKNOWN", sl: "UNKNOWN" };
  }
  /** @param {string|null|undefined} id */
  const lookup = (id) => {
    if (!id) return "ABSENT";
    const hit = byId.get(String(id));
    return hit ?? "ABSENT";
  };
  return {
    tp1: lookup(ids.tp1OrderId),
    tp2: lookup(ids.tp2OrderId),
    sl: lookup(ids.slOrderId),
  };
}

/**
 * @param {ReturnType<typeof import("./weex-api.js").createWeexClient>} client
 * @param {string|number|null|undefined} orderId
 */
export async function isWeexLimitOrderOpen(client, orderId) {
  if (orderId == null || orderId === "") return false;
  try {
    const raw = await client.getOrder({ orderId: String(orderId) });
    const row = Array.isArray(raw) ? raw[0] : raw;
    if (!row || typeof row !== "object") return false;
    const st = String(/** @type {Record<string, unknown>} */ (row).status ?? "").toUpperCase();
    return ["NEW", "PARTIALLY_FILLED", "PENDING", "OPEN"].some((s) => st.includes(s) || st === s);
  } catch {
    return false;
  }
}