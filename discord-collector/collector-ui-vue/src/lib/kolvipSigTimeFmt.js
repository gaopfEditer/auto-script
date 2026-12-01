const TZ = "Asia/Shanghai";
const MS_HOUR = 3_600_000;
const MS_DAY = 86_400_000;

/**
 * @param {number} ms
 */
export function shanghaiYmdFromMs(ms) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * Operate 墙钟 `MM-DD, HH:mm:ss` / `MM-DD HH:mm:ss`（上海 +8）。
 * @param {string} s
 * @param {number} nowMs
 * @param {number} [refMs] 参考时间（如同批开仓），用于敲定年份
 */
export function parseCopyTradeTimeLabelMs(s, nowMs = Date.now(), refMs = NaN) {
  const m = String(s ?? "")
    .trim()
    .match(/^(\d{1,2})-(\d{1,2})\s*,?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return NaN;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return NaN;
  let year = Number.isFinite(refMs)
    ? Number(shanghaiYmdFromMs(refMs).slice(0, 4))
    : Number(shanghaiYmdFromMs(nowMs).slice(0, 4));
  const pad = (n) => String(n).padStart(2, "0");
  const sec = m[5] != null ? m[5] : "00";
  let iso = `${year}-${pad(month)}-${pad(day)}T${pad(Number(m[3]))}:${m[4]}:${sec}+08:00`;
  let ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return NaN;
  if (ms > nowMs + 2 * MS_DAY) {
    year -= 1;
    iso = `${year}-${pad(month)}-${pad(day)}T${pad(Number(m[3]))}:${m[4]}:${sec}+08:00`;
    ms = Date.parse(iso);
  }
  if (Number.isFinite(refMs) && ms + MS_DAY < refMs - MS_HOUR) {
    year += 1;
    iso = `${year}-${pad(month)}-${pad(day)}T${pad(Number(m[3]))}:${m[4]}:${sec}+08:00`;
    ms = Date.parse(iso);
  }
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * @param {unknown} raw
 * @param {{ nowMs?: number, refMs?: number }} [opts]
 * @returns {number}
 */
export function parseKolvipSigTimeMs(raw, opts = {}) {
  const nowMs = Number(opts.nowMs) > 0 ? Number(opts.nowMs) : Date.now();
  const refMs = Number(opts.refMs);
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
  const labelMs = parseCopyTradeTimeLabelMs(s, nowMs, refMs);
  if (Number.isFinite(labelMs)) return labelMs;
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
 * @param {{ nowMs?: number, refMs?: number }} [opts]
 * @returns {{ ms: number, raw: string }}
 */
function firstParsedTime(fields, opts = {}) {
  for (const f of fields) {
    if (f == null || f === "") continue;
    const ms = parseKolvipSigTimeMs(f, opts);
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
    [row?.entry_time, row?.entryTime, row?.at, row?.call_time, row?.open_time],
    {},
  );
  return toDisplayTitle(parsed);
}

/** @param {Record<string, unknown>|null|undefined} row */
export function formatKolvipSigCloseTime(row) {
  const raw = row?.close_time;
  if (raw == null || raw === "") {
    return { display: "–", title: "" };
  }
  const openParsed = firstParsedTime([row?.open_time, row?.entry_time, row?.at], {});
  const parsed = firstParsedTime([raw], {
    refMs: openParsed.ms,
  });
  return toDisplayTitle(parsed);
}