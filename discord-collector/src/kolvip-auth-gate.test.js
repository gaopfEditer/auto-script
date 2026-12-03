import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  kolvipTokenFingerprint,
  pauseKolvipAuth,
  clearKolvipAuthPause,
  isKolvipAuthPaused,
  maybeResumeKolvipAuth,
} from "./kolvip-auth-gate.js";

describe("kolvip-auth-gate", () => {
  beforeEach(() => clearKolvipAuthPause());

  it("fingerprints without exposing the token", () => {
    const fp = kolvipTokenFingerprint("secret-token-value");
    assert.equal(fp.length, 16);
    assert.notEqual(fp, "secret-token-value");
    assert.equal(kolvipTokenFingerprint("secret-token-value"), fp);
    assert.notEqual(kolvipTokenFingerprint("other-token-value"), fp);
  });

  it("stays paused on the same token and resumes when it changes", () => {
    const a = kolvipTokenFingerprint("old-token");
    const b = kolvipTokenFingerprint("new-token");
    pauseKolvipAuth("登录已失效", a);
    assert.equal(isKolvipAuthPaused(), true);
    assert.equal(maybeResumeKolvipAuth(a), false);
    assert.equal(isKolvipAuthPaused(), true);
    assert.equal(maybeResumeKolvipAuth(b), true);
    assert.equal(isKolvipAuthPaused(), false);
  });
});
