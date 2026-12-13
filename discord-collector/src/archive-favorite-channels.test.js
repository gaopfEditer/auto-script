import test from "node:test";
import assert from "node:assert/strict";
import {
  archiveCardMatchesFavoriteChannels,
  truthyProfileFavorite,
} from "./archive-favorite-channels.js";

test("truthyProfileFavorite", () => {
  assert.equal(truthyProfileFavorite(true), true);
  assert.equal(truthyProfileFavorite("yes"), true);
  assert.equal(truthyProfileFavorite(false), false);
});

test("archiveCardMatchesFavoriteChannels telegram and copy_lead", () => {
  const ids = new Set(["-1001766481463", "copy_lead_5230099962881911809"]);
  assert.equal(
    archiveCardMatchesFavoriteChannels(
      { channelId: "-1001766481463", sourceType: "telegram" },
      ids,
    ),
    true,
  );
  assert.equal(
    archiveCardMatchesFavoriteChannels(
      {
        channelId: "copy_lead_5230099962881911809",
        sourceType: "python-ai-operate:binance",
      },
      ids,
    ),
    true,
  );
  assert.equal(
    archiveCardMatchesFavoriteChannels({ channelId: "-1009999999999", sourceType: "telegram" }, ids),
    false,
  );
});