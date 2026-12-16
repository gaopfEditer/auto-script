import { computed, ref } from "vue";
import { isDeployUi } from "../lib/uiMode.js";
import { useCommunitySession } from "./useCommunitySession.js";

/**
 * 部署版（线上）登录门：
 * - 默认进入可看左侧频道列表和博主胜率榜单；
 * - 右上角提供登录入口；
 * - 查看频道 / 博主明细（频道详情）需先登录，未登录时提示登录。
 * 本地（local）构建不启用，保持本机免登录。
 */
const gateEnabled = isDeployUi();
const loginDialogOpen = ref(false);
const loginPromptReason = ref("");
const sessionReady = ref(false);
let readyStarted = false;

export function useDeployLoginGate() {
  const session = useCommunitySession();
  if (!readyStarted) {
    readyStarted = true;
    Promise.resolve(session.ensureSession())
      .catch(() => {})
      .finally(() => {
        sessionReady.value = true;
      });
  }

  const loggedIn = computed(() => Boolean(session.me.value?.id));
  /** 部署版且（会话尚未确认 或 未登录）→ 详情需要登录 */
  const detailLocked = computed(
    () => gateEnabled && (!sessionReady.value || !loggedIn.value),
  );

  /** @param {string} [reason] */
  function openLoginDialog(reason = "") {
    loginPromptReason.value = String(reason || "");
    loginDialogOpen.value = true;
  }

  function closeLoginDialog() {
    loginDialogOpen.value = false;
    loginPromptReason.value = "";
  }

  /**
   * 需要登录才能继续的操作：未登录则弹出登录框并返回 false。
   * @param {string} [reason]
   */
  function requireLogin(reason = "查看频道详情需要先登录") {
    if (!gateEnabled) return true;
    if (sessionReady.value && loggedIn.value) return true;
    openLoginDialog(reason);
    return false;
  }

  return {
    gateEnabled,
    sessionReady,
    loggedIn,
    detailLocked,
    loginDialogOpen,
    loginPromptReason,
    openLoginDialog,
    closeLoginDialog,
    requireLogin,
    communityMe: session.me,
    communityLogout: () => session.logout(),
  };
}
