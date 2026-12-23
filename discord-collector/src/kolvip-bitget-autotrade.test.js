import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  defaultKolvipBitgetAutotradePath,
  isKolvipAutotradeChannelBlocked,
  listKolvipAutotradeChannelIds,
  listKolvipAutotradeDenyChannelIds,
  loadKolvipBitgetAutotrade,
} from "./kolvip-bitget-autotrade.js";

const _dir = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ENABLED = path.join(_dir, "..", "config", "kolvip-autotrade.fixture-enabled.json");
const LIVE_CONFIG = defaultKolvipBitgetAutotradePath();

const KOLVIP_CHANNELS = [
  "kolvip-scan-39",
  "1444967575858581545",
  "kolvip-scan-13",
  "1559133861617602630",
  "kolvip-scan-33",
  "kolvip-scan-37",
  "1444967547169669160",
  "kolvip-scan-31",
  "kolvip-scan-27",
];

describe("kolvip-bitget-autotrade", () => {
  it("生产配置关闭巨鲸自动下单", () => {
    const cfg = loadKolvipBitgetAutotrade(LIVE_CONFIG);
    assert.equal(cfg.enabled, false);
  });

  it("enabled=false 时名单为空，但拒单列表仍含 autoTradeChannelIds 与 channels 并集", () => {
    assert.deepEqual(listKolvipAutotradeChannelIds(), []);
    const deny = listKolvipAutotradeDenyChannelIds(LIVE_CONFIG);
    for (const id of KOLVIP_CHANNELS) {
      assert.equal(deny.includes(id), true, `deny 缺少 ${id}`);
      assert.equal(isKolvipAutotradeChannelBlocked(id, LIVE_CONFIG), true);
    }
  });

  it("fixture enabled 时白名单列出配置的巨鲸频道", () => {
    const enabled = loadKolvipBitgetAutotrade(FIXTURE_ENABLED);
    assert.equal(enabled.enabled, true);
    const ids = listKolvipAutotradeDenyChannelIds(FIXTURE_ENABLED);
    for (const id of KOLVIP_CHANNELS) {
      assert.equal(ids.includes(id), true, `配置应含 ${id}`);
    }
    assert.equal(isKolvipAutotradeChannelBlocked("kolvip-scan-39", FIXTURE_ENABLED), false);
  });

  it("非巨鲸频道不受拒单影响", () => {
    assert.equal(isKolvipAutotradeChannelBlocked("1444963372134301827", LIVE_CONFIG), false);
    assert.equal(isKolvipAutotradeChannelBlocked("-1001720924085", LIVE_CONFIG), false);
  });
});