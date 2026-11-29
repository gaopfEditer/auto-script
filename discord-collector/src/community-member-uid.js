/**
 * 对外展示的会员 UID（8 位大写字母+数字，不含易混字符）。
 */
import { randomBytes } from "node:crypto";

const UID_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** @returns {string} */
export function newMemberUid() {
  const buf = randomBytes(8);
  let out = "";
  for (let i = 0; i < 8; i += 1) {
    out += UID_CHARS[buf[i] % UID_CHARS.length];
  }
  return out;
}

/**
 * @param {string} raw
 * @returns {string}
 */
export function normalizeMemberUidQuery(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 16);
}