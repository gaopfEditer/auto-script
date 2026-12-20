<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { useCommunitySession } from "../composables/useCommunitySession.js";
import { useDeployLoginGate } from "../composables/useDeployLoginGate.js";
import CommunityForgotPasswordForm from "./CommunityForgotPasswordForm.vue";

defineOptions({ name: "DeployLoginControl" });

const props = defineProps({
  /** 顶栏登录/退出按钮（deploy 常开；local 仅在 Show 挂组件、顶栏可关） */
  showHeader: { type: Boolean, default: true },
});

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
const displayName = ref("");
const busy = ref(false);
const error = ref("");
const authTab = ref("login"); // login | register
const dialogMode = ref("auth"); // auth | forgot

const dialogTitle = computed(() => {
  if (dialogMode.value === "forgot") return "忘记密码";
  return authTab.value === "register" ? "注册账号" : "登录";
});

const accountLabel = computed(() => {
  const m = communityMe.value;
  if (!m) return "";
  return String(m.displayName || m.email || m.handle || "已登录");
});
const isAdmin = computed(() => communityMe.value?.role === "admin");

async function submit() {
  const em = email.value.trim();
  const pw = password.value;
  const minLen = authTab.value === "register" ? 8 : 1;
  if (busy.value || !em || pw.length < minLen) return;
  busy.value = true;
  error.value = "";
  try {
    if (authTab.value === "register") {
      await session.registerWithEmail({
        email: em,
        password: pw,
        displayName: displayName.value.trim() || undefined,
      });
    } else {
      await session.loginWithEmail({ email: em, password: pw });
    }
    password.value = "";
    displayName.value = "";
    if (session.me.value?.id) closeLoginDialog();
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

const submitDisabled = computed(() => {
  const em = email.value.trim();
  const pw = password.value;
  if (busy.value || !em) return true;
  if (authTab.value === "register") return pw.length < 8;
  return !pw;
});

const submitLabel = computed(() => {
  if (busy.value) return authTab.value === "register" ? "注册中…" : "登录中…";
  return authTab.value === "register" ? "注册并登录" : "登录";
});

function onKeydown(ev) {
  if (ev.key === "Escape" && loginDialogOpen.value) closeLoginDialog();
}

watch(loginDialogOpen, (open) => {
  if (open) void session.ensureSession();
  else {
    dialogMode.value = "auth";
    authTab.value = "login";
    error.value = "";
    displayName.value = "";
  }
});

onMounted(() => window.addEventListener("keydown", onKeydown));
onUnmounted(() => window.removeEventListener("keydown", onKeydown));
</script>

<template>
  <div v-if="props.showHeader" class="deploy-login" data-deploy-login>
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
      :aria-label="dialogTitle"
      @click.self="closeLoginDialog"
    >
      <div class="deploy-login-dialog">
        <div class="deploy-login-dialog-head">
          <strong>{{ dialogTitle }}</strong>
          <button type="button" class="deploy-login-close" aria-label="关闭" @click="closeLoginDialog">×</button>
        </div>
        <template v-if="dialogMode === 'forgot'">
          <CommunityForgotPasswordForm
            :auth-cfg="session.authCfg"
            :initial-email="email"
            :on-request-code="(b) => session.requestPasswordResetCode(b)"
            :on-reset="(b) => session.resetPasswordWithCode(b)"
            @back="dialogMode = 'auth'"
            @done="
              dialogMode = 'auth';
              closeLoginDialog();
            "
          />
        </template>
        <template v-else>
          <p v-if="loginPromptReason && authTab === 'login'" class="deploy-login-reason">
            {{ loginPromptReason }}
          </p>
          <div class="deploy-auth-tabs">
            <button type="button" :class="{ on: authTab === 'login' }" @click="authTab = 'login'">登录</button>
            <button type="button" :class="{ on: authTab === 'register' }" @click="authTab = 'register'">注册</button>
          </div>
          <p class="deploy-login-hint muted">
            支持 Gmail、QQ、163 等常用邮箱；注册后可直接查看详情。
          </p>
          <form class="deploy-login-form" @submit.prevent="submit">
            <label v-if="authTab === 'register'" class="deploy-login-field">
              <span>昵称（可选）</span>
              <input v-model="displayName" maxlength="32" autocomplete="nickname" />
            </label>
            <label class="deploy-login-field">
              <span>邮箱</span>
              <input
                v-model="email"
                type="email"
                maxlength="255"
                autocomplete="username"
                placeholder="you@gmail.com"
              />
            </label>
            <label class="deploy-login-field">
              <span>密码</span>
              <input
                v-model="password"
                type="password"
                maxlength="128"
                :placeholder="authTab === 'register' ? '至少 8 位' : ''"
                :autocomplete="authTab === 'register' ? 'new-password' : 'current-password'"
              />
            </label>
            <p v-if="error" class="deploy-login-err">{{ error }}</p>
            <button type="submit" class="deploy-login-submit" :disabled="submitDisabled">
              {{ submitLabel }}
            </button>
            <button
              v-if="authTab === 'login' && session.authCfg.passwordResetEnabled"
              type="button"
              class="deploy-login-forgot"
              @click="dialogMode = 'forgot'"
            >
              忘记密码？
            </button>
          </form>
          <p class="deploy-login-alt">
            也可在「社区」页使用 Telegram / Google 一键登录。
          </p>
        </template>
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
.deploy-auth-tabs {
  display: flex;
  gap: 0.35rem;
  margin-bottom: 0.55rem;
}
.deploy-auth-tabs button {
  flex: 1;
  padding: 0.35rem;
  border-radius: 8px;
  border: 1px solid #404249;
  background: #1e1f22;
  color: #949ba4;
  font-weight: 700;
  font-size: 0.78rem;
  cursor: pointer;
}
.deploy-auth-tabs button.on {
  border-color: #5865f2;
  color: #eef0ff;
  background: #25273a;
}
.deploy-login-hint {
  margin: 0 0 0.55rem;
  font-size: 0.72rem;
  line-height: 1.4;
}
.muted {
  color: #949ba4;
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
.deploy-login-forgot {
  width: 100%;
  margin-top: 0.35rem;
  border: none;
  background: none;
  color: #8a8376;
  font-size: 0.76rem;
  cursor: pointer;
  text-decoration: underline;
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
