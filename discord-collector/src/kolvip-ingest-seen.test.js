import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { maxKolvipSeenDataId } from "./kolvip-ingest.js";

describe("maxKolvipSeenDataId", () => {
  it("returns the global max data id used by official catchUp", () => {
    assert.equal(maxKolvipSeenDataId(null), 0);
    assert.equal(
      maxKolvipSeenDataId({
        1: { ids: ["10", "30"] },
        16: { ids: ["25", "40"] },
      }),
      40
    );
  });
});
