/**
 * 邮箱验证码找回密码。
 */
import { createHash, randomInt } from "node:crypto";
import { config } from "./config.js";
import {
  hashPassword,
  isTrustedMailboxForEmailAuth,
  isValidEmail,
  normalizeEmail,
} from "./community-auth.js";
import { isCommunitySmtpConfigured, sendCommunityEmail } from "./community-smtp-mail.js";

const GENERIC_SENT_MSG = "若该邮箱已注册且支持密码登录，验证码将发送到邮箱（请查收垃圾箱）";

/**
 * @param {import("./community-service.js").CommunityStore} store
 * @param {ReturnType<typeof import("./logger.js").createLogger>} log
 */
export function createCommunityPasswordResetService(store, log) {
  const ttlMs = config.communityPasswordResetCodeTtlMin * 60 * 1000;
  const resendMs = config.communityPasswordResetResendSec * 1000;
  const maxAttempts = config.communityPasswordResetMaxAttempts;

  function isEnabled() {
    return isCommunitySmtpConfigured() || config.communityPasswordResetDevLog;
  }

  /** @param {string} email @param {string} code */
  function hashCode(email, code) {
    const pepper = config.communityPasswordResetPepper;
    return createHash("sha256")
      .update(`${pepper}\0${normalizeEmail(email)}\0${String(code).trim()}`)
      .digest("hex");
  }

  function generateCode() {
    return String(randomInt(0, 1_000_000)).padStart(6, "0");
  }

  /** SQLite/MySQL 社区表时间（UTC 存为 `YYYY-MM-DD HH:mm:ss.sss`） */
  function parseDbUtcMs(value) {
    const raw = String(value ?? "").trim();
    if (!raw) return NaN;
    if (raw.includes("T")) return new Date(raw).getTime();
    return new Date(`${raw.replace(" ", "T")}Z`).getTime();
  }

  function newSessionToken() {
    return createHash("sha256").update(`${Date.now()}-${randomInt(0, 1e9)}`).digest("hex");
  }

  async function ensureReady() {
    if (store?.offline || !store?.communityEnsureSchema) {
      const err = new Error("community_db_offline");
      err.code = "COMMUNITY_OFFLINE";
      throw err;
    }
    await store.communityEnsureSchema();
  }

  /**
   * @param {{ email: string }} body
   */
  async function requestCode(body) {
    await ensureReady();
    if (!isEnabled()) {
      const err = new Error(
        "未开启找回密码：请配置 SMTP（COMMUNITY_SMTP_*）或本机 COMMUNITY_PASSWORD_RESET_DEV_LOG=1",
      );
      err.code = "BAD_REQUEST";
      throw err;
    }

    const email = normalizeEmail(body.email);
    if (!isValidEmail(email)) {
      const err = new Error("请输入有效邮箱");
      err.code = "BAD_REQUEST";
      throw err;
    }
    if (config.communityEmailRequireGoogleMail && !isTrustedMailboxForEmailAuth(email)) {
      const err = new Error("该邮箱域不支持找回密码；请用 Google 登录或更换邮箱");
      err.code = "BAD_REQUEST";
      throw err;
    }

    const member = await store.communityGetMemberByEmail(email);
    const canReset = Boolean(member && String(member.email || "").trim());

    if (canReset) {
      const existing = await store.communityGetPasswordReset?.(email);
      const now = Date.now();
      if (existing?.last_sent_at) {
        const last = parseDbUtcMs(existing.last_sent_at);
        if (Number.isFinite(last) && now - last < resendMs) {
          const waitSec = Math.ceil((resendMs - (now - last)) / 1000);
          const err = new Error(`请 ${waitSec} 秒后再获取验证码`);
          err.code = "TOO_MANY_REQUESTS";
          throw err;
        }
      }

      const code = generateCode();
      const expiresAt = new Date(now + ttlMs).toISOString();
      await store.communityUpsertPasswordReset({
        email,
        codeHash: hashCode(email, code),
        expiresAt,
        lastSentAt: new Date(now).toISOString(),
      });

      const subject = "社区账号密码重置验证码";
      const text =
        `您的验证码为：${code}\n` +
        `${config.communityPasswordResetCodeTtlMin} 分钟内有效，请勿泄露。\n` +
        `如非本人操作请忽略此邮件。`;

      const mailResult = await sendCommunityEmail({ to: email, subject, text });
      if (mailResult.devLogged) {
        log.info(`[密码重置·开发] ${email} 验证码 ${code}（${config.communityPasswordResetCodeTtlMin} 分钟有效）`);
      } else {
        log.info(`密码重置验证码已发送至 ${email}`);
      }
    }

    return {
      message: GENERIC_SENT_MSG,
      resendAfterSec: config.communityPasswordResetResendSec,
    };
  }

  /**
   * @param {{ email: string, code: string, password: string }} body
   */
  async function resetWithCode(body) {
    await ensureReady();
    if (!isEnabled()) {
      const err = new Error("未开启找回密码");
      err.code = "BAD_REQUEST";
      throw err;
    }

    const email = normalizeEmail(body.email);
    const code = String(body.code ?? "").trim().replace(/\s/g, "");
    const password = String(body.password ?? "");

    if (!isValidEmail(email)) {
      const err = new Error("请输入有效邮箱");
      err.code = "BAD_REQUEST";
      throw err;
    }
    if (!/^\d{6}$/.test(code)) {
      const err = new Error("验证码须为 6 位数字");
      err.code = "BAD_REQUEST";
      throw err;
    }
    if (password.length < 8 || password.length > 128) {
      const err = new Error("新密码长度须为 8～128 位");
      err.code = "BAD_REQUEST";
      throw err;
    }

    const member = await store.communityGetMemberByEmail(email);
    if (!member) {
      const err = new Error("验证码无效或已过期");
      err.code = "UNAUTHORIZED";
      throw err;
    }

    const row = await store.communityGetPasswordReset?.(email);
    if (!row) {
      const err = new Error("验证码无效或已过期，请先获取验证码");
      err.code = "UNAUTHORIZED";
      throw err;
    }

    const exp = parseDbUtcMs(row.expires_at);
    if (!Number.isFinite(exp) || Date.now() > exp) {
      await store.communityDeletePasswordReset?.(email);
      const err = new Error("验证码已过期，请重新获取");
      err.code = "UNAUTHORIZED";
      throw err;
    }

    const attempts = Number(row.attempt_count) || 0;
    if (attempts >= maxAttempts) {
      await store.communityDeletePasswordReset?.(email);
      const err = new Error("验证码错误次数过多，请重新获取");
      err.code = "UNAUTHORIZED";
      throw err;
    }

    if (hashCode(email, code) !== String(row.code_hash)) {
      await store.communityIncrementPasswordResetAttempts?.(email);
      const err = new Error("验证码不正确");
      err.code = "UNAUTHORIZED";
      throw err;
    }

    const passwordHash = await hashPassword(password);
    const token = newSessionToken();
    /** @type {Record<string, unknown>} */
    const patch = { passwordHash, token };
    const ap = String(member.auth_provider || "local");
    if (ap === "google" || ap === "telegram") patch.authProvider = "both";
    else if (ap !== "both") patch.authProvider = "local";

    const next = await store.communityUpdateMember(member.id, patch);
    await store.communityDeletePasswordReset?.(email);
    log.info(`社区自助重置密码 #${member.id} @${member.handle}`);

    return {
      token,
      memberId: next.id,
      message: "密码已更新，请使用新密码登录",
    };
  }

  return {
    isEnabled,
    requestCode,
    resetWithCode,
  };
}