import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  analyzeCommunityAccessEvents,
  classifyCommunityAccessUa,
  communityAccessSessionFp,
  shouldLogCommunityAccess,
  createCommunityAccessMonitor,
  COMMUNITY_ACCESS_HIGH_RATE_PER_MIN,
} from "./community-access-monitor.js";

const root = path.dirname(fileURLToPath(import.meta.url));

describe("community-access-monitor", () => {
  it("classifies script vs browser UA and never echoes a token as the fingerprint", () => {
    assert.equal(classifyCommunityAccessUa("curl/8.0"), "script");
    assert.equal(classifyCommunityAccessUa("python-requests/2.32"), "script");
    assert.equal(classifyCommunityAccessUa(""), "empty");
    assert.equal(
      classifyCommunityAccessUa(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/120.0.0.0",
      ),
      "browser",
    );
    const fp = communityAccessSessionFp("super-secret-token-value");
    assert.equal(fp.length, 16);
    assert.ok(!fp.includes("secret"));
    assert.equal(communityAccessSessionFp(""), "");
  });

  it("logs API and app pages, skips assets and health", () => {
    assert.equal(shouldLogCommunityAccess({ method: "GET", path: "/api/community/feed" }), true);
    assert.equal(shouldLogCommunityAccess({ method: "GET", path: "/api/cards" }), true);
    assert.equal(shouldLogCommunityAccess({ method: "GET", path: "/community" }), true);
    assert.equal(shouldLogCommunityAccess({ method: "GET", path: "/api/health" }), false);
    assert.equal(shouldLogCommunityAccess({ method: "GET", path: "/assets/index-abc.js" }), false);
    assert.equal(shouldLogCommunityAccess({ method: "GET", path: "/api/community/admin/behavior" }), false);
  });

  it("flags high-rate, scripted, and anonymous repeat reads", () => {
    const now = Date.parse("2026-12-03T06:00:00+08:00");
    const burst = [];
    for (let i = 0; i < COMMUNITY_ACCESS_HIGH_RATE_PER_MIN + 2; i += 1) {
      burst.push({
        ts: now + i * 200,
        ip: "203.0.113.9",
        path: "/api/community/feed",
        method: "GET",
        status: 200,
        memberId: null,
        sessionFp: "",
        uaKind: "script",
        userAgent: "curl/8.0",
      });
    }
    const out = analyzeCommunityAccessEvents(burst, { now: now + 60_000, windowMs: 3_600_000 });
    assert.ok(out.summary.flagged > 0);
    assert.ok(out.anomalies[0].flags.includes("高频"));
    assert.ok(out.anomalies[0].flags.includes("脚本特征"));
    assert.ok(out.hourly.length >= 1);
  });

  const dbPath = path.join(root, "..", "data", `community-access-test-${process.pid}.sqlite`);
  const mon = createCommunityAccessMonitor({ dbPath, log: { warn() {}, info() {} } });
  after(() => {
    mon.close();
    try {
      fs.unlinkSync(dbPath);
    } catch {
      /* ignore */
    }
  });

  it("persists events and returns analysis without storing tokens", () => {
    const now = Date.now();
    mon.record({
      ts: now,
      method: "GET",
      path: "/api/cards",
      status: 200,
      durationMs: 12,
      ip: "198.51.100.10",
      memberId: 7,
      sessionFp: communityAccessSessionFp("tok-should-not-appear"),
      uaKind: "browser",
      userAgent: "Mozilla/5.0 Chrome/120",
    });
    const out = mon.analyze({ now: now + 1000, windowMs: 60_000 });
    assert.equal(out.summary.total, 1);
    assert.equal(out.collecting, true);
    const blob = JSON.stringify(out);
    assert.ok(!blob.includes("tok-should-not-appear"));
  });
});
