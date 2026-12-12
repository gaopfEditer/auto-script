import { normalizeBackfillDirection } from "./backfill-direction.js";
import { isTelegramCloseNoticeText } from "./telegram-backfill-timeline.js";

/** @param {string} preview */
function parseSideHintFromTelegramPreview(preview) {
  const t = String(preview ?? "");
  if (!t.trim()) return "";
  if (/市[价價]进空|市[价價]進空|市[价價]做空|進空|进空|做空/i.test(t)) return "空";
  if (/市[价價]进多|市[价價]進多|市[价價]做多|進多|进多|做多/i.test(t)) return "多";
  return "";
}

/**
 * @param {{
 *   direction?: unknown;
 *   directionNorm?: unknown;
 *   isShort?: boolean;
 *   inheritedSide?: string;
 *   evalSideDefault?: string;
 *   preview?: unknown;
 *   preferCloseNotice?: boolean;
 * }} input
 */
export function resolveTelegramSigSideLabel(input) {
  const preview = String(input.preview ?? "");
  const isCloseNotice =
    input.preferCloseNotice === true ||
    (Boolean(input.inheritedSide) && isTelegramCloseNoticeText(preview));

  const norm =
    normalizeBackfillDirection(input.directionNorm) ||
    normalizeBackfillDirection(input.direction);
  if (norm === "long") return "多";
  if (norm === "short") return "空";

  const inherited = String(input.inheritedSide ?? "").trim();
  if (isCloseNotice && (inherited === "多" || inherited === "空")) {
    return inherited;
  }

  const previewSide = parseSideHintFromTelegramPreview(preview);
  if (previewSide && !isCloseNotice) return previewSide;

  if (inherited === "多" || inherited === "空") return inherited;

  if (!isCloseNotice) {
    if (input.isShort === true) return "空";
    if (input.isShort === false) return "多";
  }

  const def = String(input.evalSideDefault ?? "").trim().toLowerCase();
  if (def === "long") return "多";
  if (def === "short") return "空";
  return "";
}