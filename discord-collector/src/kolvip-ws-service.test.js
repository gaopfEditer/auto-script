import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  kolvipWebSocketUrl,
  kolvipWsConnectOptions,
  parseKolvipWsFrame,
  kolvipWsClientPingPayload,
  kolvipWsRetryDelayMs,
  kolvipWsShouldStopRetrying,
  nextKolvipWsRetryPauseMs,
} from "./kolvip-ws-service.js";

describe("kolvip-ws-service", () => {
  it("builds ws url from api base", () => {
    const url = kolvipWebSocketUrl("abc.token");
    assert.match(url, /^wss:\/\/kolvip\.vip\/api-v1\/webu\/ws\?token=/);
    assert.ok(url.includes(encodeURIComponent("abc.token")));
  });

  it("ws connect options include browser Origin headers", () => {
    const opt = kolvipWsConnectOptions("abc.token");
    assert.ok(opt.url.includes("abc.token"));
    assert.match(opt.headers.Origin, /^https:\/\/kolvip\.vip/);
    assert.match(opt.headers["User-Agent"], /Chrome/);
  });

  it("parses msg frame", () => {
    const frame = parseKolvipWsFrame({
      type: "msg",
      data: {
        id: 99,
        channel_id: 16,
        author: "test",
        text: "BTC long",
        images: [],
        files: [],
        time: 1700000000000,
      },
    });
    assert.equal(frame.kind, "message");
    if (frame.kind === "message") {
      assert.equal(frame.kolvipChannelId, "16");
      assert.equal(frame.message.dataId, "99");
      assert.equal(frame.message.text, "BTC long");
    }
  });

  it("treats official server hb/pong and client ping as heartbeat", () => {
    assert.equal(parseKolvipWsFrame({ type: "hb" }).kind, "heartbeat");
    assert.equal(parseKolvipWsFrame({ type: "pong" }).kind, "heartbeat");
    assert.equal(parseKolvipWsFrame({ type: "ping" }).kind, "heartbeat");
    assert.equal(kolvipWsClientPingPayload(), '{"type":"ping"}');
  });

  it("uses official reconnect backoff 0.5s then 2/4/8/15s", () => {
    assert.equal(kolvipWsRetryDelayMs(1), 500);
    assert.equal(kolvipWsRetryDelayMs(2), 2000);
    assert.equal(kolvipWsRetryDelayMs(5), 15000);
    assert.equal(kolvipWsRetryDelayMs(9), 15000);
  });

  it("stops reconnecting after 5 abnormal retries", () => {
    assert.equal(kolvipWsShouldStopRetrying(4, 5), false);
    assert.equal(kolvipWsShouldStopRetrying(5, 5), true);
    assert.equal(kolvipWsShouldStopRetrying(6, 5), true);
  });

  it("picks a later re-check pause between 10 and 30 minutes by default", () => {
    const a = nextKolvipWsRetryPauseMs(() => 0);
    const b = nextKolvipWsRetryPauseMs(() => 1);
    assert.ok(a >= 10 * 60_000);
    assert.ok(b <= 30 * 60_000);
    assert.ok(b >= a);
  });

  it("parses official msgs batch frames", () => {
    const frame = parseKolvipWsFrame({
      type: "msgs",
      data: [
        { id: 1, channel_id: 16, author: "a", text: "x", images: [], files: [], time: 1 },
        { id: 2, channel_id: 1, author: "b", text: "y", images: [], files: [], time: 2 },
      ],
    });
    assert.equal(frame.kind, "messages");
    if (frame.kind === "messages") {
      assert.equal(frame.messages.length, 2);
      assert.equal(frame.messages[0].kolvipChannelId, "16");
      assert.equal(frame.messages[1].kolvipChannelId, "1");
    }
  });
});
