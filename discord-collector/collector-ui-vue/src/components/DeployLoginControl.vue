<script setup>
import { computed, onMounted, onUnmounted, ref } from "vue";
import { useCommunitySession } from "../composables/useCommunitySession.js";
import { useDeployLoginGate } from "../composables/useDeployLoginGate.js";

defineOptions({ name: "DeployLoginControl" });

const session = useCommunitySession();
const {
  sessionReady,
  loggedIn,
  communityMe,
  communityLogout,
  loginDialogOpen,
  loginPromptReason,
  openLoginDialog,
  closeLoginDialog,
} = useDeployLoginGate();

const email = ref("");
const password = ref("");
const busy = ref(false);
const error = ref("");

const accountLabel = computed(() => {
  const m = communityMe.value;
  if (!m) return "";
  return String(m.displayName || m.email || m.handle || "已登录");
});
const isAdmin = computed(() => communityMe.value?.role === "admin");

async function submit() {
  if (busy.value || !email.value.trim() || !password.value) return;
  busy.value = true;
  error.value = "";
  try {
    await session.loginWithEmail({ email: email.value.trim(), password: password.value });
    password.value = "";
    if (session.me.value?.id) closeLoginDialog();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

function onKeydown(ev) {
  if (ev.key === "Escape" && loginDialogOpen.value) closeLoginDialog();
}

onMounted(() => window.addEventListener("keydown", onKeydown));
onUnmounted(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <div class="deploy-login" data-deploy-login>
    <template v-if="loggedIn">
      <span class="deploy-login-user" :title="accountLabel">
        {{ accountLabel }}<span v-if="isAdmin" class="deploy-login-admin">管理员</span>
      </span>
      <button type="button" class="deploy-login-btn" @click="communityLogout()">退出</button>
    </template>
    <button
      v-else
      type="button"
      class="deploy-login-btn primary"
      :disabled="!sessionReady"
      @click="openLoginDialog('')"
    >
      登录
    </button>
  </div>

  <Teleport to="body">
    <div
      v-if="loginDialogOpen"
      class="deploy-login-mask"
      role="dialog"
      aria-modal="true"
      aria-label="登录"
      @click.self="closeLoginDialog"
    >
      <div class="deploy-login-dialog">
        <div class="deploy-login-dialog-head">
          <strong>登录</strong>
          <button type="button" class="deploy-login-close" aria-label="关闭" @click="closeLoginDialog">×</button>
        </div>
        <p v-if="loginPromptReason" class="deploy-login-reason">{{ loginPromptReason }}</p>
        <form class="deploy-login-form" @submit.prevent="submit">
          <label class="deploy-login-field">
            <span>邮箱</span>
            <input v-model="email" type="email" maxlength="255" autocomplete="username" />
          </label>
          <label class="deploy-login-field">
            <span>密码</span>
            <input v-model="password" type="password" maxlength="128" autocomplete="current-password" />
          </label>
          <p v-if="error" class="deploy-login-err">{{ error }}</p>
          <button type="submit" class="deploy-login-submit" :disabled="busy || !email.trim() || !password">
            {{ busy ? "登录中…" : "登录" }}
          </button>
        </form>
        <p class="deploy-login-alt">也可以在「社区」页右侧使用 Telegram / Google 登录。</p>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.deploy-login {
  display: inline-flex;
  align-items: center;
  gap: 0.4rem;
  margin-left: auto;
  flex-shrink: 0;
}
.deploy-login-user {
  max-width: 10rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: #dbdee1;
  font-size: 0.78rem;
}
.deploy-login-admin {
  margin-left: 0.3rem;
  padding: 0.05rem 0.35rem;
  border-radius: 4px;
  background: #3b4a2a;
  color: #b8e08a;
  font-size: 0.7rem;
}
.deploy-login-btn {
  border: 1px solid #4e5058;
  background: #2b2d31;
  color: #dbdee1;
  padding: 0.3rem 0.7rem;
  border-radius: 6px;
  font-size: 0.78rem;
  cursor: pointer;
  white-space: nowrap;
}
.deploy-login-btn.primary {
  border-color: #5865f2;
  background: #5865f2;
  color: #fff;
}
.deploy-login-btn:disabled {
  opacity: 0.6;
  cursor: default;
}
.deploy-login-mask {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.6);
}
.deploy-login-dialog {
  width: min(380px, calc(100vw - 2rem));
  max-height: calc(100vh - 2rem);
  overflow: auto;
  padding: 0.9rem 1rem 1rem;
  border-radius: 12px;
  border: 1px solid #2a2a2c;
  background: #1a1b1e;
  color: #dbdee1;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.5);
}
.deploy-login-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 0.6rem;
  font-size: 0.95rem;
}
.deploy-login-close {
  border: 0;
  background: transparent;
  color: #b5bac1;
  font-size: 1.3rem;
  line-height: 1;
  cursor: pointer;
}
.deploy-login-reason {
  margin: 0 0 0.6rem;
  padding: 0.45rem 0.6rem;
  border-radius: 6px;
  background: #2b2d31;
  color: #f3d394;
  font-size: 0.82rem;
}
.deploy-login-form {
  display: flex;
  flex-direction: column;
  gap: 0.6rem;
}
.deploy-login-field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  font-size: 0.8rem;
  color: #b5bac1;
}
.deploy-login-field input {
  padding: 0.45rem 0.55rem;
  border-radius: 6px;
  border: 1px solid #3a3c42;
  background: #111214;
  color: #f2f3f5;
  font-size: 0.88rem;
}
.deploy-login-err {
  margin: 0;
  color: #f28b82;
  font-size: 0.8rem;
}
.deploy-login-submit {
  border: 1px solid #5865f2;
  background: #5865f2;
  color: #fff;
  padding: 0.45rem 0.9rem;
  border-radius: 6px;
  font-size: 0.85rem;
  cursor: pointer;
}
.deploy-login-submit:disabled {
  opacity: 0.6;
  cursor: default;
}
.deploy-login-alt {
  margin: 0.7rem 0 0;
  color: #949ba4;
  font-size: 0.74rem;
}
</style>
