<script setup>
import { computed } from "vue";
import { RouterLink } from "vue-router";
import {
  cardExecution,
  outcomeLabel,
  cardHasCompletedEvaluation,
  cardProfitBadge,
  resolveCardEvalOutcome,
  formatCardId,
  maskProfitPercentText,
} from "../lib/signalExecution.js";
import { resolveCardSourceLink } from "../lib/cardSourceLink.js";
import { cardSourcePostUrl } from "../lib/cardSourcePostUrl.js";
import {
  formatCopyCardAddOnMarker,
  isCopyArchiveCard,
} from "../lib/cardArchiveCopyMerge.js";

const props = defineProps({
  /** @type {import("vue").PropType<Record<string, unknown>>} */
  card: { type: Object, required: true },
  clickable: { type: Boolean, default: false },
  showChannel: { type: Boolean, default: false },
  /** 隐藏频道/KOL 名称（显示 *****） */
  hideKolName: { type: Boolean, default: false },
  /** 同一天补仓叠加：{ extraLegs, latestAtMs, legDepth, legDelta } */
  copyAddOn: { type: Object, default: null },
  /** 本笔后持仓腿数（开+/部分平-），非累计补仓笔数 */
  copyLegDepth: { type: Number, default: null },
  /** channel_profiles / 币安带单 yaml 的 favorite 频道 */
  favorite: { type: Boolean, default: false },
});

const emit = defineEmits(["click"]);

/** @param {Record<string, unknown>} card */
function cardTitle(card) {
  const ex = cardExecution(/** @type {import("../lib/discordSignalApi.js").SignalCard} */ (card));
  if (ex.symbol) return ex.symbol.replace(/^\$/, "");
  const sym = String(card.symbol ?? "").trim();
  if (sym) return sym.replace(/USDT$/i, "").replace(/^\$/, "");
  const p = card.parsedJson;
  if (p && typeof p === "object") {
    const fromParsed = String(
      /** @type {Record<string, unknown>} */ (p).symbol ??
        /** @type {Record<string, unknown>} */ (p).asset ??
        ""
    ).trim();
    if (fromParsed) return fromParsed.replace(/^\$/, "");
  }
  return "";
}

/** @param {string} type */
function actionTypeLabel(type) {
  switch (String(type)) {
    case "new":
      return "新开仓";
    case "continue":
      return "持仓更新";
    case "toend":
      return "临近目标";
    case "end":
      return "已结束";
    default:
      return "";
  }
}

/** paste / coin-watch 卡片：用结构化信号，不用文稿全文 */
/** @param {Record<string, unknown>} card */
function pasteStructuredBody(card) {
  const p = card.parsedJson;
  if (!p || typeof p !== "object") return "";
  const parsed = /** @type {Record<string, unknown>} */ (p);
  if (!parsed.paste && !parsed.coinWatch) return "";

  const ex = cardExecution(/** @type {import("../lib/discordSignalApi.js").SignalCard} */ (card));
  /** @type {string[]} */
  const lines = [];
  const typeLabel = actionTypeLabel(String(parsed.actionType ?? "new"));
  if (typeLabel) lines.push(typeLabel);
  if (ex.direction) lines.push(String(ex.direction));
  const band = /** @type {Record<string, unknown>} */ (parsed.coinWatch ?? {}).bandPct;
  if (band) lines.push(`监听 ±${band}%`);
  if (ex.planned?.entryPrice) lines.push(`入场 ${ex.planned.entryPrice}`);
  const tps = Array.isArray(ex.planned?.takeProfitPrices)
    ? ex.planned.takeProfitPrices.filter(Boolean)
    : [];
  if (tps.length) lines.push(`止盈 ${tps.join(" / ")}`);
  if (ex.planned?.stopLossPrice) lines.push(`止损 ${ex.planned.stopLossPrice}`);
  const note = String(parsed.description ?? "").trim();
  if (note) lines.push(`备注 ${note.slice(0, 120)}`);
  return lines.join("\n");
}

/** @param {Record<string, unknown>} card */
function cardBody(card) {
  const structured = pasteStructuredBody(card);
  if (structured) return structured;

  const styles = /** @type {Record<string, string>} */ (card.cardsByStyle ?? {});
  const first = Object.keys(styles)[0];
  if (first && styles[first]) return styles[first];
  return String(card.rawContent ?? "");
}

/** @param {Record<string, unknown>} card */
function isExpired(card) {
  if (card.status === "expired") return true;
  if (!card.expiresAt) return false;
  return new Date(String(card.expiresAt)).getTime() <= Date.now();
}

