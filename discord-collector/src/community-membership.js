/**
 * 社区鲸享 VIP 有效期判断。
 */

/** @param {Record<string, unknown> | null | undefined} row */
export function isMembershipActive(row) {
  if (!row) return false;
  const plan = String(row.membership_plan ?? row.membershipPlan ?? "").trim();
  if (!plan) return false;
  if (plan === "lifetime") return true;
  const raw = row.membership_expires_at ?? row.membershipExpiresAt;
  if (!raw) return false;
  const t = new Date(String(raw)).getTime();
  return Number.isFinite(t) && t > Date.now();
}

/**
 * @param {string} planId
 * @returns {string | null} ISO
 */
export function membershipExpiresAtForPlan(planId) {
  const id = String(planId || "").trim();
  const now = Date.now();
  const day = 86400000;
  if (id === "monthly") return new Date(now + 30 * day).toISOString();
  if (id === "quarterly") return new Date(now + 90 * day).toISOString();
  if (id === "yearly") return new Date(now + 365 * day).toISOString();
  if (id === "lifetime") return null;
  return null;
}