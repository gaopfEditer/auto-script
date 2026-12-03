import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  KOLVIP_BROWSER_USER_AGENT,
  kolvipBrowserHttpHeaders,
  kolvipBrowserOrigin,
  kolvipBrowserWsHeaders,
} from "./kolvip-browser-client.js";

describe("kolvip-browser-client", () => {
  it("sets Origin/Referer/User-Agent like Chrome /web", () => {
    const h = kolvipBrowserHttpHeaders();
    assert.equal(h.Accept, "application/json");
    assert.equal(h.Origin, kolvipBrowserOrigin());
    assert.match(h.Referer, /^https:\/\/kolvip\.vip/);
    assert.match(h["User-Agent"], /Chrome/);
    assert.equal(h["User-Agent"], KOLVIP_BROWSER_USER_AGENT);
  });

  it("merges extra HTTP headers", () => {
    const h = kolvipBrowserHttpHeaders({ "x-wtoken": "t", "Content-Type": "application/json" });
    assert.equal(h["x-wtoken"], "t");
    assert.equal(h.Origin, kolvipBrowserOrigin());
  });

  it("WS headers include Origin", () => {
    const ws = kolvipBrowserWsHeaders();
    assert.equal(ws.Origin, kolvipBrowserOrigin());
    assert.equal(ws["User-Agent"], KOLVIP_BROWSER_USER_AGENT);
    assert.equal(ws.Referer, undefined);
  });
});