import { getCommunityToken } from "./communityApi.js";

export const GUEST_TRIAL_LS_KEY = "discord-collector.guestTrialStart.v1";
const MEMBER_STATE_KEY = "discord-collector.membership.v1";

function localMemberPreviewOn() {
  if (typeof localStorage === "undefined") return true;
  try {
    const raw = localStorage.getItem(MEMBER_STATE_KEY);
    // 无本地状态时默认会员预览；服务端仅在 loopback 或 COMMUNITY_TRUST_MEMBER_PREVIEW 时信任该头
    if (!raw) return true;
    const st = JSON.parse(raw);
    return st && st.isMember !== false;
  } catch {
    return true;
  }
}

/** 首次访问时写入体验期起点（毫秒） */
export function ensureGuestTrialStartMs() {
  if (typeof localStorage === "undefined") return 0;
  try {
    const raw = localStorage.getItem(GUEST_TRIAL_LS_KEY);
    if (raw) {
      const n = Number(raw);
      if (Number.isFinite(n) && n > 0) return n;
    }
    const now = Date.now();
    localStorage.setItem(GUEST_TRIAL_LS_KEY, String(now));
    return now;
  } catch {
    return 0;
  }
}

/** @returns {Record<string, string>} */
export function contentAccessRequestHeaders(extra = {}) {
  /** @type {Record<string, string>} */
  const headers = { ...extra };
  const token = getCommunityToken();
  if (token) headers["X-Community-Token"] = token;
  const trialStart = ensureGuestTrialStartMs();
  if (trialStart) headers["X-Guest-Trial-Start"] = String(trialStart);
  if (localMemberPreviewOn()) headers["X-Member-Preview"] = "1";
  return headers;
}