<script setup>
import { computed, onUnmounted, ref, watch } from "vue";

const props = defineProps({
  /** @type {import('vue').PropType<{ passwordResetEnabled?: boolean, passwordResetResendSec?: number, passwordResetCodeTtlMin?: number }>} */
  authCfg: { type: Object, default: () => ({}) },
  /** @type {(body: { email: string }) => Promise<{ message?: string }>} */
  onRequestCode: { type: Function, required: true },
  /** @type {(body: { email: string, code: string, password: string }) => Promise<unknown>} */
  onReset: { type: Function, required: true },
  initialEmail: { type: String, default: "" },
});

const emit = defineEmits(["done", "back"]);

const step = ref("request"); // request | reset
const email = ref(props.initialEmail || "");
const code = ref("");
const password = ref("");
const password2 = ref("");
const busy = ref(false);
const error = ref("");
const info = ref("");
const resendLeft = ref(0);
let resendTimer = null;

const resendSec = computed(
  () => Number(props.authCfg?.passwordResetResendSec) || 60,
);
const ttlMin = computed(() => Number(props.authCfg?.passwordResetCodeTtlMin) || 15);
const enabled = computed(() => Boolean(props.authCfg?.passwordResetEnabled));

function clearResendTimer() {
  if (resendTimer) {
    clearInterval(resendTimer);
    resendTimer = null;
  }
}

function startResendCountdown(sec) {
  clearResendTimer();
  resendLeft.value = Math.max(0, Number(sec) || resendSec.value);
  if (resendLeft.value <= 0) return;
  resendTimer = setInterval(() => {
    resendLeft.value -= 1;
    if (resendLeft.value <= 0) clearResendTimer();
  }, 1000);
}

watch(
  () => props.initialEmail,
  (v) => {
    if (v && !email.value) email.value = v;
  },
);

onUnmounted(() => clearResendTimer());

async function sendCode() {
  if (!enabled.value) {
    error.value = "未配置发信；请在 .env 设置 SMTP 或本机 COMMUNITY_PASSWORD_RESET_DEV_LOG=1";
    return;
  }
  if (busy.value || resendLeft.value > 0) return;
  const em = email.value.trim();
  if (!em) {
    error.value = "请输入注册邮箱";
    return;
  }
  busy.value = true;
  error.value = "";
  info.value = "";
  try {
    const data = await props.onRequestCode({ email: em });
    info.value = data?.message || "验证码已发送（若邮箱已注册）";
    step.value = "reset";
    startResendCountdown(data?.resendAfterSec ?? resendSec.value);
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}

async function submitReset() {
  if (busy.value) return;
  const em = email.value.trim();
  const c = code.value.trim().replace(/\s/g, "");
  if (!em || !c) {
    error.value = "请填写邮箱与验证码";
    return;
  }
  if (password.value.length < 8) {
    error.value = "新密码至少 8 位";
    return;
  }
  if (password.value !== password2.value) {
    error.value = "两次密码不一致";
    return;
  }
  busy.value = true;
  error.value = "";
  try {
    await props.onReset({ email: em, code: c, password: password.value });
    emit("done");
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="forgot">
    <button type="button" class="forgot-back" @click="emit('back')">← 返回登录</button>
    <h3 class="forgot-title">忘记密码</h3>
    <p v-if="!enabled" class="muted tiny">
      服务端未开启邮件发码。本机测试：在 discord-collector `.env` 设
      <code>COMMUNITY_PASSWORD_RESET_DEV_LOG=1</code>，重启 collect:ui 后在终端日志看验证码。
    </p>
    <p v-else class="muted tiny">验证码 {{ ttlMin }} 分钟内有效，{{ resendSec }} 秒内不可重复发送。</p>

    <label class="field">
      <span>注册邮箱</span>
      <input
        v-model="email"
        type="email"
        maxlength="255"
        autocomplete="username"
        placeholder="you@gmail.com"
        :readonly="step === 'reset' && resendLeft > 0"
      />
    </label>

    <template v-if="step === 'reset'">
      <label class="field">
        <span>验证码</span>
        <input
          v-model="code"
          type="text"
          inputmode="numeric"
          maxlength="8"
          autocomplete="one-time-code"
          placeholder="6 位数字"
        />
      </label>
      <label class="field">
        <span>新密码</span>
        <input v-model="password" type="password" maxlength="128" autocomplete="new-password" />
      </label>
      <label class="field">
        <span>确认新密码</span>
        <input v-model="password2" type="password" maxlength="128" autocomplete="new-password" />
      </label>
    </template>

    <p v-if="info" class="ok">{{ info }}</p>
    <p v-if="error" class="err">{{ error }}</p>

    <button
      v-if="step === 'request'"
      type="button"
      class="forgot-submit"
      :disabled="busy || !email.trim() || !enabled"
      @click="sendCode"
    >
      {{ busy ? "发送中…" : "发送验证码" }}
    </button>
    <template v-else>
      <button
        type="button"
        class="forgot-submit secondary"
        :disabled="busy || resendLeft > 0"
        @click="sendCode"
      >
        {{ resendLeft > 0 ? `${resendLeft}s 后可重发` : "重新发送验证码" }}
      </button>
      <button
        type="button"
        class="forgot-submit"
        :disabled="busy || !code.trim() || password.length < 8"
        @click="submitReset"
      >
        {{ busy ? "提交中…" : "重置并登录" }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.forgot {
  margin-top: 0.25rem;
}
.forgot-back {
  border: none;
  background: none;
  color: #8a8376;
  font-size: 0.78rem;
  cursor: pointer;
  padding: 0;
  margin-bottom: 0.35rem;
}
.forgot-title {
  margin: 0 0 0.5rem;
  font-size: 0.95rem;
  color: #f2ead6;
}
.muted {
  color: #8a8376;
}
.tiny {
  font-size: 0.72rem;
  margin: 0 0 0.75rem;
  line-height: 1.45;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
  margin-bottom: 0.65rem;
  font-size: 0.78rem;
  color: #949ba4;
}
.field input {
  padding: 0.45rem 0.55rem;
  border-radius: 8px;
  border: 1px solid #333;
  background: #0e0e10;
  color: #eee;
}
.err {
  color: #f87171;
  font-size: 0.78rem;
  margin: 0 0 0.5rem;
}
.ok {
  color: #86efac;
  font-size: 0.78rem;
  margin: 0 0 0.5rem;
}
.forgot-submit {
  width: 100%;
  margin-top: 0.35rem;
  padding: 0.5rem;
  border-radius: 10px;
  border: none;
  background: #c9a227;
  color: #111;
  font-weight: 600;
  cursor: pointer;
}
.forgot-submit:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.forgot-submit.secondary {
  background: #2a2a2c;
  color: #e8e0d0;
}
code {
  font-size: 0.68rem;
}
</style>