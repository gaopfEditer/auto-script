/**
 * Local：整点背离信号看板 API。
 */

/**
 * @param {{ limit?: number; symbol?: string; interval?: string; pushed?: string; lifecycle?: string }} [query]
 */
export async function fetchHourlyDivergenceSignals(query = {}) {
  const params = new URLSearchParams();
  if (query.limit) params.set("limit", String(query.limit));
  if (query.symbol) params.set("symbol", query.symbol);
  if (query.interval) params.set("interval", query.interval);
  if (query.pushed != null && query.pushed !== "") params.set("pushed", String(query.pushed));
  if (query.lifecycle) params.set("lifecycle", query.lifecycle);
  const qs = params.toString();
  const res = await fetch(`/api/local/hourly-divergence-signals${qs ? `?${qs}` : ""}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

/**
 * @param {string} key
 * @param {{ note?: string | null; screenshot_path?: string | null; pushed?: boolean }} patch
 */
export async function patchHourlyDivergenceSignal(key, patch) {
  const res = await fetch(`/api/local/hourly-divergence-signals/${encodeURIComponent(key)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data.signal;
}

/**
 * @param {string} key
 */
export async function deleteHourlyDivergenceSignal(key) {
  const res = await fetch(`/api/local/hourly-divergence-signals/${encodeURIComponent(key)}`, {
    method: "DELETE",
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}