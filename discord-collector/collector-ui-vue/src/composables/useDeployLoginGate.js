import { computed, ref } from "vue";
import { isDeployUi } from "../lib/uiMode.js";
import { useCommunitySession } from "./useCommunitySession.js";

/**
 * Show 登录门：
 * - 未登录时可浏览左侧频道列表与榜单；
 * - 右侧未登录展示营销静态快照；点榜单/频道选博主时弹登录（deploy 顶栏亦有登录入口）。
 * - 顶栏登录按钮仅 deploy 构建显示。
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
  /** 会话尚未确认或未登录 → 右侧明细不可见 */
  const detailLocked = computed(() => !sessionReady.value || !loggedIn.value);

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
