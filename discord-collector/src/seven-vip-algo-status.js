/**
 * Seven VIP — WEEX 条件单状态（禁止把「不在 open 列表」当成 FILLED）。
 */

/** @param {unknown} raw */
export function unwrapAlgoRows(raw) {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === "object") {
    const o = /** @type {Record<string, unknown>} */ (raw);
    if (Array.isArray(o.orders)) return o.orders;
    if (Array.isArray(o.data)) return o.data;
    if (Array.isArray(o.list)) return o.list;
  }
  return [];
}

/** @param {Record<string, unknown>} row */
export function normalizeAlgoStatus(row) {
  const st = String(row.algoStatus ?? row.status ?? "").toUpperCase();
  if (st.includes("FILL")) return "FILLED";
  if (st.includes("CANCEL")) return "CANCELED";
  if (st.includes("UNTRIGGER") || st.includes("NEW") || st.includes("PENDING") || st.includes("TRIGGER")) {
    if (st.includes("FILL")) return "FILLED";
    return "OPEN";
  }
  return st ? "UNKNOWN" : "UNKNOWN";
}

/** @param {unknown} row @param {string} orderId */
export function rowMatchesAlgoId(row, orderId) {
  if (!row || typeof row !== "object") return false;
  const r = /** @type {Record<string, unknown>} */ (row);
  const id = String(orderId);
  return (
    id === String(r.orderId ?? "") ||
    id === String(r.algoId ?? "") ||
    id === String(r.clientAlgoId ?? "")
  );
}

/**
 * @param {ReturnType<typeof import("./weex-api.js").createWeexClient>} client
 * @param {{ symbol: string; orderId?: string|null }} p
 * @returns {Promise<"OPEN"|"FILLED"|"CANCELED"|"UNKNOWN"|"NOT_SET">}
 */
export async function resolveAlgoOrderStatus(client, p) {
  const orderId = p.orderId != null && p.orderId !== "" ? String(p.orderId) : "";
  if (!orderId) return "NOT_SET";
  const symbol = String(p.symbol).toUpperCase();

  try {
    for (const row of unwrapAlgoRows(await client.getOpenAlgoOrders({ symbol }))) {
      if (!row || typeof row !== "object") continue;
      if (rowMatchesAlgoId(row, orderId)) {
        const st = normalizeAlgoStatus(/** @type {Record<string, unknown>} */ (row));
        return st === "UNKNOWN" ? "OPEN" : st;
      }
    }
  } catch {
    /* try history */
  }

  try {
    for (const row of unwrapAlgoRows(await client.getAllAlgoOrders({ symbol, limit: 200 }))) {
      if (!row || typeof row !== "object") continue;
      if (rowMatchesAlgoId(row, orderId)) {
        return normalizeAlgoStatus(/** @type {Record<string, unknown>} */ (row));
      }
    }
  } catch {
    return "UNKNOWN";
  }

  return "UNKNOWN";
}