import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, after } from "node:test";

import { createCommunityAdminService } from "./community-admin-service.js";
import { openCommunitySqliteStore } from "./community-sqlite-store.js";
import { createLogger } from "./logger.js";

const _root = path.dirname(fileURLToPath(import.meta.url));

describe("community-admin-service", () => {
  const dataDir = path.join(_root, "..", "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, `community-admin-test-${process.pid}.sqlite`);
  const log = createLogger("test");
  const store = openCommunitySqliteStore(dbPath, log);
  const admin = createCommunityAdminService(store, log);

  after(() => {
    try {
      store.closeCommunitySqlite?.();
      fs.unlinkSync(dbPath);
    } catch {
      /* ignore */
    }
  });

  it("注册、搜索、赠送会员、审计", async () => {
    await store.communityEnsureSchema();
    const a = await store.communityInsertMember({
      token: "tok-admin-a",
      handle: "admin_a",
      displayName: "Admin A",
      email: "admin-a@test.local",
      authProvider: "local",
      role: "admin",
    });
    const u = await store.communityInsertMember({
      token: "tok-user-u",
      handle: "user_u",
      displayName: "User U",
      email: "user-u@test.local",
      authProvider: "local",
    });
    assert.ok(a.member_uid || a.memberUid);
    assert.ok(u.member_uid || u.memberUid);

    const found = await admin.searchMembers(a.token, String(u.id), 5);
    assert.equal(found.members.length, 1);
    assert.equal(found.members[0].handle, "user_u");

    const granted = await admin.grantMembership(a.token, Number(u.id), { plan: "vip", days: 7 });
    assert.equal(granted.member.membershipPlan, "vip");
    assert.ok(granted.member.membershipExpiresAt);

    const audit = await admin.listAudit(a.token, 10, 0);
    assert.ok(audit.items.some((row) => row.action === "grant_membership"));
  });

  it("管理员重置密码并写入审计", async () => {
    const adminRow = await store.communityGetMemberByHandle("admin_a");
    const userRow = await store.communityGetMemberByHandle("user_u");
    const r = await admin.resetMemberPassword(adminRow.token, Number(userRow.id), {}, undefined);
    assert.equal(r.temporaryPassword.length, 12);
    const audit = await admin.listAudit(adminRow.token, 20, 0);
    assert.ok(audit.items.some((row) => row.action === "reset_password"));
  });

  it("非管理员被拒绝", async () => {
    const u = await store.communityGetMemberByHandle("user_u");
    await assert.rejects(() => admin.searchMembers(u.token, "", 5), (err) => {
      assert.equal(/** @type {Error & { code?: string }} */ (err).code, "FORBIDDEN");
      return true;
    });
  });

  it("loopback 无 token 可用 COMMUNITY_ADMIN_EMAILS 隐式管理员", async () => {
    const { config } = await import("./config.js");
    const prev = [...(config.communityAdminEmails || [])];
    config.communityAdminEmails = ["admin-a@test.local"];
    try {
      const req = { headers: { host: "127.0.0.1:3851" } };
      const me = await admin.adminMe("", req);
      assert.equal(me.me.handle, "admin_a");
      assert.equal(me.me.role, "admin");
      const found = await admin.searchMembers("", "user_u", 5, req);
      assert.ok(found.members.some((m) => m.handle === "user_u"));
      await assert.rejects(() => admin.adminMe(""), (err) => {
        assert.equal(/** @type {Error & { code?: string }} */ (err).code, "UNAUTHORIZED");
        return true;
      });
      await assert.rejects(
        () => admin.adminMe("", { headers: { host: "op.c.ezcoin.ink" } }),
        (err) => {
          assert.equal(/** @type {Error & { code?: string }} */ (err).code, "UNAUTHORIZED");
          return true;
        },
      );
    } finally {
      config.communityAdminEmails = prev;
    }
  });

});
