import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import fs from "node:fs";
import path from "node:path";
import { openCommunitySqliteStore } from "./community-sqlite-store.js";
import { hashPassword, normalizeEmail } from "./community-auth.js";
import { createCommunityPasswordResetService } from "./community-password-reset.js";
describe("community-password-reset", () => {
  const testLog = { info() {}, warn() {}, error() {}, debug() {} };
  const dataDir = path.join(process.cwd(), "data");
  const dbPath = path.join(dataDir, `_pw-reset-test-${process.pid}.sqlite`);
  /** @type {ReturnType<typeof openCommunitySqliteStore>} */
  let community;
  /** @type {import("./community-password-reset.js")} */
  let resetSvc;

  before(async () => {
    fs.mkdirSync(dataDir, { recursive: true });
    try {
      fs.unlinkSync(dbPath);
    } catch {
      /* ignore */
    }
    const { config } = await import("./config.js");
    config.communityPasswordResetDevLog = true;
    community = openCommunitySqliteStore(dbPath, testLog);
    await community.communityEnsureSchema();
    const email = "reset-test@example.com";
    await community.communityInsertMember({
      token: "t-reset-test",
      handle: "resettest",
      displayName: "Reset",
      avatarUrl: "",
      bio: "",
      email,
      passwordHash: await hashPassword("oldpass8"),
      authProvider: "local",
      points: 0,
      tipBalance: 0,
    });
    const store = { ...community, communityDbActive: true, offline: false };
    resetSvc = createCommunityPasswordResetService(store, testLog);
  });

  after(() => {
    try {
      community?.closeCommunitySqlite?.();
      fs.unlinkSync(dbPath);
    } catch {
      /* ignore */
    }
  });

  it("request + reset with dev log", async () => {
    const email = "reset-test@example.com";
    await resetSvc.requestCode({ email });
    const row = await community.communityGetPasswordReset(normalizeEmail(email));
    assert.ok(row);

    const err = await resetSvc.resetWithCode({ email, code: "000000", password: "newpass88" }).then(
      () => null,
      (e) => e,
    );
    assert.ok(err);
    assert.match(String(err.message), /不正确|无效/);

    // 从开发日志无法自动取码；直接写库模拟已发码
    const { createHash } = await import("node:crypto");
    const { config } = await import("./config.js");
    const code = "123456";
    const pepper = config.communityPasswordResetPepper;
    const codeHash = createHash("sha256")
      .update(`${pepper}\0${normalizeEmail(email)}\0${code}`)
      .digest("hex");
    await community.communityUpsertPasswordReset({
      email,
      codeHash,
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
      lastSentAt: new Date().toISOString(),
    });

    const out = await resetSvc.resetWithCode({ email, code, password: "newpass88" });
    assert.ok(out.token);
    const member = await community.communityGetMemberByEmail(email);
    assert.ok(member.password_hash);
    const { verifyPassword } = await import("./community-auth.js");
    assert.equal(await verifyPassword("newpass88", member.password_hash), true);
  });
});