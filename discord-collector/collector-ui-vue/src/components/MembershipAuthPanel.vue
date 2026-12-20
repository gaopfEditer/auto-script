<script setup>
import { nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { useCommunitySession } from "../composables/useCommunitySession.js";
import { mountTelegramLoginWidget } from "../lib/telegramLoginWidget.js";
import CommunityForgotPasswordForm from "./CommunityForgotPasswordForm.vue";

defineOptions({ name: "MembershipAuthPanel" });

const emit = defineEmits(["logged-in", "logged-out"]);

const session = useCommunitySession();
const authMode = ref("login");
const showForgot = ref(false);
const email = ref("");
const password = ref("");
const displayName = ref("");
const authBusy = ref(false);
const authError = ref("");
const googleBtnEl = ref(null);
const telegramBtnEl = ref(null);
let googleScriptLoaded = false;

async function onAuthSubmit() {
  authBusy.value = true;
  authError.value = "";
  try {
    const payload = {
      email: email.value.trim(),
      password: password.value,
      displayName: displayName.value.trim() || undefined,
    };
    const data =
      authMode.value === "register"
        ? await session.registerWithEmail(payload)
        : await session.loginWithEmail(payload);
    emit("logged-in", data.member);
  } catch (e) {
    authError.value = e instanceof Error ? e.message : String(e);
  } finally {
    authBusy.value = false;
  }
}

async function onGoogleCredential(idToken) {
  authBusy.value = true;
  authError.value = "";
  try {
    const data = await session.loginWithGoogle(idToken);
    emit("logged-in", data.member);
  } catch (e) {
    authError.value = e instanceof Error ? e.message : String(e);
  } finally {
    authBusy.value = false;
  }
}

async function onTelegramAuth(user) {
  authBusy.value = true;
  authError.value = "";
  try {
    const data = await session.loginWithTelegram(user);
    emit("logged-in", data.member);
  } catch (e) {
    authError.value = e instanceof Error ? e.message : String(e);
  } finally {
    authBusy.value = false;
  }
}

function renderTelegramButton() {
  if (!session.authCfg.value.telegramEnabled || session.me || !telegramBtnEl.value) return;
  mountTelegramLoginWidget(telegramBtnEl.value, session.authCfg.value.telegramBotUsername, onTelegramAuth);
}

function loadGoogleScript() {
  return new Promise((resolve, reject) => {
    if (googleScriptLoaded && window.google?.accounts?.id) {
      resolve();
      return;
    }
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = () => {
      googleScriptLoaded = true;
      resolve();
    };
    s.onerror = () => reject(new Error("Google 登录脚本加载失败"));
    document.head.appendChild(s);
  });
}

async function renderGoogleButton() {
  if (!session.authCfg.value.googleEnabled || session.me || !googleBtnEl.value) return;
  try {
    await loadGoogleScript();
    const g = window.google;
    if (!g?.accounts?.id) return;
    googleBtnEl.value.innerHTML = "";
    g.accounts.id.initialize({
      client_id: session.authCfg.value.googleClientId,
      callback: (resp) => {
        if (resp?.credential) void onGoogleCredential(resp.credential);
      },
    });
    g.accounts.id.renderButton(googleBtnEl.value, { theme: "filled_black", size: "large", width: 280 });
  } catch (e) {
    authError.value = e instanceof Error ? e.message : String(e);
  }
}

function onLogout() {
  session.logout();
  emit("logged-out");
  nextTick(() => void renderGoogleButton());
}

onMounted(async () => {
  await session.ensureSession();
  if (!session.me) {
    await renderGoogleButton();
    renderTelegramButton();
  }
});

watch(
  () => [
    session.authCfg.value.googleEnabled,
    session.authCfg.value.telegramEnabled,
    session.authCfg.value.telegramBotUsername,
    session.me,
    authMode.value,
  ],
  () => {
    if (!session.me) {
      void renderGoogleButton();
      renderTelegramButton();
    }
  },
);

onUnmounted(() => {
  /* GIS 随 DOM 销毁 */
});
</script>

<template>
  <section class="ms-auth card">
    <template v-if="session.me">
      <h3 class="ms-auth-title">账号已登录</h3>
      <p class="ms-auth-line">
        <strong>{{ session.me.displayName }}</strong>
        <span v-if="session.me.email" class="muted"> · {{ session.me.email }}</span>
      </p>
      <p class="ms-auth-meta">
        @{{ session.me.handle }}
        <span v-if="session.me.memberUid" class="muted"> · UID {{ session.me.memberUid }}</span>
        <span v-if="session.me.telegramUsername" class="muted"> · TG @{{ session.me.telegramUsername }}</span>
        <span v-if="session.me.role === 'admin'" class="vip on">管理员</span>
        <span v-if="session.me.membershipActive" class="vip on">
          鲸享 VIP{{ session.me.membershipPlan ? ` · ${session.me.membershipPlan}` : "" }}
          <template v-if="session.me.membershipExpiresAt">
            （至 {{ session.me.membershipExpiresAt.slice(0, 10) }}）
          </template>
        </span>
        <span v-else class="vip">未开通 VIP（后台赠送后自动生效；也可先用顶部「会员」预览）</span>
      </p>
      <button type="button" class="ms-auth-out" @click="onLogout">退出登录</button>
    </template>

    <CommunityForgotPasswordForm
      v-else-if="showForgot"
      :auth-cfg="session.authCfg"
      :initial-email="email"
      :on-request-code="(b) => session.requestPasswordResetCode(b)"
      :on-reset="(b) => session.resetPasswordWithCode(b)"
      @back="showForgot = false"
      @done="
        showForgot = false;
        emit('logged-in', session.me);
      "
    />

    <template v-else>
      <h3 class="ms-auth-title">{{ authMode === "login" ? "邮箱登录" : "邮箱注册" }}</h3>
      <p class="muted tiny">
        支持 Telegram / Google 一键，或 Gmail、QQ、163 等常用邮箱注册；登录后便于绑定 TG 与会员。
      </p>

      <div v-if="session.authCfg.telegramEnabled" class="tg-wrap">
        <div ref="telegramBtnEl" class="tg-btn" />
      </div>

      <div class="auth-tabs">
        <button type="button" :class="{ on: authMode === 'login' }" @click="authMode = 'login'">登录</button>
        <button type="button" :class="{ on: authMode === 'register' }" @click="authMode = 'register'">注册</button>
      </div>

      <div v-if="session.authCfg.googleEnabled" class="google-wrap">
        <div ref="googleBtnEl" class="google-btn" />
      </div>
      <p
        v-if="session.authCfg.telegramEnabled || session.authCfg.googleEnabled"
        class="or"
      >
        或使用邮箱
      </p>

      <label v-if="authMode === 'register'" class="field">
        <span>昵称（可选）</span>
        <input v-model="displayName" maxlength="32" autocomplete="nickname" />
      </label>
      <label class="field">
        <span>邮箱</span>
        <input
          v-model="email"
          type="email"
          maxlength="255"
          :placeholder="
            session.authCfg.requireGoogleMail
              ? '123456789@qq.com 或 you@gmail.com'
              : 'you@gmail.com 或 name@163.com'
          "
          autocomplete="username"
          @keyup.enter="onAuthSubmit"
        />
      </label>
      <label class="field">
        <span>密码</span>
        <input
          v-model="password"
          type="password"
          maxlength="128"
          :placeholder="authMode === 'register' ? '至少 8 位' : ''"
          autocomplete="current-password"
          @keyup.enter="onAuthSubmit"
        />
      </label>
      <p v-if="authError" class="err">{{ authError }}</p>
      <button
        type="button"
        class="ms-auth-submit"
        :disabled="authBusy || !email.trim() || password.length < (authMode === 'register' ? 8 : 1)"
        @click="onAuthSubmit"
      >
        {{ authBusy ? "提交中…" : authMode === "login" ? "登录" : "注册" }}
      </button>
      <button
        v-if="authMode === 'login' && session.authCfg.passwordResetEnabled"
        type="button"
        class="ms-auth-forgot"
        @click="showForgot = true"
      >
        忘记密码？
      </button>
    </template>
  </section>
</template>

<style scoped>
.ms-auth {
  margin-bottom: 1rem;
  padding: 1rem 1.05rem;
  border-radius: 14px;
  border: 1px solid #2a2a2c;
  background: #121214;
}
.ms-auth-title {
  margin: 0 0 0.5rem;
  font-size: 0.95rem;
  color: #f2ead6;
}
.ms-auth-line {
  margin: 0 0 0.35rem;
  font-size: 0.88rem;
}
.muted {
  color: #8a8376;
}
.tiny {
  font-size: 0.72rem;
  margin: 0 0 0.75rem;
  line-height: 1.45;
}
.ms-auth-meta {
  margin: 0 0 0.75rem;
  font-size: 0.78rem;
  color: #949ba4;
}
.vip {
  margin-left: 0.35rem;
  font-weight: 700;
  color: #949ba4;
}
.vip.on {
  color: #49e57a;
}
.ms-auth-out {
  border: 1px solid #404249;
  background: transparent;
  color: #dbdee1;
  border-radius: 8px;
  padding: 0.35rem 0.75rem;
  font-size: 0.78rem;
  cursor: pointer;
}
.auth-tabs {
  display: flex;
  gap: 0.35rem;
  margin-bottom: 0.65rem;
}
.auth-tabs button {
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
.auth-tabs button.on {
  border-color: #e0b85c;
  color: #f3d394;
  background: #16130e;
}
.tg-wrap {
  margin-bottom: 0.55rem;
  display: flex;
  justify-content: center;
}
.tg-btn {
  min-height: 44px;
}
.google-wrap {
  margin-bottom: 0.65rem;
}
.google-btn {
  min-height: 44px;
}
.or {
  text-align: center;
  font-size: 0.72rem;
  color: #6d7178;
  margin: 0.45rem 0;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  margin-bottom: 0.55rem;
  font-size: 0.75rem;
  color: #b5bac1;
}
.field input {
  border-radius: 8px;
  border: 1px solid #404249;
  background: #0c0c0e;
  color: #dbdee1;
  padding: 0.45rem 0.55rem;
}
.err {
  color: #f23f43;
  font-size: 0.78rem;
  margin: 0 0 0.5rem;
}
.ms-auth-forgot {
  width: 100%;
  margin-top: 0.45rem;
  border: none;
  background: none;
  color: #8a8376;
  font-size: 0.76rem;
  cursor: pointer;
  text-decoration: underline;
}
.ms-auth-submit {
  width: 100%;
  border: none;
  border-radius: 10px;
  padding: 0.55rem;
  font-weight: 800;
  color: #3a2a10;
  cursor: pointer;
  background: linear-gradient(180deg, #f6dba0 0%, #d4a24a 100%);
}
.ms-auth-submit:disabled {
  opacity: 0.55;
  cursor: default;
}
</style>