/** @param {Record<string, unknown>} card */
function isActive(card) {
  return card.status !== "expired" && !isExpired(card);
}

/** @param {Record<string, unknown>} card */
function cardHasEvaluation(card) {
  return cardHasCompletedEvaluation(card);
}

/** @param {Record<string, unknown>} card */
function cardEvalProfitBadge(card) {
  return cardProfitBadge(card);
}

const title = computed(() => cardTitle(props.card));
const body = computed(() => cardBody(props.card));
const active = computed(() => isActive(props.card));
const evaluated = computed(() => cardHasEvaluation(props.card));
const profitBadge = computed(() => {
  const badge = cardEvalProfitBadge(props.card);
  if (!badge) return null;
  if (!props.hideKolName) return badge;
  return { ...badge, text: maskProfitPercentText(badge.text) };
});
const sourceLink = computed(() => resolveCardSourceLink(props.card));
const sourcePostUrl = computed(() => cardSourcePostUrl(props.card));
const channelLabel = computed(() => {
  const name = String(props.card.channelName ?? "").trim();
  if (!name) return "";
  return props.hideKolName ? "*****" : name;
});
const sourceDisplayName = computed(() => {
  const name = sourceLink.value?.displayName || "";
  if (!name) return "";
  return props.hideKolName ? "*****" : name;
});
const exec = computed(() =>
  cardExecution(/** @type {import("../lib/discordSignalApi.js").SignalCard} */ (props.card))
);
const displayTime = computed(() => {
  const raw = props.card.signalAt ?? props.card.createdAt;
  if (!raw) return "";
  const d = new Date(String(raw));
  return Number.isNaN(d.getTime()) ? String(raw) : d.toLocaleString("zh-CN");
});
const copyAddOnLabel = computed(() => formatCopyCardAddOnMarker(props.copyAddOn));
const effectiveCopyLegDepth = computed(() => {
  const fromProp = Number(props.copyLegDepth);
  if (Number.isFinite(fromProp) && fromProp >= 0) return fromProp;
  const fromMerge = Number(props.copyAddOn?.legDepth);
  if (Number.isFinite(fromMerge) && fromMerge >= 0) return fromMerge;
  return null;
});
const showCopyLegDepth = computed(
  () => isCopyArchiveCard(props.card) && effectiveCopyLegDepth.value != null,
);
const copyAddOnTitle = computed(() => {
  const d = Number(props.copyAddOn?.legDelta);
  if (Number.isFinite(d) && d !== 0) {
    return d > 0 ? `补仓 +${d} 腿` : `减仓 ${d} 腿`;
  }
  const extra = Number(props.copyAddOn?.extraLegs);
  if (Number.isFinite(extra) && extra > 0) return `同一天叠 ${extra} 笔开仓`;
  return "跟单叠腿";
});

function onClick() {
  if (props.clickable) emit("click");
}
</script>

<template>
  <article
    class="signal-card"
    :class="{
      inactive: !active,
      manual: card.isManual,
      clickable,
      favorite,
    }"
    @click="onClick"
  >
    <header class="signal-card-top">
      <div class="signal-card-top-left">
        <span v-if="formatCardId(card.id)" class="signal-card-id">{{ formatCardId(card.id) }}</span>
        <span class="signal-card-symbol">{{ title || "—" }}</span>
        <span class="signal-card-status" :class="active ? 'on' : 'off'">
          {{ active ? "有效" : "已失效" }}
        </span>
        <span v-if="showChannel && channelLabel" class="signal-card-channel-tag">
          {{ channelLabel }}
        </span>
        <RouterLink
          v-if="sourceLink"
          class="signal-card-source-tag"
          :class="sourceLink.kind"
          :to="sourceLink.to"
          :title="hideKolName ? '打开来源' : `打开来源：${sourceLink.title}`"
          @click.stop
        >
          {{ sourceLink.label }} · {{ sourceDisplayName }}
        </RouterLink>
        <span v-if="card.isManual" class="signal-card-manual-tag">手动</span>
        <span
          v-if="resolveCardEvalOutcome(card) !== 'pending' || profitBadge || evaluated"
          class="signal-card-eval-tags"
        >
          <span
            v-if="resolveCardEvalOutcome(card) !== 'pending'"
            class="signal-card-outcome-tag"
            :class="resolveCardEvalOutcome(card) === 'take_profit' ? 'tp' : 'sl'"
          >{{ outcomeLabel(resolveCardEvalOutcome(card)) }}</span>
          <span
            v-if="profitBadge"
            class="signal-card-profit-tag"
            :class="{ gain: profitBadge.gain, loss: profitBadge.loss }"
          >{{ profitBadge.text }}<template v-if="showCopyLegDepth && effectiveCopyLegDepth > 0"> ({{ effectiveCopyLegDepth }})</template></span>
          <span
            v-else-if="showCopyLegDepth"
            class="signal-card-profit-tag copy-leg-depth-only"
            :title="'当前持仓叠腿数（开仓+、部分平仓−）'"
          >({{ effectiveCopyLegDepth }})</span>
          <span
            v-else-if="evaluated"
            class="signal-card-outcome-tag noted"
          >已评价</span>
        </span>
      </div>
    </header>
    <div class="signal-card-time-row">
      <span class="signal-card-time">{{ displayTime }}</span>
      <span
        v-if="copyAddOnLabel"
        class="signal-card-copy-addon"
        :title="copyAddOnTitle"
      >{{ copyAddOnLabel }}</span>
      <a
        v-if="sourcePostUrl"
        class="signal-card-post-link"
        :href="sourcePostUrl"
        target="_blank"
        rel="noopener noreferrer"
        title="在新标签页打开原帖"
        @click.stop
      >原帖</a>
    </div>
    <pre v-if="body" class="signal-card-body">{{ body }}</pre>
  </article>
