/**
 * 社区后台：用户检索、赠送会员、管理员角色、操作审计。
 */
import { randomBytes } from "node:crypto";
import { config } from "./config.js";
import { hashPassword } from "./community-auth.js";
import { isMembershipActive } from "./community-membership.js";
import { newMemberUid } from "./community-member-uid.js";
import { getCommunityAccessMonitor } from "./community-access-monitor.js";
import { isLoopbackApiRequest } from "./community-content-access.js";

/** @returns {string} 上海时区当日 00:00:00（与审计 created_at 比较） */
function shanghaiDayStartForAudit() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const y = parts.find((p) => p.type === "year")?.value ?? "1970";
  const m = parts.find((p) => p.type === "month")?.value ?? "01";
  const d = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${y}-${m}-${d} 00:00:00`;
}

function randomTempPassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const buf = randomBytes(12);
  let out = "";
  for (let i = 0; i < 12; i += 1) out += chars[buf[i] % chars.length];
  return out;
}

function newSessionToken() {
  return randomBytes(24).toString("hex");
}

/** @param {Record<string, unknown>} row */
function adminMemberRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    memberUid: row.member_uid || row.memberUid || "",
    handle: row.handle,
    displayName: row.display_name || row.displayName || "",
    email: row.email || "",
    role: row.role || "user",
    authProvider: row.auth_provider || "local",
    telegramUserId: row.telegram_user_id || null,
    telegramUsername: row.telegram_username || null,
    membershipPlan: row.membership_plan || null,
    membershipExpiresAt: row.membership_expires_at || null,
    membershipActive: isMembershipActive(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * @param {ReturnType<typeof import("./store.js").openStore> extends Promise<infer S> ? S : never} store
 * @param {ReturnType<typeof import("./logger.js").createLogger>} log
 */
export function createCommunityAdminService(store, log) {
  function assertDb() {
    if (store?.communityDbActive) return;
    if (store?.offline || !store?.communityEnsureSchema) {
      const err = new Error("community_db_offline");
      err.code = "COMMUNITY_OFFLINE";
      throw err;
    }
  }

  async function ensureReady() {
    assertDb();
    await store.communityEnsureSchema();
  }

  /**
   * 本机 loopback 且无 token 时，用 COMMUNITY_ADMIN_EMAILS 中已存在的 admin 充当隐式本地管理员。
   * 生产 Host 非 loopback，不会走此旁路。
   * @param {import("express").Request | undefined} req
   */
  async function resolveLoopbackAdmin(req) {
    if (!req || !isLoopbackApiRequest(req)) return null;
    const emails = config.communityAdminEmails || [];
    for (const email of emails) {
      const row = await store.communityGetMemberByEmail(email);
      if (row && String(row.role || "user") === "admin") return row;
    }
    return null;
  }

  /**
   * @param {string | undefined} token
   * @param {import("express").Request} [req]
   */
  async function requireAdmin(token, req) {
    await ensureReady();
    const t = String(token ?? "").trim();
    if (!t) {
      const local = await resolveLoopbackAdmin(req);
      if (local) return local;
      const err = new Error("需要管理员登录");
      err.code = "UNAUTHORIZED";
      throw err;
    }
    const row = await store.communityGetMemberByToken(t);
    if (!row) {
      const err = new Error("登录已失效");
      err.code = "UNAUTHORIZED";
      throw err;
    }
    if (String(row.role || "user") !== "admin") {
      const err = new Error("需要管理员权限");
      err.code = "FORBIDDEN";
      throw err;
    }
    return row;
  }

  async function applyBootstrapAdmins() {
    const emails = config.communityAdminEmails;
    if (!emails.length || !store.communityUpdateMember) return;
    for (const email of emails) {
      const row = await store.communityGetMemberByEmail(email);
      if (!row) continue;
      if (row.role === "admin") continue;
      await store.communityUpdateMember(Number(row.id), { role: "admin" });
      log.info?.(`社区管理员引导：${email} (#${row.id})`);
    }
  }

  /**
   * @param {Record<string, unknown>} adminRow
   * @param {string} action
   * @param {number} targetId
   * @param {Record<string, unknown>} detail
   * @param {import("express").Request} [req]
   */
  async function audit(adminRow, action, targetId, detail, req) {
    if (!store.communityInsertAdminAudit) return;
    const ip =
      String(req?.headers?.["x-forwarded-for"] ?? "")
        .split(",")[0]
        .trim() || req?.socket?.remoteAddress || "";
    await store.communityInsertAdminAudit({
      adminMemberId: Number(adminRow.id),
      action: String(action).slice(0, 64),
      targetMemberId: targetId > 0 ? targetId : null,
      detail,
      clientIp: ip.slice(0, 64),
    });
  }

  return {
    async adminMe(token, req) {
      const admin = await requireAdmin(token, req);
      return { me: adminMemberRow(admin) };
    },

    async searchMembers(token, q, limit = 30, req) {
      await requireAdmin(token, req);
      const items = await store.communitySearchMembers(q, limit);
      return { members: items.map(adminMemberRow) };
    },

    /**
     * @param {string} token
     * @param {number} targetId
     * @param {{ plan?: string, days?: number, expiresAt?: string }} body
     * @param {import("express").Request} [req]
     */
    async grantMembership(token, targetId, body, req) {
      const admin = await requireAdmin(token, req);
      const id = Number(targetId);
      const target = await store.communityGetMemberById(id);
      if (!target) {
        const err = new Error("用户不存在");
        err.code = "NOT_FOUND";
        throw err;
      }
      const plan = String(body.plan ?? "vip").trim().slice(0, 32) || "vip";
      const days = Math.min(3650, Math.max(1, Number(body.days) || 30));
      let expiresAt = body.expiresAt ? String(body.expiresAt) : "";
      if (!expiresAt) {
        const d = new Date();
        d.setUTCDate(d.getUTCDate() + days);
        expiresAt = d.toISOString();
      }
      const before = {
        plan: target.membership_plan,
        expiresAt: target.membership_expires_at,
      };
      const updated = await store.communityUpdateMember(id, {
        membershipPlan: plan,
        membershipExpiresAt: expiresAt,
      });
      await audit(admin, "grant_membership", id, { before, after: { plan, expiresAt, days }, targetHandle: target.handle }, req);
      return { member: adminMemberRow(updated) };
    },

    /**
     * @param {string} token
     * @param {number} targetId
     * @param {{ role: string }} body
     * @param {import("express").Request} [req]
     */
    async setMemberRole(token, targetId, body, req) {
      const admin = await requireAdmin(token, req);
      const id = Number(targetId);
      const target = await store.communityGetMemberById(id);
      if (!target) {
        const err = new Error("用户不存在");
        err.code = "NOT_FOUND";
        throw err;
      }
      const role = String(body.role ?? "").trim().toLowerCase();
      if (role !== "user" && role !== "admin") {
        const err = new Error("role 须为 user 或 admin");
        err.code = "BAD_REQUEST";
        throw err;
      }
      if (Number(admin.id) === id && role !== "admin") {
        const err = new Error("不能取消自己的管理员权限");
        err.code = "BAD_REQUEST";
        throw err;
      }
      const before = target.role || "user";
      const updated = await store.communityUpdateMember(id, { role });
      await audit(admin, "set_role", id, { before, after: role, targetHandle: target.handle }, req);
      return { member: adminMemberRow(updated) };
    },

    /**
     * @param {string} token
     * @param {number} targetId
     * @param {import("express").Request} [req]
     */
    async ensureMemberUid(token, targetId, req) {
      const admin = await requireAdmin(token, req);
      const id = Number(targetId);
      const target = await store.communityGetMemberById(id);
      if (!target) {
        const err = new Error("用户不存在");
        err.code = "NOT_FOUND";
        throw err;
      }
      if (target.member_uid) {
        return { member: adminMemberRow(target) };
      }
      let uid = newMemberUid();
      for (let i = 0; i < 8; i += 1) {
        const clash = await store.communityGetMemberByUid?.(uid);
        if (!clash) break;
        uid = newMemberUid();
      }
      const updated = await store.communityUpdateMember(id, { memberUid: uid });
      await audit(admin, "assign_uid", id, { memberUid: uid, targetHandle: target.handle }, req);
      return { member: adminMemberRow(updated) };
    },

    async listAudit(token, limit = 50, offset = 0, req) {
      await requireAdmin(token, req);
      const rows = await store.communityListAdminAudit(limit, offset);
      return { items: rows };
    },

    /**
     * 用户行为分析（防御监测）：异常访问模式，不含 token。
     * @param {string} token
     * @param {{ hours?: number }} [opts]
     */
    async listBehavior(token, opts = {}, req) {
      await requireAdmin(token, req);
      const hours = Math.min(72, Math.max(1, Number(opts.hours) || 24));
      return getCommunityAccessMonitor(log).analyze({ windowMs: hours * 3_600_000 });
    },

    /**
     * 管理员重置邮箱密码（含审计；全站每日次数上限；作废旧 token）。无用户自助注销。
     * @param {string} token
     * @param {number} targetId
     * @param {{ password?: string }} body
     * @param {import("express").Request} [req]
     */
    async resetMemberPassword(token, targetId, body, req) {
      const admin = await requireAdmin(token, req);
      const id = Number(targetId);
      const target = await store.communityGetMemberById(id);
      if (!target) {
        const err = new Error("用户不存在");
        err.code = "NOT_FOUND";
        throw err;
      }
      const email = String(target.email || "").trim();
      if (!email) {
        const err = new Error("该账号无邮箱，无法设密码登录；请用 Google/Telegram 或先绑定邮箱");
        err.code = "BAD_REQUEST";
        throw err;
      }
      if (store.communityCountAdminAuditByAction) {
        const since = shanghaiDayStartForAudit();
        const used = await store.communityCountAdminAuditByAction("reset_password", since);
        const cap = config.communityAdminPasswordResetDailyMax;
        if (used >= cap) {
          const err = new Error(`今日密码重置已达上限（${cap} 次/日，上海时区）`);
          err.code = "BAD_REQUEST";
          throw err;
        }
      }
      let plain = String(body.password ?? "").trim();
      if (!plain) plain = randomTempPassword();
      if (plain.length < 8 || plain.length > 128) {
        const err = new Error("新密码须为 8～128 位（留空则自动生成）");
        err.code = "BAD_REQUEST";
        throw err;
      }
      const hadPassword = Boolean(target.password_hash);
      const passwordHash = await hashPassword(plain);
      const sessionToken = newSessionToken();
      /** @type {Record<string, unknown>} */
      const patch = {
        passwordHash,
        token: sessionToken,
      };
      const ap = String(target.auth_provider || "local");
      if (ap === "google" || ap === "telegram") patch.authProvider = "both";
      else if (ap !== "both") patch.authProvider = "local";
      const updated = await store.communityUpdateMember(id, patch);
      await audit(
        admin,
        "reset_password",
        id,
        {
          targetHandle: target.handle,
          targetEmail: email,
          hadPassword,
          generated: !String(body.password ?? "").trim(),
          note: "密码未写入审计；请将新密码线下交给用户，旧会话已失效",
        },
        req,
      );
      return {
        member: adminMemberRow(updated),
        temporaryPassword: plain,
        resetsRemainingToday: Math.max(
          0,
          config.communityAdminPasswordResetDailyMax -
            (store.communityCountAdminAuditByAction
              ? await store.communityCountAdminAuditByAction("reset_password", shanghaiDayStartForAudit())
              : 0),
        ),
      };
    },

    applyBootstrapAdmins,
  };
}