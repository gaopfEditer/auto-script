import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { config } from "./config.js";
import {
  copyLeadChannelId,
  isCopyLeadAutoTradeChannel,
  leadIdFromCopyChannelId,
  loadCopyLeadFlagMap,
  parseCopyLeadBoolFlag,
  parseCopyLeadEntriesFromYaml,
  resolveCopyLeadFlags,
} from "./binance-copy-lead-flags.js";

const SAMPLE_YAML = `
leads:
  - id: "5221328836951983617"
    name: Eth孙满仓
    favorite: true
    autotrade: true
  - id: "5241753281755337728"
    name: 短线的king
    favorite: true
    autotrade: true
  - id: "5256864043517141504"
    name: 阿哲实记
    favorite: true
    autotrade: false
`;

describe("binance-copy-lead-flags", () => {
  it("parse yaml leads and bool flags", () => {
    const rows = parseCopyLeadEntriesFromYaml(SAMPLE_YAML);
    assert.equal(rows.length, 3);
    assert.equal(String(rows[0].id), "5221328836951983617");
    assert.equal(parseCopyLeadBoolFlag("yes"), true);
    assert.equal(parseCopyLeadBoolFlag(undefined), false);
  });

  it("resolveCopyLeadFlags merges card hints over yaml file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copy-flags-"));
    const yamlPath = path.join(dir, "binance_copy_trading_signals.yaml");
    fs.writeFileSync(yamlPath, SAMPLE_YAML, "utf8");
    const prev = config.binanceCopyTradingSignalsYaml;
    config.binanceCopyTradingSignalsYaml = yamlPath;
    try {
      const map = loadCopyLeadFlagMap({ force: true });
      assert.equal(map.get("5256864043517141504")?.autotrade, false);
      const flags = resolveCopyLeadFlags("5256864043517141504", { autotrade: true });
      assert.equal(flags.autotrade, true);
      assert.equal(resolveCopyLeadFlags("5256864043517141504").favorite, true);
    } finally {
      config.binanceCopyTradingSignalsYaml = prev;
    }
  });

  it("copy lead channel id helpers", () => {
    assert.equal(copyLeadChannelId("507"), "copy_lead_507");
    assert.equal(leadIdFromCopyChannelId("copy_lead_507"), "507");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "copy-flags-ch-"));
    const yamlPath = path.join(dir, "t.yaml");
    fs.writeFileSync(yamlPath, SAMPLE_YAML, "utf8");
    const prev = config.binanceCopyTradingSignalsYaml;
    config.binanceCopyTradingSignalsYaml = yamlPath;
    try {
      loadCopyLeadFlagMap({ force: true });
      assert.equal(isCopyLeadAutoTradeChannel("copy_lead_5221328836951983617"), true);
      assert.equal(isCopyLeadAutoTradeChannel("copy_lead_5256864043517141504"), false);
      assert.equal(isCopyLeadAutoTradeChannel("copy_lead_999"), false);
    } finally {
      config.binanceCopyTradingSignalsYaml = prev;
    }
  });
});