</template>

<style scoped>
@import "../styles/signal-card-theme.css";

.signal-card.clickable {
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.signal-card.clickable:hover {
  border-color: #5865f2;
  background: rgba(88, 101, 242, 0.08);
}
.signal-card.favorite {
  background: #d7f5df;
  border-color: #7dcea0;
}
.signal-card.favorite .signal-card-symbol {
  color: #14532d;
}
.signal-card.favorite .signal-card-id {
  color: #1d4f91;
}
.signal-card.favorite .signal-card-body {
  color: #1f2933;
}
.signal-card.favorite .signal-card-time {
  color: #3f6b52;
}
.signal-card.favorite .signal-card-channel-tag {
  background: rgba(20, 83, 45, 0.12);
  color: #14532d;
}
.signal-card.favorite .signal-card-status.on {
  color: #157a3a;
}
.signal-card.favorite .signal-card-status.off {
  color: #4b6354;
}
.signal-card.favorite .signal-card-copy-addon {
  color: #8a5a00;
}
.signal-card.favorite .signal-card-post-link {
  color: #0b5cad;
}
.signal-card.favorite.clickable:hover {
  background: #c6efd2;
  border-color: #3d9a62;
}
.signal-card-channel-tag {
  font-size: 0.6rem;
  padding: 0.05rem 0.3rem;
  border-radius: 3px;
  background: rgba(88, 101, 242, 0.18);
  color: #aeb4ff;
  max-width: 8rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.signal-card-source-tag {
  font-size: 0.6rem;
  padding: 0.05rem 0.35rem;
  border-radius: 3px;
  text-decoration: none;
  max-width: 12rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid transparent;
}
.signal-card-source-tag.article {
  background: rgba(87, 242, 135, 0.12);
  color: #57f287;
  border-color: rgba(87, 242, 135, 0.35);
}
.signal-card-source-tag.youtube {
  background: rgba(255, 92, 92, 0.12);
  color: #ff8e8e;
  border-color: rgba(255, 92, 92, 0.35);
}
.signal-card-source-tag:hover {
  filter: brightness(1.15);
  text-decoration: underline;
}
.signal-card-time-row {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  flex-wrap: wrap;
}
.signal-card-copy-addon {
  font-size: 0.68rem;
  font-weight: 600;
  color: #f0b90b;
  letter-spacing: 0.01em;
}
.signal-card-post-link {
  font-size: 0.68rem;
  color: #57a6ff;
  text-decoration: none;
}
.signal-card-post-link:hover {
  text-decoration: underline;
}
.signal-card-eval-tags {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}
.signal-card-profit-tag {
  font-size: 0.6rem;
  padding: 0.05rem 0.3rem;
  border-radius: 3px;
  background: rgba(148, 155, 164, 0.15);
  color: #949ba4;
  font-weight: 600;
}
.signal-card-profit-tag.gain {
  background: rgba(73, 229, 122, 0.15);
  color: #49e57a;
}
.signal-card-profit-tag.loss {
  background: rgba(243, 134, 136, 0.15);
  color: #f38688;
}
</style>
