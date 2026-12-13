/**
 * Seven VIP — WEEX 持仓/挂单读取（专用账户）。
 */
import { normalizeHumanSymbol } from "./card-fields.js";
import { isShortDirection } from "./card-direction.js";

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
 * @param {ReturnType<typeof import("./weex-api.js").createWeexClient>} client
 * @param {{ symbol: string; direction: string }} p
 */
export async function readWeexHoldSize(client, p) {
  const symbol = normalizeHumanSymbol(p.symbol).toUpperCase();
  const wantShort = isShortDirection(p.direction);
  const sideAlts = wantShort ? new Set(["short", "sell"]) : new Set(["long", "buy"]);

  /** @param {unknown} posResp */
  const read = (posResp) => {
    for (const row of unwrapPositionRows(posResp)) {
      if (!row || typeof row !== "object") continue;
      const r = /** @type {Record<string, unknown>} */ (row);
      if (String(r.symbol ?? "").toUpperCase() !== symbol) continue;
      const hs = String(r.holdSide ?? r.positionSide ?? r.side ?? "").toLowerCase();
      if (hs && !sideAlts.has(hs) && !(sideAlts.has("long") && hs === "buy") && !(sideAlts.has("short") && hs === "sell")) {
        continue;
      }
      const total = Number(r.positionAmt ?? r.holdVol ?? r.size ?? r.quantity ?? r.total ?? 0);
      return Math.abs(total);
    }
    return 0;
  };

  try {
    const n = read(await client.getPositionList({ symbol }));
    if (n > 0) return n;
  } catch {
    /* fallback all */
  }
  try {
    return read(await client.getPositionList({}));
  } catch {
    return 0;
  }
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