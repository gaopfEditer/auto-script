/**
 * 巨鲸登录失效（API 50008 / WS 4001·4003）后暂停 HTTP 与 WS 重连，
 * 直到 wtoken 指纹变化（真正刷新），避免用失效 token 按原节奏扫列表。
 */
import { createHash } from "node:crypto";

/** @type {{ paused: boolean, reason: string, pausedAt: number, fingerprint: string }} */
const state = {
  paused: false,
  reason: "",
  pausedAt: 0,
  fingerprint: "",
};

/** @param {string} [wtoken] */
export function kolvipTokenFingerprint(wtoken) {
  const s = String(wtoken ?? "").trim();
  if (!s) return "";
  return createHash("sha256").update(s).digest("hex").slice(0, 16);
}

/** @param {string} [reason] @param {string} [fingerprint] */
export function pauseKolvipAuth(reason = "登录已失效", fingerprint = "") {
  state.paused = true;
  state.reason = String(reason || "登录已失效");
  state.pausedAt = Date.now();
  if (fingerprint) state.fingerprint = fingerprint;
}

export function clearKolvipAuthPause() {
  state.paused = false;
  state.reason = "";
  state.pausedAt = 0;
  state.fingerprint = "";
}

export function isKolvipAuthPaused() {
  return state.paused;
}

/**
 * 若已暂停且新 token 指纹与暂停时不同，则解除暂停。
 * @param {string} [fingerprint]
 * @returns {boolean} 是否刚恢复
 */
export function maybeResumeKolvipAuth(fingerprint = "") {
  if (!state.paused) return false;
  const fp = String(fingerprint || "");
  if (fp && state.fingerprint && fp !== state.fingerprint) {
    clearKolvipAuthPause();
    return true;
  }
  if (fp && !state.fingerprint) {
    clearKolvipAuthPause();
    return true;
  }
  return false;
}

/** 一次成功的已鉴权请求说明当前 token 有效，解除暂停。 */
export function noteKolvipAuthSuccess(_fingerprint = "") {
  if (state.paused) clearKolvipAuthPause();
}

export function getKolvipAuthGateStatus() {
  return {
    paused: state.paused,
    reason: state.reason || null,
    pausedAt: state.pausedAt || null,
  };
}
