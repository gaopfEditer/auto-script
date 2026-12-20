import { ref, shallowRef } from "vue";
import {
  fetchCommunityAuthConfig,
  fetchCommunityMe,
  getCommunityToken,
  loginCommunityWithEmail,
  loginCommunityWithGoogle,
  loginCommunityWithTelegram,
  logoutCommunity,
  registerCommunityWithEmail,
  requestCommunityPasswordResetCode,
  resetCommunityPasswordWithCode,
} from "../lib/communityApi.js";

/** @type {import("vue").ShallowRef<Record<string, unknown> | null>} */
const me = shallowRef(null);
const authReady = ref(false);
/** @type {import("vue").Ref<{ googleEnabled: boolean, googleClientId: string, telegramEnabled: boolean, telegramBotUsername: string, requireGoogleMail: boolean }>} */
const authCfg = ref({
  googleEnabled: false,
  googleClientId: "",
  telegramEnabled: false,
  telegramBotUsername: "",
  requireGoogleMail: false,
  passwordResetEnabled: false,
  passwordResetCodeTtlMin: 15,
  passwordResetResendSec: 60,
});
let hydratePromise = null;

export function useCommunitySession() {
  async function loadAuthConfig() {
    try {
      authCfg.value = await fetchCommunityAuthConfig();
    } catch {
      authCfg.value = {
        googleEnabled: false,
        googleClientId: "",
        telegramEnabled: false,
        telegramBotUsername: "",
        requireGoogleMail: false,
        passwordResetEnabled: false,
        passwordResetCodeTtlMin: 15,
        passwordResetResendSec: 60,
      };
    }
    authReady.value = true;
    return authCfg.value;
  }

  async function refreshMe() {
    if (!getCommunityToken()) {
      me.value = null;
      return null;
    }
    try {
      const data = await fetchCommunityMe();
      me.value = data.member ?? null;
      return me.value;
    } catch {
      logoutCommunity();
      me.value = null;
      return null;
    }
  }

  function ensureSession() {
    if (hydratePromise) return hydratePromise;
    hydratePromise = (async () => {
      await loadAuthConfig();
      await refreshMe();
    })();
    return hydratePromise;
  }

  /**
   * @param {{ email: string, password: string, displayName?: string }} body
   */
  async function loginWithEmail(body) {
    const data = await loginCommunityWithEmail(body);
    me.value = data.member ?? null;
    await refreshMe();
    return data;
  }

  /**
   * @param {{ email: string, password: string, displayName?: string }} body
   */
  async function registerWithEmail(body) {
    const data = await registerCommunityWithEmail(body);
    me.value = data.member ?? null;
    await refreshMe();
    return data;
  }

  /**
   * @param {string} idToken
   */
  async function loginWithGoogle(idToken) {
    const data = await loginCommunityWithGoogle(idToken);
    me.value = data.member ?? null;
    await refreshMe();
    return data;
  }

  /** @param {Record<string, unknown>} widgetUser */
  async function loginWithTelegram(widgetUser) {
    const data = await loginCommunityWithTelegram(widgetUser);
    me.value = data.member ?? null;
    await refreshMe();
    return data;
  }

  function logout() {
    logoutCommunity();
    me.value = null;
  }

  /** @param {{ email: string }} body */
  function requestPasswordResetCode(body) {
    return requestCommunityPasswordResetCode(body);
  }

  /** @param {{ email: string, code: string, password: string }} body */
  async function resetPasswordWithCode(body) {
    const data = await resetCommunityPasswordWithCode(body);
    me.value = data.member ?? null;
    await refreshMe();
    return data;
  }

  return {
    me,
    authCfg,
    authReady,
    loadAuthConfig,
    refreshMe,
    ensureSession,
    loginWithEmail,
    registerWithEmail,
    loginWithGoogle,
    loginWithTelegram,
    requestPasswordResetCode,
    resetPasswordWithCode,
    logout,
    isLoggedIn: () => Boolean(me.value?.id),
  };
}