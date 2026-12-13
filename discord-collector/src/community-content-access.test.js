import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  applySigRankAccess,
  sanitizeDiscordMessageRows,
  isAoyingBloggerName,
  kolvipTop10BloggerNames,
  isTrialActive,
  trialWindowMs,
  isLoopbackApiRequest,
  resolveContentAccess,
} from "./community-content-access.js";
import { config } from "./config.js";

describe("community-content-access", () => {
  it("isAoyingBloggerName", () => {
    assert.equal(isAoyingBloggerName("熬鹰带单"), true);
    assert.equal(isAoyingBloggerName("胖猫"), false);
  });

  it("trial window", () => {
    const w = trialWindowMs();
    assert.ok(w >= 0);
    const start = Date.now() - 1000;
    assert.equal(isTrialActive(start), w > 0);
    assert.equal(isTrialActive(start - w - 1), false);
  });

  it("sanitizeDiscordMessageRows drops fresh rows", () => {
    const limited = {
      tier: "limited",
      vip: false,
      trialActive: false,
      trialEndsAt: null,
      trialMinutes: 30,
      limited: true,
    };
    const now = Date.now();
    const rows = [
      { messageId: "1", content: "old", createdAt: new Date(now - 48 * 3600 * 1000).toISOString() },
      { messageId: "2", content: "secret", createdAt: new Date(now - 1 * 3600 * 1000).toISOString(), hasCard: true },
    ];
    const { rows: kept, freshBlocked } = sanitizeDiscordMessageRows(rows, limited, "1444962339743989843");
    assert.equal(kept.length, 1);
    assert.equal(kept[0].messageId, "1");
    assert.ok(freshBlocked);
    assert.equal(freshBlocked.count, 1);
    assert.equal(freshBlocked.hasSignal, true);
  });

  it("rank access hides non-aoying copy", () => {
    const list = [
      { name: "熬鹰", ranked: true, sigSource: "binance_copy", sourceTag: "实时带单" },
      { name: "某某", ranked: true, sigSource: "binance_copy", sourceTag: "实时带单" },
      { name: "胖猫", ranked: true, sigSource: "kolvip", sourceTag: "巨鲸", rankedFlag: true },
    ];
    const top10 = kolvipTop10BloggerNames(list);
    assert.ok(top10.has("胖猫"));
    const limited = {
      tier: "limited",
      vip: false,
      trialActive: false,
      trialEndsAt: null,
      trialMinutes: config.communityGuestTrialMinutes,
      limited: true,
    };
    const out = applySigRankAccess({ list, min_count: 5 }, limited);
    assert.equal(out.list.length, 2);
    assert.ok(out.list.some((r) => r.name === "熬鹰"));
    assert.ok(!out.list.some((r) => r.name === "某某"));
  });

  it("isLoopbackApiRequest recognizes 127.0.0.1 host", () => {
    assert.equal(isLoopbackApiRequest({ headers: { host: "127.0.0.1:3851" } }), true);
    assert.equal(isLoopbackApiRequest({ headers: { host: "localhost:3851" } }), true);
    assert.equal(isLoopbackApiRequest({ headers: { host: "op.c.ezcoin.ink" } }), false);
  });

  it("loopback X-Member-Preview yields preview tier without token", async () => {
    const prev = config.communityTrustMemberPreview;
    config.communityTrustMemberPreview = false;
    try {
      const access = await resolveContentAccess(
        {
          headers: {
            host: "127.0.0.1:3851",
            "x-member-preview": "1",
          },
        },
        null,
      );
      assert.equal(access.tier, "preview");
      assert.equal(access.limited, false);
      const remote = await resolveContentAccess(
        {
          headers: {
            host: "op.c.ezcoin.ink",
            "x-member-preview": "1",
          },
        },
        null,
      );
      assert.equal(remote.tier, "limited");
      assert.equal(remote.limited, true);
    } finally {
      config.communityTrustMemberPreview = prev;
    }
  });

  it("loopback without member-preview header still yields preview tier", async () => {
    const access = await resolveContentAccess({ headers: { host: "localhost:3851" } }, null);
    assert.equal(access.tier, "preview");
    assert.equal(access.limited, false);
  });
});
