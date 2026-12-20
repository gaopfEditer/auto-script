/**
 * 社区事务邮件（SMTP）；未配置时可配合 COMMUNITY_PASSWORD_RESET_DEV_LOG 仅写日志。
 */
import nodemailer from "nodemailer";
import { config } from "./config.js";

/** @type {import("nodemailer").Transporter | null} */
let transporter = null;

export function isCommunitySmtpConfigured() {
  const host = config.communitySmtpHost;
  const from = config.communityMailFrom || config.communitySmtpUser;
  return Boolean(host && from);
}

function getTransporter() {
  if (transporter) return transporter;
  if (!isCommunitySmtpConfigured()) return null;
  transporter = nodemailer.createTransport({
    host: config.communitySmtpHost,
    port: config.communitySmtpPort,
    secure: config.communitySmtpSecure,
    auth:
      config.communitySmtpUser && config.communitySmtpPass
        ? { user: config.communitySmtpUser, pass: config.communitySmtpPass }
        : undefined,
  });
  return transporter;
}

/**
 * @param {{ to: string, subject: string, text: string, html?: string }} opts
 * @returns {Promise<{ sent: boolean, devLogged?: boolean }>}
 */
export async function sendCommunityEmail(opts) {
  const to = String(opts.to ?? "").trim();
  const subject = String(opts.subject ?? "").trim();
  const text = String(opts.text ?? "");
  if (!to || !subject || !text) {
    const err = new Error("邮件参数不完整");
    err.code = "BAD_REQUEST";
    throw err;
  }

  const tx = getTransporter();
  if (!tx) {
    if (config.communityPasswordResetDevLog) {
      return { sent: false, devLogged: true };
    }
    const err = new Error(
      "未配置发信（COMMUNITY_SMTP_HOST 与 COMMUNITY_MAIL_FROM）；本机可开 COMMUNITY_PASSWORD_RESET_DEV_LOG=1 在日志看验证码",
    );
    err.code = "BAD_REQUEST";
    throw err;
  }

  const from = config.communityMailFrom || config.communitySmtpUser;
  await tx.sendMail({
    from,
    to,
    subject,
    text,
    html: opts.html || undefined,
  });
  return { sent: true };
}