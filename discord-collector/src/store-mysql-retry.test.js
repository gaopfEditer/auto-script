import assert from "node:assert/strict";
import test from "node:test";

import { tryOpenStoreWithRetry } from "./store.js";

test("tryOpenStoreWithRetry stays offline after retries against a closed port", async () => {
  const lines = [];
  const log = {
    info: (m) => lines.push(String(m)),
    warn: (m) => lines.push(String(m)),
    error: (m) => lines.push(String(m)),
  };
  const started = Date.now();
  const result = await tryOpenStoreWithRetry(
    { host: "127.0.0.1", port: 1, user: "root", password: "", database: "discord_collector" },
    log,
    { attempts: 2, delayMs: 200 },
  );
  assert.equal(result.offline, true);
  assert.equal(result.store.offline, true);
  assert.ok(Date.now() - started >= 200);
  assert.ok(lines.some((l) => l.includes("重试")));
});
