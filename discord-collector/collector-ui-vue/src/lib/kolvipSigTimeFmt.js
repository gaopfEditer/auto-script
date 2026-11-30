const TZ = "Asia/Shanghai";

/**
 * @param {unknown} raw
 * @returns {number}
 */
export function parseKolvipSigTimeMs(raw) {
  if (raw == null || raw === "") return NaN;
  const s = String(raw).trim();
  if (!s) return NaN;
  if (/^\d{10,13}$/.test(s)) {
    let ms = Number(s);
    if (ms > 0 && ms < 1e12) ms *= 1000;
    return ms;
  }
  const n = Number(s);
  if (Number.isFinite(n) && /^-?\d+(\.\d+)?$/.test(s)) {
    let ms = n;
    if (ms > 0 && ms < 1e12) ms *= 1000;
    return ms;
  }
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) ? parsed : NaN;
}

/**
 * @param {number} ms
 * @returns {string}
 */
export function formatKolvipSigTimeMs(ms) {
  if (!Number.isFinite(ms)) return "–";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "–";
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(d);
  const get = (type) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

/**
 * @param {unknown[]} fields
 * @returns {{ ms: number, raw: string }}
 */
function firstParsedTime(...fields) {
  for (const f of fields) {
    if (f == null || f === "") continue;
    const ms = parseKolvipSigTimeMs(f);
    if (Number.isFinite(ms)) {
      return { ms, raw: String(f).trim() };
    }
  }
  return { ms: NaN, raw: "" };
}

/**
 * @param {{ ms: number, raw: string }} parsed
 * @returns {{ display: string, title: string }}
 */
function toDisplayTitle(parsed) {
  if (!Number.isFinite(parsed.ms)) {
    return { display: "–", title: "" };
  }
  const display = formatKolvipSigTimeMs(parsed.ms);
  const title =
    parsed.raw && /[Tt]/.test(parsed.raw)
      ? parsed.raw
      : new Date(parsed.ms).toISOString();
  return { display, title };
}

/** @param {Record<string, unknown>|null|undefined} row */
export function formatKolvipSigOpenTime(row) {
  const parsed = firstParsedTime(
    row?.entry_time,
    row?.entryTime,
    row?.at,
    row?.call_time,
    row?.open_time,
  );
  return toDisplayTitle(parsed);
}

/** @param {Record<string, unknown>|null|undefined} row */
export function formatKolvipSigCloseTime(row) {
  const raw = row?.close_time;
  if (raw == null || raw === "") {
    return { display: "–", title: "" };
  }
  return toDisplayTitle(firstParsedTime(raw));
}