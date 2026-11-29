/**
 * Telegram Login Widget 回调校验（Bot Token + HMAC-SHA256）。
 * @see https://core.telegram.org/widgets/login#checking-authorization
 */
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const MAX_AUTH_AGE_SEC = 86400;

/**
 * @param {Record<string, unknown>} payload Widget 回调字段（含 hash）
 * @param {string} botToken
 */
export function verifyTelegramLoginPayload(payload, botToken) {
  const token = String(botToken ?? "").trim();
  if (!token) return false;
  const hash = String(payload.hash ?? "").trim();
  if (!/^[a-f0-9]{64}$/i.test(hash)) return false;

  /** @type {Record<string, string>} */
  const pairs = {};
  for (const [key, val] of Object.entries(payload)) {
    if (key === "hash") continue;
    if (val === undefined || val === null || val === "") continue;
    pairs[key] = String(val);
  }
  const dataCheckString = Object.keys(pairs)
    .sort()
    .map((k) => `${k}=${pairs[k]}`)
    .join("\n");

  const secretKey = createHash("sha256").update(token).digest();
  const expected = createHmac("sha256", secretKey).update(dataCheckString).digest();
  const got = Buffer.from(hash, "hex");
  if (got.length !== expected.length) return false;
  if (!timingSafeEqual(got, expected)) return false;

  const authDate = Number(payload.auth_date);
  if (!Number.isFinite(authDate) || authDate <= 0) return false;
  const age = Date.now() / 1000 - authDate;
  if (age < -120 || age > MAX_AUTH_AGE_SEC) return false;

  return true;
}

/**
 * @param {Record<string, unknown>} payload
 * @returns {{
 *   id: string,
 *   firstName: string,
 *   lastName: string,
 *   username: string,
 *   photoUrl: string,
 * } | null}
 */
export function parseTelegramLoginProfile(payload) {
  const id = String(payload.id ?? "").trim();
  if (!/^\d+$/.test(id)) return null;
  const firstName = String(payload.first_name ?? "").trim().slice(0, 64);
  const lastName = String(payload.last_name ?? "").trim().slice(0, 64);
  const username = String(payload.username ?? "")
    .replace(/^@/, "")
    .trim()
    .slice(0, 32);
  const photoUrl = String(payload.photo_url ?? "").trim().slice(0, 512);
  if (!firstName && !username) return null;
  return { id, firstName, lastName, username, photoUrl };
}

/** 从 TG 资料生成候选 handle */
export function handleFromTelegram(id, username) {
  const u = String(username || "")
    .replace(/[^a-z0-9_]/gi, "")
    .toLowerCase()
    .slice(0, 20);
  if (u) return u;
  return `tg${String(id).slice(0, 16)}`;
}