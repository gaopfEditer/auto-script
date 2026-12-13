import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isKolvipSigEmptyBloggerMessage,
  isKolvipSigRateLimitMessage,
} from "./kolvip-sig-sync.js";

describe("kolvip-sig-sync rate limit", () => {
  it("detects kolvip throttle message", () => {
    assert.equal(isKolvipSigRateLimitMessage("请求太频繁，请稍后再试"), true);
    assert.equal(isKolvipSigRateLimitMessage("这位博主这段时间还没有单子"), false);
  });

  it("detects empty-window blogger message", () => {
    assert.equal(isKolvipSigEmptyBloggerMessage("这位博主这段时间还没有单子"), true);
    assert.equal(isKolvipSigEmptyBloggerMessage("请求太频繁，请稍后再试"), false);
  });
});