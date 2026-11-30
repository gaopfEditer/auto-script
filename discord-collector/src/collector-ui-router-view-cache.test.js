import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { collectorRouterViewKey } from "../collector-ui-vue/src/lib/routerViewCache.js";

describe("collectorRouterViewKey", () => {
  it("uses stable keys for Discord tabs", () => {
    assert.equal(
      collectorRouterViewKey({ name: "show-messages", fullPath: "/show/messages" }, 3),
      "show-persist",
    );
    assert.equal(collectorRouterViewKey({ name: "cards", fullPath: "/cards" }, 1), "cards-persist");
  });

  it("bumps epoch for non-cached routes", () => {
    assert.equal(
      collectorRouterViewKey({ name: "debug", fullPath: "/debug" }, 2),
      "2:/debug",
    );
  });
});