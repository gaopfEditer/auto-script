<script setup>
import {
  ref,
  reactive,
  computed,
  shallowRef,
  onMounted,
  onUnmounted,
  onActivated,
  onDeactivated,
  watch,
  nextTick,
  provide,
} from "vue";
import { RouterLink, useRoute, useRouter } from "vue-router";
import ShowMessagePane from "../components/ShowMessagePane.vue";
import OiReportQueuePane from "../components/OiReportQueuePane.vue";
import SignalCardRail from "../components/SignalCardRail.vue";
import KolvipSigRankPane from "../components/KolvipSigRankPane.vue";
import KolvipSigBloggerDetailPane from "../components/KolvipSigBloggerDetailPane.vue";
import {
  useKolvipSig,
  normalizeBloggerLabel,
  resolveBloggerName,
} from "../composables/useKolvipSig.js";
import { useCollectorSocket } from "../composables/useCollectorSocket.js";
import { useViewRouteActive } from "../composables/useViewRouteActive.js";
import {
  fetchGuilds,
  fetchChannels,
  fetchChannelMessages,
  fetchCdpActiveChannel,
  fetchDiscordContext,
  fetchGuildMessagesSnapshot,
  fetchShowDiscordGroups,
  navigateDiscordChannel,
  scrollDiscordChannelHistory,
  warmChannelShowHistory,
  kolvipChannelCatchup,
} from "../lib/discordApi.js";
import { fetchSignalConfig, isSignalChannelId } from "../lib/discordSignalApi.js";
import { fetchChannelStripStats } from "../lib/cardEvalApi.js";
import {
  fetchShowLayoutFromServer,
  hasRemoteLayoutSeeded,
  isLocalShowClient,
  markRemoteLayoutSeeded,
  putShowLayoutToServer,
} from "../lib/showLayoutSync.js";
import {
  channelRowToClient,
  channelDisplayName,
  channelIdLabel,
  channelIdShort,
  countNewIncomingMessages,
  guildRowToClient,
  hasChannelAlias,
  isChannelPinned,
  isPlaceholderChannelName,
  mergeChannelMessages,
  filterMessagesForChannel,
  isolateShowChannelMessages,
  messageContentPreview,
  formatChannelPreviewTime,
  normalizeShowAvatarUrl,
  upsertChannelItem,
  buildChannelListSections,
  normalizeChannelGroups,
  newChannelGroupId,
} from "../lib/discordShow.js";
import { resetAttachmentImgDeadCache } from "../lib/showAttachmentImages.js";
import { fetchOiReportQueue } from "../lib/oiReportQueueApi.js";
import MemberLockOverlay from "../components/MemberLockOverlay.vue";
import { useMembership } from "../composables/useMembership.js";
import { useHideKolName } from "../composables/useHideKolName.js";
import { SHOW_RESET_HOME_EVENT } from "../lib/showNav.js";
import { useDeployLoginGate } from "../composables/useDeployLoginGate.js";

defineOptions({ name: "ShowView" });

const kolvipSig = useKolvipSig();
const viewRouteActive = useViewRouteActive();
const route = useRoute();
const { canViewMemberContent } = useMembership();
const { hideKolControlVisible, hideKolName, namesHidden, toggleHideKol, maskKolChannelLabel } = useHideKolName();
const router = useRouter();
provide("kolvipSig", kolvipSig);
/** 部署版：频道详情需登录；本地构建不启用 */
const deployLoginGate = useDeployLoginGate();

const SHOW_CACHE_KEY = "discord-collector.show.v1";
const SHOW_LAYOUT_KEY = "discord-collector.show.layout.v1";
const SHOW_CACHE_VERSION = 8;
const MAX_MSGS_PER_CHANNEL = 400;
const SHOW_RETENTION_DAYS = 7;
const SHOW_RETENTION_MS = SHOW_RETENTION_DAYS * 86400000;
const SHOW_SNAPSHOT_DAYS = 7;
/** WS 消息批次合并后再刷 UI，避免 msg-row 高频重绘 */
const SHOW_WS_BATCH_DEBOUNCE_MS = 3000;
const SHOW_WS_BATCH_MAX_WAIT_MS = 8000;
/** KeepAlive 后台积压 WS 行数上限，防长会话内存涨 */
const SHOW_WS_PENDING_ROWS_CAP = 2500;
const SHOW_CACHE_DEBOUNCE_MS = 2500;
/** 默认固定服务器（…504831）；guild-rail 隐藏时不可切换 */
const DEFAULT_SHOW_GUILD_ID = "1444959079209504831";
const SHOW_GUILD_RAIL = false;

/** @typedef {{ guildId: string, name: string, iconUrl: string, channelCount: number }} GuildItem */
/** @typedef {{ channelId: string, guildId: string, name: string, iconUrl?: string, lastMessagePreview: string, lastMessageAtMs: number }} ChannelItem */

const guilds = ref(/** @type {GuildItem[]} */ ([]));
/** @type {Record<string, ChannelItem[]>} */
const channelsByGuild = reactive({});
/** @type {Record<string, Record<string, unknown>[]>} */
const messagesByChannelId = reactive({});
/** 本地频道别名（channelId → 自定义名称），仅存浏览器 */
const channelAliases = reactive(/** @type {Record<string, string>} */ ({}));
/** 各服务器内置顶频道（guildId → channelId[]，顺序即置顶顺序） */
const pinnedChannelsByGuild = reactive(/** @type {Record<string, string[]>} */ ({}));
/** 各服务器频道自定义分组（guildId → 分组列表），仅存 localStorage */
const channelGroupsByGuild = reactive(/** @type {Record<string, import('../lib/discordShow.js').ChannelGroup[]>} */ ({}));
/** 各服务器未分组频道顺序（guildId → channelId[]） */
const ungroupedOrderByGuild = reactive(/** @type {Record<string, string[]>} */ ({}));
/** channelId → 未读条数（Gateway 实时推送） */
const unreadCountByChannelId = reactive(/** @type {Record<string, number>} */ ({}));

const selectedGuildId = ref(DEFAULT_SHOW_GUILD_ID);
/** @type {import('vue').Ref<ChannelItem | null>} */
const selectedChannel = ref(null);
/** 形态/OI 5 分钟报告队列：排在频道列表最上方，点击后在主栏打开 */
const reportQueueOpen = ref(false);
const reportQueueLoading = ref(false);
const reportQueuePreview = ref("");
const reportQueueCount = ref(0);
const reportQueueError = ref("");
const reportQueueReloadToken = ref(0);
/** @type {ReturnType<typeof setInterval> | null} */
let reportQueueTimer = null;
/** CDP Discord 页签当前频道（由 meta / WS 推送同步） */
const cdpActiveChannelId = ref("");
const cdpActiveGuildId = ref("");

const renamingChannelId = ref("");
const renameDraft = ref("");
const renamingGroupId = ref("");
const renameGroupDraft = ref("");
const renameInputEl = ref(/** @type {HTMLInputElement | null} */ (null));

const loadingGuilds = ref(true);
const loadingChannels = ref(false);
const channelMessagesLoading = ref(false);
const channelOlderLoading = ref(false);
/** @type {Record<string, boolean>} */
const channelHasMoreOlder = reactive({});
/** @type {Record<string, number>} */
const channelOlderLoadAt = reactive({});
const LOAD_OLDER_COOLDOWN_MS = 1_800;
const LOAD_OLDER_PAGE_SIZE = 50;
/** 切频道后请求服务端预热（已刷新则只读 MySQL，不重复 CDP） */
const CHANNEL_HISTORY_WARMUP_START_DELAY_MS = 450;
/** 无键盘/鼠标操作超过该时间后滚到最新消息 */
const SHOW_IDLE_JUMP_BOTTOM_MS = 5 * 60 * 1000;
const snapshotWarming = ref(false);
const navPending = ref(false);
const navError = ref("");
const cacheBanner = ref("");
const channelMessagesHint = ref("");
/** @type {import('vue').Ref<{ mode?: string, channelIds?: string[], enabled?: boolean } | null>} */
const kolvipShowIsolation = ref(null);
/** 与侧栏更新隔离：仅消息数组引用变化时更新子组件 */
const paneMessages = shallowRef(/** @type {Record<string, unknown>[]} */ ([]));

const msgsScrollEl = ref(/** @type {HTMLElement | null} */ (null));
const signalCardRailRef = ref(/** @type {InstanceType<typeof SignalCardRail> | null} */ (null));
const highlightMessageId = ref("");
/** 切频道后强制跟到底部，用户手动上滚后关闭 */
const channelStickBottom = ref(false);
/** @type {import('vue').Ref<{ channelIds: string[] } | null>} */
const signalConfig = ref(null);

/** @type {import('vue').Ref<Record<string, import('../lib/cardEvalApi.js').ChannelStripRow>>} */
const channelStripById = ref({});
/** @type {ReturnType<typeof setInterval> | null} */
let channelStripTimer = null;
let saveTimer = /** @type {ReturnType<typeof setTimeout> | null} */ (null);
let lastShowUserActivityAt = Date.now();
/** @type {ReturnType<typeof setTimeout> | null} */
let idleJumpBottomTimer = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let discordBatchFlushTimer = null;
let discordBatchFlushFirstAt = 0;
/** @type {Array<Record<string, unknown>>} */
let pendingWsBatchRows = [];
/** @type {Map<string, Record<string, unknown>>} */
const pendingWsChannelUpdates = new Map();
/** @type {Record<string, unknown> | null} */
let pendingWsBatchMeta = null;

const selectedGuild = computed(() => guilds.value.find((g) => g.guildId === selectedGuildId.value) ?? null);

/** Show 侧栏白名单（discord-show-channels.js + /api/show/discord-groups） */
const showGroupsFilterEnabled = ref(false);
const showGroupsChannelIds = ref(/** @type {string[]} */ ([]));
const showGroupsNames = reactive(/** @type {Record<string, string>} */ ({}));

/** @param {string} guildId */
function listVisibleChannelsForGuild(guildId) {
  const gid = String(guildId ?? "").trim();
  const list = channelsByGuild[gid] ?? [];
  if (!showGroupsFilterEnabled.value) return list;
  const byId = new Map(list.map((c) => [c.channelId, c]));
  return showGroupsChannelIds.value
    .map((id) => {
      const ch = byId.get(id);
      if (ch) {
        const name = showGroupsNames[id];
        const iconUrl = normalizeShowAvatarUrl(ch.iconUrl ?? "");
        const base = iconUrl ? { ...ch, iconUrl } : ch;
        return name ? { ...base, name } : base;
      }
      const name = showGroupsNames[id];
      if (!name) return null;
      const hit = list.find((c) => c.channelId === id);
      return {
        channelId: id,
        guildId: gid,
        name,
        iconUrl: String(hit?.iconUrl ?? ""),
        lastMessagePreview: hit?.lastMessagePreview ?? "",
        lastMessageAtMs: Number(hit?.lastMessageAtMs ?? 0),
      };
    })
    .filter(Boolean);
}

/** @param {string} channelId */
function isShowChannelInGroups(channelId) {
  const cid = String(channelId ?? "").trim();
  if (!cid) return false;
  if (!showGroupsFilterEnabled.value) return true;
  return showGroupsChannelIds.value.includes(cid);
}

const currentGuildChannels = computed(() => listVisibleChannelsForGuild(selectedGuildId.value));
const currentPinnedIds = computed(() => pinnedChannelsByGuild[selectedGuildId.value] ?? []);
const channelSections = computed(() => {
  const gid = selectedGuildId.value;
  return buildChannelListSections(
    currentGuildChannels.value,
    currentPinnedIds.value,
    channelGroupsByGuild[gid] ?? [],
    ungroupedOrderByGuild[gid] ?? []
  );
});

/**
 * 会员频道锁定用的默认顺序：Show 白名单（discord_groups.json）原序。
 * 不用置顶 / 分组 / 拖拽后的可视顺序，避免一改排序就换锁。
 */
const membershipDefaultChannelIds = computed(() => {
  if (showGroupsFilterEnabled.value && showGroupsChannelIds.value.length) {
    return showGroupsChannelIds.value;
  }
  return (currentGuildChannels.value || []).map((c) => c.channelId);
});

const PANGMAO_SHOW_CHANNEL_ID = "1562351038277619783";

const memberLockedChannelSet = computed(() => {
  if (canViewMemberContent.value) return new Set();
  /** @type {Set<string>} */
  const set = new Set();
  for (const raw of membershipDefaultChannelIds.value) {
    const cid = String(raw ?? "").trim();
    if (!cid || cid === PANGMAO_SHOW_CHANNEL_ID) continue;
    set.add(cid);
    if (set.size >= 10) break;
  }
  return set;
});

/** @param {string} [channelId] */
function isChannelMemberLocked(channelId) {
  if (canViewMemberContent.value) return false;
  const cid = String(channelId ?? "").trim();
  return Boolean(cid && memberLockedChannelSet.value.has(cid));
}

/** 非会员可进频道看历史；近 24h 由 API 模糊，不再整页挡消息 */
const showChannelMessageLock = computed(() => false);
const selectedMessages = computed(() => {
  const ch = selectedChannel.value?.channelId;
  if (!ch) return [];
  return messagesByChannelId[ch] ?? [];
});

const showSignalCards = computed(() => {
  if (reportQueueOpen.value) return false;
  const cid = selectedChannel.value?.channelId;
  if (!cid || !signalConfig.value) return false;
  return isSignalChannelId(cid, signalConfig.value);
});

const showKolvipRankHome = computed(() => {
  if (reportQueueOpen.value) return false;
  if (route.name === "show-messages") return false;
  if (route.name === "show-rank") return true;
  return !selectedChannel.value;
});

const kolvipDetailChannelLabel = computed(() => {
  if (!selectedChannel.value) return "";
  return displayChannelName(selectedChannel.value);
});

/** @param {{ channelId: string, name: string }} ch */
function displayChannelName(ch) {
  return channelDisplayName(ch, channelAliases);
}

/** 仅 /show/rank 榜单页截图时掩码左侧频道名 */
const hideRankPageChannelNames = computed(() => namesHidden.value && showKolvipRankHome.value);

/** @param {{ channelId: string, name: string }} ch */
function visibleChannelName(ch) {
  if (!hideRankPageChannelNames.value) return displayChannelName(ch);
  return maskKolChannelLabel(displayChannelName(ch));
}

/** @param {{ channelId: string, name: string }} ch */
function visibleChannelTitle(ch) {
  if (!hideRankPageChannelNames.value) return channelAliasTitle(ch.channelId, ch.name);
  return visibleChannelName(ch);
}

/** @param {string} channelId */
function channelAliasTitle(channelId, originalName) {
  if (!hasChannelAlias(channelId, channelAliases)) return "双击或点 ✎ 重命名";
  return `Discord 原名：${originalName}`;
}

/** @param {ChannelItem} ch */
function channelIsPinned(ch) {
  const gid = ch.guildId || selectedGuildId.value;
  return isChannelPinned(ch.channelId, pinnedChannelsByGuild[gid] ?? []);
}

/** @param {ChannelItem} ch @param {Event} [e] */
function toggleChannelPin(ch, e) {
  e?.stopPropagation();
  e?.preventDefault();
  const gid = ch.guildId || selectedGuildId.value;
  if (!gid) return;
  const list = [...(pinnedChannelsByGuild[gid] ?? [])];
  const idx = list.indexOf(ch.channelId);
  if (idx >= 0) list.splice(idx, 1);
  else list.unshift(ch.channelId);
  if (list.length) pinnedChannelsByGuild[gid] = list;
  else delete pinnedChannelsByGuild[gid];
  saveLayoutNow();
}

/** @param {string} channelId */
function channelUnreadCount(channelId) {
  return Number(unreadCountByChannelId[String(channelId ?? "").trim()] ?? 0);
}

/** @param {string} channelId @param {number} delta */
function addChannelUnread(channelId, delta) {
  const cid = String(channelId ?? "").trim();
  if (!cid || delta <= 0) return;
  unreadCountByChannelId[cid] = (unreadCountByChannelId[cid] ?? 0) + delta;
}

/** @param {string} channelId */
function clearChannelUnread(channelId) {
  const cid = String(channelId ?? "").trim();
  if (cid && unreadCountByChannelId[cid]) delete unreadCountByChannelId[cid];
}

/** @param {string} guildId */
function guildUnreadCount(guildId) {
  const gid = String(guildId ?? "").trim();
  if (!gid) return 0;
  return listVisibleChannelsForGuild(gid).reduce((sum, ch) => sum + channelUnreadCount(ch.channelId), 0);
}

/** @param {string} channelId */
function formatUnreadBadge(channelId) {
  const n = channelUnreadCount(channelId);
  if (n <= 0) return "";
  return n > 99 ? "99+" : String(n);
}

/** @param {string} channelId */
function channelStrip(channelId) {
  return channelStripById.value[String(channelId ?? "").trim()] ?? null;
}

/** @param {string} channelId */
function channelStripVisible(channelId) {
  const s = channelStrip(channelId);
  if (!s?.hasTpStrategy) return false;
  return (s.today?.tpCount ?? 0) > 0 || (s.today?.slCount ?? 0) > 0;
}

/** @param {import('../lib/cardEvalApi.js').ChannelStripRow | null | undefined} s */
function formatStripToday(s) {
  if (!s) return "";
  const tp = s.today?.tpCount ?? 0;
  const sl = s.today?.slCount ?? 0;
  if (tp <= 0 && sl <= 0) return "";
  const parts = [];
  if (tp > 0) parts.push(`止盈${tp}`);
  if (sl > 0) parts.push(`止损${sl}`);
  return `今 ${parts.join(" · ")}`;
}

async function loadChannelStripStats() {
  try {
    const j = await fetchChannelStripStats();
    channelStripById.value = j.byId ?? {};
  } catch {
    /* 评估服务未就绪时静默 */
  }
}

function createChannelGroup() {
  const gid = selectedGuildId.value;
  if (!gid) return;
  const newGroup = {
    id: newChannelGroupId(),
    name: "新分组",
    channelIds: [],
    collapsed: false,
  };
  channelGroupsByGuild[gid] = [newGroup, ...(channelGroupsByGuild[gid] ?? [])];
  void nextTick(() => startRenameGroup(newGroup));
  saveLayoutNow();
}

/** @param {{ id: string, name: string, channelIds?: string[], collapsed?: boolean }} group */
function toggleGroupCollapsed(group) {
  if (suppressGroupClick.value) return;
  const gid = selectedGuildId.value;
  if (!gid) return;
  const groups = channelGroupsByGuild[gid] ?? [];
  channelGroupsByGuild[gid] = groups.map((g) =>
    g.id === group.id ? { ...g, collapsed: !g.collapsed } : g
  );
  saveLayoutNow();
}

/** @param {{ id: string }} group */
function deleteChannelGroup(group) {
  const gid = selectedGuildId.value;
  if (!gid) return;
  const list = channelGroupsByGuild[gid];
  if (!list) return;
  const next = list.filter((g) => g.id !== group.id);
  if (next.length) channelGroupsByGuild[gid] = next;
  else delete channelGroupsByGuild[gid];
  if (renamingGroupId.value === group.id) cancelRenameGroup();
  saveLayoutNow();
}

/** @param {{ id: string, name: string }} group */
function startRenameGroup(group) {
  renamingGroupId.value = group.id;
  renameGroupDraft.value = group.name;
  void nextTick(() => renameInputEl.value?.focus());
}

function cancelRenameGroup() {
  renamingGroupId.value = "";
  renameGroupDraft.value = "";
}

function commitRenameGroup() {
  const gid = selectedGuildId.value;
  const id = renamingGroupId.value;
  if (!gid || !id) return;
  const next = String(renameGroupDraft.value ?? "").trim();
  const groups = channelGroupsByGuild[gid] ?? [];
  channelGroupsByGuild[gid] = groups.map((g) => (g.id === id && next ? { ...g, name: next } : g));
  cancelRenameGroup();
  saveLayoutNow();
}

/** @param {ChannelItem} ch @param {string} groupId @param {{ beforeChannelId?: string }} [opts] */
function moveChannelToGroup(ch, groupId, opts = {}) {
  const gid = selectedGuildId.value;
  if (!gid) return;
  const cid = String(ch.channelId ?? "").trim();
  if (!cid) return;
  const groups = channelGroupsByGuild[gid] ?? [];
  const nextGroups = groups.map((g) => ({
    ...g,
    channelIds: (g.channelIds ?? []).filter((id) => id !== cid),
  }));
  if (groupId) {
    const idx = nextGroups.findIndex((g) => g.id === groupId);
    if (idx >= 0) {
      const target = nextGroups[idx];
      const ids = (target.channelIds ?? []).filter((id) => id !== cid);
      const before = String(opts.beforeChannelId ?? "").trim();
      if (before && ids.includes(before)) {
        ids.splice(ids.indexOf(before), 0, cid);
      } else {
        ids.push(cid);
      }
      nextGroups[idx] = { ...target, channelIds: ids, collapsed: false };
    }
  }
  channelGroupsByGuild[gid] = nextGroups;
  saveLayoutNow();
}

/** @param {string} gid */
function getUngroupedChannelIds(gid) {
  const channels = channelsByGuild[gid] ?? [];
  const pinned = new Set(pinnedChannelsByGuild[gid] ?? []);
  const inGroup = new Set();
  for (const g of channelGroupsByGuild[gid] ?? []) {
    for (const id of g.channelIds ?? []) inGroup.add(String(id));
  }
  return channels
    .filter((c) => !pinned.has(c.channelId) && !inGroup.has(c.channelId))
    .map((c) => c.channelId);
}

/** @param {string[]} currentIds @param {string[]} orderIds */
function mergeOrderIds(currentIds, orderIds) {
  const set = new Set(currentIds);
  /** @type {string[]} */
  const result = [];
  for (const id of orderIds) {
    if (set.has(id)) {
      result.push(id);
      set.delete(id);
    }
  }
  for (const id of currentIds) {
    if (set.has(id)) result.push(id);
  }
  return result;
}

/** @param {string} dragCid @param {string} [beforeCid] */
function reorderUngroupedChannel(dragCid, beforeCid = "") {
  const gid = selectedGuildId.value;
  if (!gid || !dragCid) return;
  const current = getUngroupedChannelIds(gid);
  let order = mergeOrderIds(current, ungroupedOrderByGuild[gid] ?? []);
  order = order.filter((id) => id !== dragCid);
  if (beforeCid) {
    const idx = order.indexOf(beforeCid);
    if (idx >= 0) order.splice(idx, 0, dragCid);
    else order.push(dragCid);
  } else {
    order.push(dragCid);
  }
  ungroupedOrderByGuild[gid] = order;
  saveLayoutNow();
}

/** @param {string} dragCid @param {string} beforeCid */
function reorderPinnedChannel(dragCid, beforeCid) {
  const gid = selectedGuildId.value;
  if (!gid || !dragCid) return;
  const list = [...(pinnedChannelsByGuild[gid] ?? [])];
  if (!list.includes(dragCid)) return;
  const next = list.filter((id) => id !== dragCid);
  const idx = next.indexOf(beforeCid);
  if (idx >= 0) next.splice(idx, 0, dragCid);
  else next.push(dragCid);
  pinnedChannelsByGuild[gid] = next;
  saveLayoutNow();
}

const dragChannelId = ref("");
/** @type {import('vue').Ref<string>} '' | '__ungrouped__' | groupId */
const dropHighlightTarget = ref("");
const dropBeforeChannelId = ref("");
const suppressGroupClick = ref(false);

/** @param {ChannelItem} ch @param {DragEvent} e */
function onChannelDragStart(ch, e) {
  const cid = String(ch.channelId ?? "").trim();
  if (!cid) return;
  if (renamingChannelId.value === cid) {
    e.preventDefault();
    return;
  }
  dragChannelId.value = cid;
  dropHighlightTarget.value = "";
  dropBeforeChannelId.value = "";
  e.dataTransfer?.setData("text/plain", cid);
  if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
}

function onChannelDragEnd() {
  dragChannelId.value = "";
  dropHighlightTarget.value = "";
  dropBeforeChannelId.value = "";
}

/** @param {DragEvent} e @param {string} target */
function onDropZoneDragOver(e, target) {
  if (!dragChannelId.value) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  dropHighlightTarget.value = target;
}

/** @param {string} target */
function onDropZoneDragLeave(target) {
  if (dropHighlightTarget.value === target) dropHighlightTarget.value = "";
}

/** @param {DragEvent} e @param {string} groupId */
function onDropToGroup(e, groupId) {
  e.preventDefault();
  e.stopPropagation();
  const cid = dragChannelId.value || e.dataTransfer?.getData("text/plain") || "";
  if (!cid) return;
  const ch = currentGuildChannels.value.find((c) => c.channelId === cid);
  if (ch) moveChannelToGroup(ch, groupId);
  suppressGroupClick.value = true;
  onChannelDragEnd();
  requestAnimationFrame(() => {
    suppressGroupClick.value = false;
  });
}

/** @param {DragEvent} e */
function onDropToUngrouped(e) {
  e.preventDefault();
  e.stopPropagation();
  const cid = dragChannelId.value || e.dataTransfer?.getData("text/plain") || "";
  if (!cid) return;
  const ch = currentGuildChannels.value.find((c) => c.channelId === cid);
  if (ch) {
    moveChannelToGroup(ch, "");
    reorderUngroupedChannel(cid);
  }
  onChannelDragEnd();
}

/** @param {ChannelItem} targetCh */
function onChannelDragLeave(targetCh) {
  const tid = String(targetCh.channelId ?? "").trim();
  if (dropBeforeChannelId.value === tid) dropBeforeChannelId.value = "";
}

/**
 * @param {DragEvent} e
 * @param {ChannelItem} targetCh
 * @param {{ groupId?: string, pinned?: boolean }} [ctx]
 */
function onChannelDragOver(e, targetCh, ctx = {}) {
  const cid = dragChannelId.value;
  const tid = String(targetCh.channelId ?? "").trim();
  if (!cid || cid === tid) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  dropBeforeChannelId.value = tid;
  const groupId = ctx.groupId ?? "";
  dropHighlightTarget.value = ctx.pinned ? "__pinned__" : groupId || "__ungrouped__";
}

/**
 * @param {DragEvent} e
 * @param {ChannelItem} targetCh
 * @param {{ groupId?: string, pinned?: boolean }} [ctx]
 */
function onDropOnChannel(e, targetCh, ctx = {}) {
  e.preventDefault();
  e.stopPropagation();
  const cid = dragChannelId.value || e.dataTransfer?.getData("text/plain") || "";
  const tid = String(targetCh.channelId ?? "").trim();
  if (!cid || cid === tid) return;
  const ch = currentGuildChannels.value.find((c) => c.channelId === cid);
  if (!ch) return;
  const groupId = ctx.groupId ?? "";
  if (ctx.pinned) {
    reorderPinnedChannel(cid, tid);
  } else if (groupId) {
    moveChannelToGroup(ch, groupId, { beforeChannelId: tid });
  } else {
    moveChannelToGroup(ch, "");
    reorderUngroupedChannel(cid, tid);
  }
  onChannelDragEnd();
}

/** @param {{ kind: string, ch?: ChannelItem, group?: { id: string } }} item */
function sectionItemKey(item) {
  if (item.kind === "pinned-label") return "pinned-label";
  if (item.kind === "ungrouped-label") return "ungrouped-label";
  if (item.kind === "group-label" && item.group) return `group-${item.group.id}`;
  if (item.kind === "channel" && item.ch) return `ch-${item.ch.channelId}`;
  return `x-${Math.random()}`;
}

/** @returns {Record<string, unknown>} */
function buildLayoutPayload() {
  return {
    v: 1,
    savedAt: Date.now(),
    channelAliases: { ...channelAliases },
    pinnedChannelsByGuild: JSON.parse(JSON.stringify(pinnedChannelsByGuild)),
    channelGroupsByGuild: JSON.parse(JSON.stringify(channelGroupsByGuild)),
    ungroupedOrderByGuild: { ...ungroupedOrderByGuild },
    selectedGuildId: selectedGuildId.value,
    selectedChannel: selectedChannel.value,
  };
}

/** 本地客户端才回写后台（域名客户端只改 localStorage） */
const canWriteShowLayoutServer = isLocalShowClient();
/** @type {ReturnType<typeof setTimeout> | null} */
let serverLayoutSaveTimer = null;

function scheduleServerLayoutSave() {
  if (!canWriteShowLayoutServer) return;
  if (serverLayoutSaveTimer) clearTimeout(serverLayoutSaveTimer);
  serverLayoutSaveTimer = setTimeout(() => {
    serverLayoutSaveTimer = null;
    const payload = buildLayoutPayload();
    void putShowLayoutToServer(payload).catch(() => {
      /* 后台暂不可用时忽略，本地已保存 */
    });
  }, 600);
}

/** 布局（置顶 / 分组 / 别名 / 排序）立即写入独立 localStorage；本机再同步后台 */
function saveLayoutNow() {
  try {
    localStorage.setItem(SHOW_LAYOUT_KEY, JSON.stringify(buildLayoutPayload()));
  } catch {
    /* quota */
  }
  scheduleServerLayoutSave();
}

/**
 * 初始化布局：域名首次读后台一次；本机读 localStorage，空则拉后台。
 */
async function initShowLayout() {
  if (!canWriteShowLayoutServer) {
    // 域名：只在从未 seeded 时拉一次后台，之后只信 localStorage
    if (!hasRemoteLayoutSeeded()) {
      try {
        const remote = await fetchShowLayoutFromServer();
        if (remote.ok && remote.layout) {
          applyLayoutFromObject(remote.layout);
          try {
            localStorage.setItem(
              SHOW_LAYOUT_KEY,
              JSON.stringify({ ...remote.layout, savedAt: Date.now(), v: 1 })
            );
          } catch {
            /* quota */
          }
        } else {
          loadLayoutCache();
        }
      } catch {
        loadLayoutCache();
      }
      markRemoteLayoutSeeded();
      return;
    }
    loadLayoutCache();
    return;
  }

  // 本机：优先本地；若无置顶布局再拉后台种子
  const hadLocal = loadLayoutCache();
  const pinKeys = Object.keys(pinnedChannelsByGuild);
  if (hadLocal && pinKeys.length) return;
  try {
    const remote = await fetchShowLayoutFromServer();
    if (remote.ok && remote.layout && Object.keys(remote.layout.pinnedChannelsByGuild || {}).length) {
      applyLayoutFromObject(remote.layout);
      try {
        localStorage.setItem(
          SHOW_LAYOUT_KEY,
          JSON.stringify({ ...remote.layout, savedAt: Date.now(), v: 1 })
        );
      } catch {
        /* quota */
      }
    }
  } catch {
    /* ignore */
  }
}

/** @param {Record<string, unknown>} o */
function applyLayoutFromObject(o) {
  if (o.channelAliases && typeof o.channelAliases === "object") {
    for (const [k, v] of Object.entries(o.channelAliases)) {
      if (typeof v === "string" && v.trim()) channelAliases[k] = v.trim();
    }
  }
  if (o.pinnedChannelsByGuild && typeof o.pinnedChannelsByGuild === "object") {
    for (const [k, v] of Object.entries(o.pinnedChannelsByGuild)) {
      if (!Array.isArray(v)) continue;
      const ids = v.map((id) => String(id ?? "").trim()).filter(Boolean);
      if (ids.length) pinnedChannelsByGuild[k] = ids;
    }
  }
  if (o.channelGroupsByGuild && typeof o.channelGroupsByGuild === "object") {
    for (const [k, v] of Object.entries(o.channelGroupsByGuild)) {
      const groups = normalizeChannelGroups(v);
      if (groups.length) channelGroupsByGuild[k] = groups;
    }
  }
  if (o.ungroupedOrderByGuild && typeof o.ungroupedOrderByGuild === "object") {
    for (const [k, v] of Object.entries(o.ungroupedOrderByGuild)) {
      if (!Array.isArray(v)) continue;
      const ids = v.map((id) => String(id ?? "").trim()).filter(Boolean);
      if (ids.length) ungroupedOrderByGuild[k] = ids;
    }
  }
  if (o.selectedGuildId) selectedGuildId.value = String(o.selectedGuildId);
  if (o.selectedChannel) selectedChannel.value = /** @type {ChannelItem} */ (o.selectedChannel);
  if (!SHOW_GUILD_RAIL) {
    selectedGuildId.value = DEFAULT_SHOW_GUILD_ID;
    if (
      selectedChannel.value &&
      String(selectedChannel.value.guildId || "") !== DEFAULT_SHOW_GUILD_ID
    ) {
      selectedChannel.value = null;
    }
  }
}

function loadLayoutCache() {
  try {
    const layoutRaw = localStorage.getItem(SHOW_LAYOUT_KEY);
    if (layoutRaw) {
      applyLayoutFromObject(JSON.parse(layoutRaw));
      return true;
    }
    const mainRaw = localStorage.getItem(SHOW_CACHE_KEY);
    if (!mainRaw) return false;
    const o = JSON.parse(mainRaw);
    if (
      o.pinnedChannelsByGuild ||
      o.channelGroupsByGuild ||
      o.channelAliases ||
      o.ungroupedOrderByGuild
    ) {
      applyLayoutFromObject(o);
      saveLayoutNow();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** @param {Record<string, unknown>[]} arr */
function pruneMessagesForRetention(arr) {
  const cut = Date.now() - SHOW_RETENTION_MS;
  return arr.filter((m) => {
    const t = Number(m.createdAtMs ?? m.created_at_ms ?? 0);
    return Number.isFinite(t) && t >= cut;
  });
}

function saveCache() {
  try {
    /** @type {Record<string, Record<string, unknown>[]>} */
    const msgs = {};
    for (const [k, arr] of Object.entries(messagesByChannelId)) {
      if (Array.isArray(arr) && arr.length) {
        const pruned = pruneMessagesForRetention(arr);
        msgs[k] = pruned.slice(-MAX_MSGS_PER_CHANNEL);
      }
    }
    localStorage.setItem(
      SHOW_CACHE_KEY,
      JSON.stringify({
        v: SHOW_CACHE_VERSION,
        savedAt: Date.now(),
        guilds: guilds.value,
        channelsByGuild: { ...channelsByGuild },
        messagesByChannelId: msgs,
        channelAliases: { ...channelAliases },
        pinnedChannelsByGuild: { ...pinnedChannelsByGuild },
        channelGroupsByGuild: { ...channelGroupsByGuild },
        ungroupedOrderByGuild: { ...ungroupedOrderByGuild },
        unreadCountByChannelId: { ...unreadCountByChannelId },
        selectedGuildId: selectedGuildId.value,
        selectedChannel: selectedChannel.value,
      })
    );
    saveLayoutNow();
  } catch {
    /* quota — 布局仍可通过 saveLayoutNow 单独保存 */
    saveLayoutNow();
  }
}

function scheduleSave() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveCache();
  }, SHOW_CACHE_DEBOUNCE_MS);
}

function loadCache() {
  try {
    const raw = localStorage.getItem(SHOW_CACHE_KEY);
    if (!raw) return false;
    const o = JSON.parse(raw);
    if (Number(o.v) !== SHOW_CACHE_VERSION) return false;
    if (Array.isArray(o.guilds) && o.guilds.length) guilds.value = o.guilds;
    if (o.channelsByGuild && typeof o.channelsByGuild === "object") {
      for (const [k, v] of Object.entries(o.channelsByGuild)) {
        if (Array.isArray(v)) channelsByGuild[k] = /** @type {ChannelItem[]} */ (v);
      }
    }
    if (o.messagesByChannelId && typeof o.messagesByChannelId === "object") {
      for (const [k, v] of Object.entries(o.messagesByChannelId)) {
        if (Array.isArray(v)) messagesByChannelId[k] = pruneMessagesForRetention(v);
      }
    }
    if (o.unreadCountByChannelId && typeof o.unreadCountByChannelId === "object") {
      for (const [k, v] of Object.entries(o.unreadCountByChannelId)) {
        const n = Number(v);
        if (k && Number.isFinite(n) && n > 0) unreadCountByChannelId[k] = n;
      }
    }
    const t = Number(o.savedAt);
    if (t) {
      cacheBanner.value = `已恢复本地缓存（${new Date(t).toLocaleString("zh-CN")}）`;
      setTimeout(() => {
        cacheBanner.value = "";
      }, 5000);
    }
    return guilds.value.length > 0;
  } catch {
    return false;
  }
}

async function reloadGuilds() {
  loadingGuilds.value = true;
  try {
    const rows = await fetchGuilds();
    guilds.value = rows.map((r) => guildRowToClient(r));
    if (!guilds.value.length) {
      await inferGuildsFromContext();
    }
    if (!SHOW_GUILD_RAIL) {
      selectedGuildId.value = DEFAULT_SHOW_GUILD_ID;
    } else if (!selectedGuildId.value && guilds.value.length) {
      selectedGuildId.value = guilds.value[0].guildId;
    }
    scheduleSave();
  } finally {
    loadingGuilds.value = false;
  }
}

async function inferGuildsFromContext() {
  try {
    const snapshot = await fetchDiscordContext();
    const rawGuilds = snapshot.guilds;
    if (rawGuilds && typeof rawGuilds === "object") {
      const inferred = Object.entries(/** @type {Record<string, Record<string, unknown>>} */ (rawGuilds)).map(
        ([guildId, g]) => ({
          guildId,
          name: String(g?.name ?? `Server ${guildId.slice(-6)}`),
          iconUrl: g?.iconUrl ? String(g.iconUrl) : null,
        })
      );
      if (inferred.length) {
        guilds.value = inferred;
        return;
      }
    }
  } catch {
    /* ignore */
  }
  const cachedIds = Object.keys(channelsByGuild).filter(Boolean);
  if (cachedIds.length) {
    guilds.value = cachedIds.map((guildId) => ({
      guildId,
      name: `Server ${guildId.slice(-6)}`,
      iconUrl: null,
    }));
  }
}

async function loadShowDiscordGroupsConfig() {
  try {
    const cfg = await fetchShowDiscordGroups();
    showGroupsFilterEnabled.value = cfg.filterEnabled;
    showGroupsChannelIds.value = cfg.channelIds;
    for (const k of Object.keys(showGroupsNames)) {
      if (!(k in cfg.namesByChannelId)) delete showGroupsNames[k];
    }
    Object.assign(showGroupsNames, cfg.namesByChannelId);
  } catch {
    showGroupsFilterEnabled.value = false;
    showGroupsChannelIds.value = [];
  }
}

function pruneChannelsToShowGroups() {
  if (!showGroupsFilterEnabled.value) return;
  const allowed = new Set(showGroupsChannelIds.value);
  for (const [gid, list] of Object.entries(channelsByGuild)) {
    channelsByGuild[gid] = list.filter((c) => allowed.has(c.channelId));
  }
}

/** @param {string} guildId — 仅刷新 iconUrl，不整表替换侧栏顺序 */
async function refreshChannelIconsForGuild(guildId) {
  const gid = String(guildId ?? "").trim();
  if (!gid) return;
  try {
    const rows = await fetchChannels(gid);
    for (const r of rows) {
      const { channelId, iconUrl } = channelRowToClient(r);
      const url = String(iconUrl ?? "").trim();
      if (!channelId || !url) continue;
      const bucket = resolveGuildBucket(channelId, gid);
      if (!bucket) continue;
      if (!channelsByGuild[bucket]) channelsByGuild[bucket] = [];
      const idx = channelsByGuild[bucket].findIndex((c) => c.channelId === channelId);
      if (idx >= 0) channelsByGuild[bucket][idx] = { ...channelsByGuild[bucket][idx], iconUrl: url };
      else upsertChannelItem(channelsByGuild[bucket], { channelId, guildId: gid, name: r.name ?? "", iconUrl: url, lastMessagePreview: "", lastMessageAtMs: 0 });
      delete channelAvatarFailed[channelId];
    }
    if (selectedChannel.value?.channelId) {
      const cid = selectedChannel.value.channelId;
      const ch = (channelsByGuild[gid] ?? []).find((c) => c.channelId === cid);
      if (ch?.iconUrl) selectedChannel.value = { ...selectedChannel.value, iconUrl: ch.iconUrl };
    }
  } catch {
    /* ignore */
  }
}

/** @param {string} guildId */
async function loadChannelsForGuild(guildId, { force = false } = {}) {
  if (!guildId) return;
  const existing = channelsByGuild[guildId] ?? [];
  if (!force && existing.length && !showGroupsFilterEnabled.value) return;
  if (!force && existing.length && showGroupsFilterEnabled.value && listVisibleChannelsForGuild(guildId).length) {
    return;
  }
  // 仅首次空列表时显示「加载频道…」；WS/强制刷新做静默合并，避免闪屏
  const showLoading = listVisibleChannelsForGuild(guildId).length === 0;
  if (showLoading) loadingChannels.value = true;
  try {
    const rows = await fetchChannels(guildId);
    const mapped = rows.map((r) => channelRowToClient(r));
    if (!mapped.length && existing.length) return;
    if (showGroupsFilterEnabled.value || !existing.length) {
      channelsByGuild[guildId] = mapped;
    } else {
      for (const ch of mapped) {
        upsertChannelItem(channelsByGuild[guildId], ch);
      }
    }
    scheduleSave();
  } finally {
    if (showLoading) loadingChannels.value = false;
  }
}

/** @type {Promise<void> | null} */
let warmSnapshotInflight = null;

/** @param {string} guildId */
async function warmGuildMessageSnapshot(guildId) {
  const gid = String(guildId ?? "").trim();
  if (!gid) return;
  if (warmSnapshotInflight) return warmSnapshotInflight;
  snapshotWarming.value = true;
  warmSnapshotInflight = (async () => {
    try {
      const snap = await fetchGuildMessagesSnapshot(gid, { days: SHOW_SNAPSHOT_DAYS });
      noteKolvipShowIsolation(snap.kolvipShowIsolation);
      const byChannel = snap.byChannel ?? {};
      for (const [cid, rows] of Object.entries(byChannel)) {
        if (!Array.isArray(rows) || !rows.length) continue;
        const prev = messagesByChannelId[cid] ?? [];
        commitChannelMessages(cid, prev, rows);
      }
      scheduleSave();
    } catch {
      /* MySQL 无数据或网络失败时仍可用 WS / 单频道拉取 */
    } finally {
      snapshotWarming.value = false;
      warmSnapshotInflight = null;
    }
  })();
  return warmSnapshotInflight;
}

/** @type {Map<string, Promise<void>>} */
const loadMessagesInflight = new Map();

/** @param {ChannelItem} ch @param {{ silent?: boolean, force?: boolean, stickBottom?: boolean }} [opts] */
async function loadMessagesForChannel(ch, opts = {}) {
  const cid = String(ch.channelId ?? "").trim();
  if (!cid) return;
  const force = opts.force === true;
  const pending = loadMessagesInflight.get(cid);
  if (pending && !force) return pending;

  const silent = opts.silent === true;
  const hadLocal = (messagesByChannelId[cid] ?? []).length > 0;
  if (!silent && !hadLocal) channelMessagesLoading.value = true;

  const task = (async () => {
    try {
      const { rows, fallbackOlder, kolvipShowIsolation: isolation } = await fetchChannelMessages({
        channelId: cid,
        limit: 250,
        days: SHOW_SNAPSHOT_DAYS,
      });
      noteKolvipShowIsolation(isolation);
      channelMessagesHint.value = fallbackOlder
        ? "近 7 天无新消息，已展示该频道最近入库的历史记录（可能早于 7 天）。"
        : "";
      const prev = messagesByChannelId[cid] ?? [];
      if (rows.length || !prev.length) {
        commitChannelMessages(cid, prev, filterMessagesForChannel(cid, rows));
      }
      scheduleSave();
      const stick =
        opts.stickBottom === true ||
        (opts.stickBottom !== false && channelStickBottom.value);
      if (stick) await scrollMsgsToBottomAfterLayout();
      else {
        await nextTick();
        scrollMsgsBottomIfNear();
      }
    } finally {
      if (!silent) channelMessagesLoading.value = false;
    }
  })();

  loadMessagesInflight.set(cid, task);
  try {
    await task;
  } finally {
    loadMessagesInflight.delete(cid);
  }
}

/** @param {string} channelId @param {string} [guildId] */
function updateCdpActive(channelId, guildId = "") {
  const cid = String(channelId ?? "").trim();
  const gid = String(guildId ?? "").trim();
  if (cid) cdpActiveChannelId.value = cid;
  if (gid) cdpActiveGuildId.value = gid;
}

/**
 * 更新侧边栏频道元数据，可选是否接管当前选中项。
 * @param {Record<string, unknown>} m
 * @param {{ adoptSelection?: boolean }} [opts]
 */
async function syncViewToIncomingMessage(m, opts = {}) {
  const adoptSelection = opts.adoptSelection !== false;
  const cid = String(m.channelId ?? m.channel_id ?? "");
  if (!cid) return;
  let gid = String(m.guildId ?? m.guild_id ?? "");

  if (!gid) {
    for (const [g, list] of Object.entries(channelsByGuild)) {
      if (list.some((c) => c.channelId === cid)) {
        gid = g;
        break;
      }
    }
  }

  const bucket = gid || selectedGuildId.value;

  if (adoptSelection && gid && gid !== selectedGuildId.value) {
    if (!SHOW_GUILD_RAIL) {
      // 固定单服：其它服务器消息不切换视图
      return;
    }
    selectedGuildId.value = gid;
    await loadChannelsForGuild(gid, { force: true });
  }

  if (bucket) {
    if (!SHOW_GUILD_RAIL && bucket !== DEFAULT_SHOW_GUILD_ID) return;
    let ch = channelsByGuild[bucket]?.find((c) => c.channelId === cid);
    if (!ch) {
      ch = {
        channelId: cid,
        guildId: bucket,
        name: resolveChannelName(m, cid),
        lastMessagePreview: messageContentPreview(m),
        lastMessageAtMs: Number(m.createdAtMs ?? m.created_at_ms ?? 0),
      };
      if (!channelsByGuild[bucket]) channelsByGuild[bucket] = [];
      upsertChannelItem(channelsByGuild[bucket], ch);
    }
    if (adoptSelection) {
      selectedChannel.value = ch;
    }
    return;
  }

  if (!adoptSelection) return;

  selectedChannel.value = {
    channelId: cid,
    guildId: "",
    name: resolveChannelName(m, cid),
    lastMessagePreview: messageContentPreview(m),
    lastMessageAtMs: Number(m.createdAtMs ?? m.created_at_ms ?? 0),
  };
}

/** @param {GuildItem} g */
async function selectGuild(g) {
  selectedGuildId.value = g.guildId;
  selectedChannel.value = null;
  await loadChannelsForGuild(g.guildId);
}

/** @type {Map<string, boolean>} */
const channelHistoryWarmupInflight = new Map();

/** 选频道序号：快速连点时丢弃过期的二次拉库 */
let selectChannelSeq = 0;
/** 同一频道短时间重复点击：跳过再拉库 */
const DB_RELOAD_SAME_CHANNEL_MS = 2_000;
let lastSelectChannelId = "";
let lastDbReloadAt = 0;

const kolvipMappedDiscordIds = ref(/** @type {Set<string>} */ (new Set()));
const channelAvatarFailed = reactive(/** @type {Record<string, true>} */ ({}));

/** @param {string} cid */
function onChannelAvatarError(cid) {
  const id = String(cid ?? "").trim();
  if (id) channelAvatarFailed[id] = true;
}

const selectedChannelIconUrl = computed(() =>
  String(selectedChannel.value?.iconUrl ?? "").trim()
);

/** @param {ChannelItem | { channelId?: string } | null | undefined} ch */
function channelUsesKolvipCatchup(ch) {
  const cid = String(ch?.channelId ?? "").trim();
  if (!cid) return false;
  if (cid.startsWith("kolvip-scan-")) return true;
  return kolvipMappedDiscordIds.value.has(cid);
}

/** kolvip 虚拟频道等：只读库，不碰 Discord CDP */
function channelNeedsDiscordCdp(ch) {
  const cid = String(ch?.channelId ?? "").trim();
  if (!cid || cid.startsWith("kolvip-scan-")) return false;
  const gid = String(ch?.guildId ?? "").trim();
  return gid.length > 0;
}

/** CDP 不可用时不打断浏览：历史仍以 MySQL 为准 */
function setNavErrorUnlessCdpUnavailable(err) {
  const msg = String(/** @type {Error} */ (err).message ?? err);
  if (/503|CDP|尚未就绪|未就绪/i.test(msg)) return;
  navError.value = msg;
}

/**
 * CDP + 二次拉库在后台跑，不阻塞侧栏/卡片点击后的首屏。
 * @param {ChannelItem} ch
 * @param {number} seq
 * @param {string} gid
 * @param {string} cid
 * @param {boolean} skipInitialDb
 */
async function syncChannelAfterSelect(ch, seq, gid, cid, skipInitialDb) {
  navPending.value = true;
  try {
    if (!skipInitialDb) {
      await loadMessagesForChannel(ch, { stickBottom: true });
      lastDbReloadAt = Date.now();
    }
    if (channelNeedsDiscordCdp(ch)) {
      try {
        await navigateDiscordChannel(gid, cid);
        if (seq !== selectChannelSeq) return;
        updateCdpActive(cid, gid);
      } catch {
        /* 无 Chrome/CDP 时静默，下方仍从 MySQL 拉历史 */
      }
    }
    if (seq !== selectChannelSeq) return;
    await loadMessagesForChannel(ch, { silent: true, force: true, stickBottom: true });
    lastDbReloadAt = Date.now();
    if (!(messagesByChannelId[cid] ?? []).length) {
      await new Promise((r) => setTimeout(r, 1500));
      if (seq === selectChannelSeq) {
        await loadMessagesForChannel(ch, { silent: true, force: true, stickBottom: true });
      }
    }
    if (seq === selectChannelSeq) await scrollMsgsToBottomAfterLayout();
  } catch (e) {
    if (seq === selectChannelSeq) {
      navError.value = String(/** @type {Error} */ (e).message ?? e);
    }
  } finally {
    if (seq === selectChannelSeq) navPending.value = false;
  }
}

/**
 * 切换频道：CDP 打开 Discord 网页对应频道（触发 REST 采集）+ 本地 MySQL 拉历史。
 * 向上翻页见 onMsgsScroll → scrollDiscordChannelHistory。
 * @param {ChannelItem} ch
 */
function reportQueueBadge() {
  if (reportQueueCount.value > 99) return "99+";
  return reportQueueCount.value > 0 ? String(reportQueueCount.value) : "";
}

async function refreshReportQueueSummary() {
  reportQueueLoading.value = !reportQueuePreview.value && !reportQueueCount.value;
  try {
    const data = await fetchOiReportQueue({ limit: 8 });
    const pending = data.pending;
    const reports = data.reports || [];
    reportQueueCount.value = (pending ? 1 : 0) + reports.length;
    const latest = pending || reports[0] || null;
    reportQueuePreview.value = latest
      ? `${latest.pending ? "进行中 " : ""}${latest.windowLabel} · ${latest.preview || `${latest.itemCount} 条`}`
      : "近窗暂无形态或 OI 异常";
    reportQueueError.value = data.oiOnline === false ? " /oi 暂不可达" : "";
  } catch (e) {
    reportQueueError.value = e instanceof Error ? e.message : String(e);
    if (!reportQueuePreview.value) reportQueuePreview.value = "报告队列暂不可用";
  } finally {
    reportQueueLoading.value = false;
  }
}

function openReportQueue() {
  reportQueueOpen.value = true;
  reportQueueReloadToken.value += 1;
  void refreshReportQueueSummary();
}

function showBloggerRankHome() {
  reportQueueOpen.value = false;
  selectedChannel.value = null;
  if (route.name !== "show-rank") {
    void router.push({ name: "show-rank" });
  }
}

function ensureShowMessagesRoute() {
  if (route.name !== "show-messages") {
    void router.push({ name: "show-messages" });
  }
}

async function selectChannel(ch) {
  if (!deployLoginGate.requireLogin("查看频道详情需要先登录")) return;
  reportQueueOpen.value = false;
  /** 博主胜率页：只换右侧明细，不切到消息页（否则明细栏隐藏、历史表像「消失」） */
  if (route.name === "show-rank") {
    selectedChannel.value = ch;
    const label = normalizeBloggerLabel(displayChannelName(ch));
    const list = Array.isArray(kolvipSig.rank?.list) ? kolvipSig.rank.list : [];
    const resolved = resolveBloggerName(label, list);
    const hit = list.find((x) => x.name === resolved);
    kolvipSig.pickBlogger(label, String(hit?.sigSource || "telegram"));
    return;
  }
  ensureShowMessagesRoute();
  kolvipSig.pickBlogger(normalizeBloggerLabel(displayChannelName(ch)));
  if (renamingChannelId.value && renamingChannelId.value !== ch.channelId) {
    commitRename();
  }
  const seq = ++selectChannelSeq;
  const sameChannel = lastSelectChannelId === ch.channelId;
  lastSelectChannelId = ch.channelId;
  if (selectedChannel.value?.channelId !== ch.channelId) {
    selectedChannel.value = ch;
  }
  paneMessages.value = filterMessagesForChannel(
    ch.channelId,
    isolateShowChannelMessages(
      ch.channelId,
      messagesByChannelId[ch.channelId] ?? [],
      kolvipShowIsolation.value
    )
  );
  channelMessagesHint.value = "";
  if (channelHasMoreOlder[ch.channelId] === undefined) {
    channelHasMoreOlder[ch.channelId] = true;
  }
  clearChannelUnread(ch.channelId);
  navError.value = "";
  resetAttachmentImgDeadCache();
  bumpShowUserActivity();
  channelStickBottom.value = true;
  syncPaneMessagesFromStore();
  scrollMsgsBottom();
  await scrollMsgsToBottomAfterLayout();

  const cached = messagesByChannelId[ch.channelId] ?? [];
  const now = Date.now();
  const skipDb =
    sameChannel && cached.length > 0 && now - lastDbReloadAt < DB_RELOAD_SAME_CHANNEL_MS;

  const cid = String(ch.channelId ?? "").trim();
  if (!cid) return;
  const gid = String(ch.guildId || selectedGuildId.value || DEFAULT_SHOW_GUILD_ID).trim();

  void syncChannelAfterSelect(ch, seq, gid, cid, skipDb);
  if (seq === selectChannelSeq) {
    void warmupChannelHistoryAfterSelect(ch, seq);
  }
}

/** @param {ChannelItem} ch @param {Event} [e] */
async function startRenameChannel(ch, e) {
  e?.stopPropagation();
  e?.preventDefault();
  renamingChannelId.value = ch.channelId;
  renameDraft.value = displayChannelName(ch);
  await nextTick();
  renameInputEl.value?.focus();
  renameInputEl.value?.select();
}

function commitRename() {
  const id = renamingChannelId.value;
  if (!id) return;
  const next = renameDraft.value.trim();
  const ch =
    Object.values(channelsByGuild)
      .flat()
      .find((c) => c.channelId === id) ??
    (selectedChannel.value?.channelId === id ? selectedChannel.value : null);
  const original = String(ch?.name ?? "").trim();

  if (!next || next === original) {
    delete channelAliases[id];
  } else {
    channelAliases[id] = next;
  }

  renamingChannelId.value = "";
  renameDraft.value = "";
  saveLayoutNow();
}

function cancelRename() {
  renamingChannelId.value = "";
  renameDraft.value = "";
}

/** @param {ChannelItem} ch @param {Event} e */
function resetChannelAlias(ch, e) {
  e.stopPropagation();
  delete channelAliases[ch.channelId];
  if (renamingChannelId.value === ch.channelId) cancelRename();
  saveLayoutNow();
}

function msgsNearBottom(thresholdPx = 120) {
  const el = msgsScrollEl.value;
  if (!el) return true;
  return el.scrollHeight - el.scrollTop - el.clientHeight <= thresholdPx;
}

function scrollMsgsBottom() {
  const el = msgsScrollEl.value;
  if (el) el.scrollTop = el.scrollHeight;
}

function scrollMsgsBottomIfNear() {
  if (msgsNearBottom()) scrollMsgsBottom();
}

/** 等 DOM / 分组渲染后再滚到底（切频道、拉库后） */
async function scrollMsgsToBottomAfterLayout() {
  await nextTick();
  await new Promise((resolve) => {
    requestAnimationFrame(() => {
      scrollMsgsBottom();
      requestAnimationFrame(() => {
        scrollMsgsBottom();
        resolve();
      });
    });
  });
}

function bumpShowUserActivity() {
  lastShowUserActivityAt = Date.now();
  scheduleIdleJumpBottomTimer();
}

function scheduleIdleJumpBottomTimer() {
  if (idleJumpBottomTimer) clearTimeout(idleJumpBottomTimer);
  idleJumpBottomTimer = setTimeout(() => void onShowIdleJumpBottom(), SHOW_IDLE_JUMP_BOTTOM_MS);
}

async function onShowIdleJumpBottom() {
  idleJumpBottomTimer = null;
  if (!selectedChannel.value) {
    scheduleIdleJumpBottomTimer();
    return;
  }
  if (Date.now() - lastShowUserActivityAt < SHOW_IDLE_JUMP_BOTTOM_MS - 100) {
    scheduleIdleJumpBottomTimer();
    return;
  }
  channelStickBottom.value = true;
  await scrollMsgsToBottomAfterLayout();
  scheduleIdleJumpBottomTimer();
}

/** @param {string} messageId */
function scrollToSignalMessage(messageId) {
  const mid = String(messageId ?? "").trim();
  if (!mid) return;
  navError.value = "";
  void (async () => {
    await nextTick();
    const root = msgsScrollEl.value;
    if (!root) return;
    const tryScroll = () => {
      const el = root.querySelector(`[data-message-id="${CSS.escape(mid)}"]`);
      if (!el) return null;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      highlightMessageId.value = mid;
      window.setTimeout(() => {
        if (highlightMessageId.value === mid) highlightMessageId.value = "";
      }, 2800);
      return el;
    };
    if (tryScroll()) return;
    if (!selectedChannel.value) {
      navError.value = "未找到该信号对应的消息，可能尚未采集到本地。";
      return;
    }
    try {
      await loadMessagesForChannel(selectedChannel.value);
      await nextTick();
    } catch {
      /* ignore */
    }
    if (!tryScroll()) {
      navError.value = "未找到该信号对应的消息，可能尚未采集到本地。";
    }
  })();
}

/** @param {import('../lib/discordSignalApi.js').SignalCard} card */
function onSignalCardUpdated(card) {
  signalCardRailRef.value?.upsertCard(card);
}

/** @param {Record<string, unknown>} m */
function messageDomId(m) {
  return String(m.messageId ?? m.message_id ?? "");
}

/** 向上翻页插入旧消息后保持视口位置 */
function preserveScrollAfterPrepend(prevHeight, prevTop) {
  const el = msgsScrollEl.value;
  if (!el) return;
  el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
}

/** @param {Array<Record<string, unknown>>} msgs */
function oldestMessageId(msgs) {
  if (!msgs.length) return "";
  const first = msgs[0];
  return messageDomId(first);
}

/**
 * @param {ChannelItem} ch
 * @param {{ background?: boolean }} [opts]
 * @returns {Promise<boolean>} 是否成功拉到更早一页
 */
async function loadOlderMessagesForChannel(ch, opts = {}) {
  const background = opts.background === true;
  const cid = String(ch.channelId ?? "").trim();
  if (!cid) return false;
  if (!background && channelOlderLoading.value) return false;
  if (channelHasMoreOlder[cid] === false) return false;
  const now = Date.now();
  if (!background && now - (channelOlderLoadAt[cid] ?? 0) < LOAD_OLDER_COOLDOWN_MS) return false;

  const current = messagesByChannelId[cid] ?? paneMessages.value ?? [];
  const beforeId = oldestMessageId(current);
  if (!beforeId) return false;

  const scrollEl = msgsScrollEl.value;
  const stickBottom = background || msgsNearBottom();
  const prevScrollHeight = scrollEl?.scrollHeight ?? 0;
  const prevScrollTop = scrollEl?.scrollTop ?? 0;

  if (!background) channelOlderLoading.value = true;
  channelOlderLoadAt[cid] = now;
  const gid = String(ch.guildId || selectedGuildId.value || "").trim();

  try {
    const kolvipTask = channelUsesKolvipCatchup(ch)
      ? kolvipChannelCatchup(cid, { beforeMessageId: beforeId, limit: LOAD_OLDER_PAGE_SIZE }).catch(
          () => {}
        )
      : Promise.resolve();
    const cdpTask =
      channelNeedsDiscordCdp(ch) && gid && !channelUsesKolvipCatchup(ch)
        ? scrollDiscordChannelHistory(gid, cid, { beforeMessageId: beforeId }).catch(() => {})
        : Promise.resolve();
    await Promise.all([kolvipTask, cdpTask]);
    const { rows, kolvipShowIsolation: isolation } = await fetchChannelMessages({
      channelId: cid,
      guildId: gid,
      limit: LOAD_OLDER_PAGE_SIZE,
      before: beforeId,
    });
    noteKolvipShowIsolation(isolation);
    if (rows.length > 0 && rows.length < LOAD_OLDER_PAGE_SIZE) {
      channelHasMoreOlder[cid] = false;
    }
    if (rows.length) {
      const prev = messagesByChannelId[cid] ?? [];
      commitChannelMessages(cid, prev, rows);
      scheduleSave();
      await nextTick();
      if (stickBottom) scrollMsgsBottom();
      else preserveScrollAfterPrepend(prevScrollHeight, prevScrollTop);
      return true;
    }
    return false;
  } catch (e) {
    if (!background) setNavErrorUnlessCdpUnavailable(e);
    return false;
  } finally {
    if (!background) channelOlderLoading.value = false;
  }
}

/**
 * 切频道后静默预热：由服务端按 MySQL 缓存决定是否 CDP，前端只拉库展示。
 * @param {ChannelItem} ch
 * @param {number} seq
 */
async function warmupChannelHistoryAfterSelect(ch, seq) {
  const cid = String(ch.channelId ?? "").trim();
  const gid = String(ch.guildId || selectedGuildId.value || DEFAULT_SHOW_GUILD_ID).trim();
  if (!cid) return;
  if (channelHistoryWarmupInflight.get(cid)) return;

  channelHistoryWarmupInflight.set(cid, true);
  try {
    await new Promise((r) => setTimeout(r, CHANNEL_HISTORY_WARMUP_START_DELAY_MS));
    if (seq !== selectChannelSeq || selectedChannel.value?.channelId !== cid) return;

    if (channelUsesKolvipCatchup(ch)) {
      await warmChannelShowHistory(gid, cid).catch(() => null);
    } else if (channelNeedsDiscordCdp(ch) && gid) {
      await warmChannelShowHistory(gid, cid).catch(() => null);
    }
    if (seq !== selectChannelSeq || selectedChannel.value?.channelId !== cid) return;

    await loadMessagesForChannel(ch, { silent: true, force: true, stickBottom: true });
    if (channelStickBottom.value) await scrollMsgsToBottomAfterLayout();
  } catch {
    /* CDP 不可用时仍可读库 */
  } finally {
    channelHistoryWarmupInflight.delete(cid);
  }
}

function onMsgsScroll() {
  const ch = selectedChannel.value;
  const el = msgsScrollEl.value;
  if (!ch || !el) return;
  if (!msgsNearBottom()) channelStickBottom.value = false;
  if (channelMessagesLoading.value || channelOlderLoading.value) return;
  if (el.scrollTop > 72) return;
  void loadOlderMessagesForChannel(ch);
}

/** @param {string} guildId */
function guildInitial(guildId, name) {
  const n = String(name ?? "").trim();
  if (n) return n.slice(0, 2).toUpperCase();
  return String(guildId).slice(-2);
}

/** @param {string} channelId @param {string} [guildId] */
function resolveGuildBucket(channelId, guildId = "") {
  const gid = String(guildId ?? "").trim();
  if (gid) return gid;
  const cid = String(channelId ?? "").trim();
  if (cid) {
    for (const [g, list] of Object.entries(channelsByGuild)) {
      if (list.some((c) => c.channelId === cid)) return g;
    }
  }
  return selectedGuildId.value || "";
}

/** @param {Record<string, unknown>} row @param {string} channelId */
function resolveChannelName(row, channelId) {
  const cid = String(channelId ?? "").trim();
  const raw = String(row.name ?? row.channelName ?? row.channel_name ?? "").trim();
  if (raw && !isPlaceholderChannelName(raw, cid)) return raw;
  for (const list of Object.values(channelsByGuild)) {
    const hit = list.find((c) => c.channelId === cid);
    if (hit?.name && !isPlaceholderChannelName(hit.name, cid)) return hit.name;
  }
  return "";
}

/** @param {Record<string, unknown>} row */
function applyChannelUpdate(row) {
  const cid = String(row.channelId ?? row.channel_id ?? "").trim();
  const gid = String(row.guildId ?? row.guild_id ?? "").trim();
  if (!cid) return;
  if (!isShowChannelInGroups(cid)) return;
  const preview = String(row.lastMessagePreview ?? row.last_message_preview ?? "");
  const item = {
    channelId: cid,
    guildId: gid,
    name: resolveChannelName(row, cid),
    iconUrl: normalizeShowAvatarUrl(row.iconUrl ?? row.icon_url ?? ""),
    lastMessagePreview: preview,
    lastMessageAtMs: Number(row.lastMessageAtMs ?? row.last_message_at_ms ?? 0),
  };
  const bucket = resolveGuildBucket(cid, gid);
  if (!bucket) return;
  if (!channelsByGuild[bucket]) channelsByGuild[bucket] = [];
  upsertChannelItem(channelsByGuild[bucket], item);
}

/**
 * @param {string} cid
 * @param {Array<Record<string, unknown>>} prev
 * @param {Array<Record<string, unknown>>} rows
 */
/** @param {Record<string, unknown> | null | undefined} payload */
function noteKolvipShowIsolation(payload) {
  if (!payload || typeof payload !== "object") return;
  const prev = kolvipShowIsolation.value;
  const prevIds = (prev?.channelIds ?? []).join(",");
  const nextIds = (Array.isArray(payload.channelIds) ? payload.channelIds : []).join(",");
  kolvipShowIsolation.value = payload;
  if (!prev || prev.mode !== payload.mode || prevIds !== nextIds) {
    applyKolvipIsolationToCache();
  }
}

function applyKolvipIsolationToCache() {
  const iso = kolvipShowIsolation.value;
  if (!iso) return;
  let changed = false;
  for (const cid of Object.keys(messagesByChannelId)) {
    const prev = messagesByChannelId[cid] ?? [];
    const next = isolateShowChannelMessages(cid, prev, iso);
    if (next.length !== prev.length) {
      messagesByChannelId[cid] = next;
      changed = true;
    }
  }
  if (changed) {
    syncPaneMessagesFromStore();
    scheduleSave();
  }
}

function syncPaneMessagesFromStore() {
  const ch = selectedChannel.value?.channelId;
  if (!ch) {
    paneMessages.value = [];
    return;
  }
  paneMessages.value = filterMessagesForChannel(
    ch,
    isolateShowChannelMessages(ch, messagesByChannelId[ch] ?? [], kolvipShowIsolation.value)
  );
}

function commitChannelMessages(cid, prev, rows) {
  const iso = kolvipShowIsolation.value;
  const base = isolateShowChannelMessages(cid, prev, iso);
  const baseChanged = base.length !== prev.length;
  const scoped = filterMessagesForChannel(cid, isolateShowChannelMessages(cid, rows, iso));
  if (!scoped.length) {
    if (!baseChanged) return prev;
    messagesByChannelId[cid] = base;
    if (selectedChannel.value?.channelId === cid) {
      paneMessages.value = base;
    }
    return base;
  }
  let next = mergeChannelMessages(baseChanged ? base : prev, scoped);
  if (next.length > MAX_MSGS_PER_CHANNEL) {
    next = next.slice(-MAX_MSGS_PER_CHANNEL);
  }
  if (next !== prev) {
    messagesByChannelId[cid] = next;
    if (selectedChannel.value?.channelId === cid) {
      paneMessages.value = next;
    }
  }
  return next;
}

/** @param {Record<string, unknown>} row */
function mergePendingWsChannelUpdate(row) {
  const cid = String(row.channelId ?? row.channel_id ?? "").trim();
  if (!cid) return;
  const prev = pendingWsChannelUpdates.get(cid);
  const nextMs = Number(row.lastMessageAtMs ?? row.last_message_at_ms ?? 0);
  const prevMs = Number(prev?.lastMessageAtMs ?? prev?.last_message_at_ms ?? 0);
  if (prev && nextMs <= prevMs && String(row.lastMessagePreview ?? "") === String(prev.lastMessagePreview ?? "")) {
    return;
  }
  pendingWsChannelUpdates.set(cid, row);
}

/** @param {Record<string, unknown>} msg */
function enqueueDiscordMessageBatch(msg) {
  if (msg.cdpChannelId) {
    updateCdpActive(String(msg.cdpChannelId ?? ""), String(msg.cdpGuildId ?? ""));
  }
  const batch = Array.isArray(msg.rows) ? msg.rows : [];
  const channelUpdates = Array.isArray(msg.channels) ? msg.channels : [];
  for (const ch of channelUpdates) mergePendingWsChannelUpdate(ch);
  if (batch.length) {
    const incomingRestCid =
      msg.source === "rest_api" && msg.restQuery && typeof msg.restQuery === "object"
        ? String(
            /** @type {{ channelId?: string }} */ (msg.restQuery).channelId ?? "",
          ).trim()
        : "";
    const pendingRestCid =
      pendingWsBatchMeta?.source === "rest_api" &&
      pendingWsBatchMeta.restQuery &&
      typeof pendingWsBatchMeta.restQuery === "object"
        ? String(
            /** @type {{ channelId?: string }} */ (pendingWsBatchMeta.restQuery).channelId ??
              "",
          ).trim()
        : "";
    if (
      pendingWsBatchRows.length &&
      incomingRestCid &&
      pendingRestCid &&
      incomingRestCid !== pendingRestCid
    ) {
      flushPendingDiscordBatchesImmediate();
    }
    pendingWsBatchRows.push(...batch);
    if (pendingWsBatchRows.length > SHOW_WS_PENDING_ROWS_CAP) {
      pendingWsBatchRows = pendingWsBatchRows.slice(-SHOW_WS_PENDING_ROWS_CAP);
    }
  }
  pendingWsBatchMeta = {
    ...(pendingWsBatchMeta ?? {}),
    ...msg,
    rows: undefined,
    channels: undefined,
  };
  scheduleDiscordBatchFlush();
}

function scheduleDiscordBatchFlush() {
  if (!viewRouteActive.value) return;
  const now = Date.now();
  if (!discordBatchFlushFirstAt) discordBatchFlushFirstAt = now;
  const delay =
    now - discordBatchFlushFirstAt >= SHOW_WS_BATCH_MAX_WAIT_MS ? 0 : SHOW_WS_BATCH_DEBOUNCE_MS;
  if (discordBatchFlushTimer) clearTimeout(discordBatchFlushTimer);
  discordBatchFlushTimer = setTimeout(() => {
    discordBatchFlushTimer = null;
    discordBatchFlushFirstAt = 0;
    flushPendingDiscordMessageBatch();
  }, delay);
}

function flushPendingDiscordBatchesImmediate() {
  if (discordBatchFlushTimer) {
    clearTimeout(discordBatchFlushTimer);
    discordBatchFlushTimer = null;
  }
  discordBatchFlushFirstAt = 0;
  flushPendingDiscordMessageBatch();
}

function flushPendingDiscordMessageBatch() {
  if (!pendingWsBatchRows.length && !pendingWsChannelUpdates.size) return;
  const msg = {
    channel: "message",
    kind: "discord_message_batch",
    ...(pendingWsBatchMeta ?? {}),
    rows: pendingWsBatchRows,
    channels: [...pendingWsChannelUpdates.values()],
  };
  pendingWsBatchRows = [];
  pendingWsChannelUpdates.clear();
  pendingWsBatchMeta = null;
  applyDiscordMessageBatch(msg);
}

/** @param {Record<string, unknown>} msg */
function applyDiscordMessageBatch(msg) {
  if (msg.cdpChannelId) {
    updateCdpActive(String(msg.cdpChannelId ?? ""), String(msg.cdpGuildId ?? ""));
  }

  const batch = Array.isArray(msg.rows) ? msg.rows : [];
  const channelUpdates = Array.isArray(msg.channels) ? msg.channels : [];
  const isRestBatch = msg.source === "rest_api";
  const restQuery = msg.restQuery && typeof msg.restQuery === "object"
    ? /** @type {{ channelId?: string, before?: string, after?: string, limit?: number }} */ (msg.restQuery)
    : null;
  const isBeforePagination = Boolean(restQuery?.before);
  const restChannelId = String(
    restQuery?.channelId ?? batch[0]?.channelId ?? batch[0]?.channel_id ?? ""
  );
  const scrollEl =
    isBeforePagination && selectedChannel.value?.channelId === restChannelId
      ? msgsScrollEl.value
      : null;
  const prevScrollHeight = isBeforePagination && scrollEl ? scrollEl.scrollHeight : 0;
  const prevScrollTop = isBeforePagination && scrollEl ? scrollEl.scrollTop : 0;

  for (const ch of channelUpdates) {
    applyChannelUpdate(ch);
  }

  /** @type {Map<string, Record<string, unknown>[]>} */
  const batchByChannel = new Map();
  for (const m of batch) {
    let rowCid = String(m.channelId ?? m.channel_id ?? "").trim();
    if (!rowCid && isRestBatch && restChannelId) {
      rowCid = restChannelId;
      m.channelId = rowCid;
      m.channel_id = rowCid;
    }
    if (!rowCid) continue;
    const scoped = filterMessagesForChannel(rowCid, [m]);
    if (!scoped.length) continue;
    const row = scoped[0];
    if (!batchByChannel.has(rowCid)) batchByChannel.set(rowCid, []);
    batchByChannel.get(rowCid).push(row);
  }

  let needReloadGuilds = false;
  /** @type {Map<string, number>} */
  const newCountByChannel = new Map();
  for (const [cid, rows] of batchByChannel) {
    const prev = messagesByChannelId[cid] ?? [];
    const newCount = countNewIncomingMessages(prev, rows);
    newCountByChannel.set(cid, newCount);
    if (!isRestBatch && newCount > 0) {
      const isActive = selectedChannel.value?.channelId === cid;
      if (isActive) clearChannelUnread(cid);
      else addChannelUnread(cid, newCount);
    }
    commitChannelMessages(cid, prev, rows);

    const latest = rows.reduce((a, b) =>
      Number(a.createdAtMs ?? a.created_at_ms ?? 0) >= Number(b.createdAtMs ?? b.created_at_ms ?? 0)
        ? a
        : b
    );
    const chMeta = channelUpdates.find((c) => String(c.channelId ?? c.channel_id ?? "") === cid);
    const gid = String(latest.guildId ?? latest.guild_id ?? chMeta?.guildId ?? chMeta?.guild_id ?? "");
    if (!isBeforePagination) {
      applyChannelUpdate({
        channelId: cid,
        guildId: gid,
        name: latest.channelName ?? latest.channel_name,
        lastMessagePreview: messageContentPreview(latest),
        lastMessageAtMs: Number(latest.createdAtMs ?? latest.created_at_ms ?? 0),
      });
    }

    if (gid && !guilds.value.some((g) => g.guildId === gid)) {
      needReloadGuilds = true;
    }
  }

  if (needReloadGuilds) void reloadGuilds();

  if (isRestBatch) {
    if (!isBeforePagination && restChannelId) {
      const chUp = channelUpdates.find(
        (c) => String(c.channelId ?? c.channel_id ?? "") === restChannelId
      );
      const rows = batchByChannel.get(restChannelId) ?? [];
      const latest =
        rows.length > 0
          ? rows.reduce((a, b) =>
              Number(a.createdAtMs ?? a.created_at_ms ?? 0) >= Number(b.createdAtMs ?? b.created_at_ms ?? 0)
                ? a
                : b
            )
          : null;
      const gid = String(
        chUp?.guildId ??
          chUp?.guild_id ??
          latest?.guildId ??
          latest?.guild_id ??
          resolveGuildBucket(restChannelId, "") ??
          ""
      );
      void syncViewToIncomingMessage(
        {
          channelId: restChannelId,
          guildId: gid,
          channelName: chUp?.name ?? latest?.channelName ?? latest?.channel_name,
          content: latest ? messageContentPreview(latest) : String(chUp?.lastMessagePreview ?? ""),
          createdAtMs: latest
            ? Number(latest.createdAtMs ?? latest.created_at_ms ?? 0)
            : Number(chUp?.lastMessageAtMs ?? chUp?.last_message_at_ms ?? 0),
        },
        { adoptSelection: false }
      ).then(() => {
        const added = newCountByChannel.get(restChannelId) ?? 0;
        if (added > 0 && selectedChannel.value?.channelId === restChannelId) {
          void (channelStickBottom.value
            ? scrollMsgsToBottomAfterLayout()
            : nextTick(() => scrollMsgsBottomIfNear()));
        }
      });
    } else if (selectedChannel.value?.channelId === restChannelId) {
      void nextTick(() => preserveScrollAfterPrepend(prevScrollHeight, prevScrollTop));
    }
    scheduleSave();
    return;
  }

  if (!isRestBatch) {
    const activeCid = selectedChannel.value?.channelId ?? "";
    if (activeCid && (newCountByChannel.get(activeCid) ?? 0) > 0) {
      void (channelStickBottom.value
        ? scrollMsgsToBottomAfterLayout()
        : nextTick(() => scrollMsgsBottomIfNear()));
    }
    scheduleSave();
    return;
  }
}

/** @param {Record<string, unknown>} msg */
function onSocketMsg(msg) {
  if (!viewRouteActive.value) {
    if (msg.channel === "meta") {
      if (msg.kind === "cdp_active_channel") {
        updateCdpActive(String(msg.channelId ?? ""), String(msg.guildId ?? ""));
      }
      return;
    }
    if (msg.channel === "message" && msg.kind === "discord_message_batch") {
      enqueueDiscordMessageBatch(msg);
    }
    return;
  }
  if (msg.channel === "meta") {
    if (msg.kind === "guilds_updated") void reloadGuilds();
    if (msg.kind === "channels_updated" && msg.guildId) {
      void loadChannelsForGuild(String(msg.guildId), { force: true });
    }
    if (msg.kind === "cdp_active_channel") {
      updateCdpActive(String(msg.channelId ?? ""), String(msg.guildId ?? ""));
    }
    if (
      (msg.kind === "signal_card_created" || msg.kind === "card_archived") &&
      msg.card &&
      typeof msg.card === "object"
    ) {
      const card = /** @type {Record<string, unknown>} */ (msg.card);
      const cid = String(card.channelId ?? "");
      if (selectedChannel.value?.channelId === cid) {
        signalCardRailRef.value?.upsertCard(/** @type {import("../lib/discordSignalApi.js").SignalCard} */ (card));
      }
    }
    if (msg.kind === "signal_card_deleted") {
      const cardId = Number(msg.cardId);
      const cid = String(msg.channelId ?? "");
      if (selectedChannel.value?.channelId === cid && Number.isFinite(cardId)) {
        signalCardRailRef.value?.removeCardById(cardId);
      }
    }
    return;
  }
  if (msg.channel !== "message" || msg.kind !== "discord_message_batch") return;

  const restQuery = msg.restQuery && typeof msg.restQuery === "object"
    ? /** @type {{ channelId?: string, before?: string, after?: string, limit?: number }} */ (msg.restQuery)
    : null;
  const isBeforePagination = Boolean(restQuery?.before);
  const isRestChannelSwitch =
    msg.source === "rest_api" &&
    restQuery?.channelId &&
    !isBeforePagination;
  if (isBeforePagination || isRestChannelSwitch) {
    flushPendingDiscordBatchesImmediate();
    applyDiscordMessageBatch(msg);
    return;
  }
  enqueueDiscordMessageBatch(msg);
}

useCollectorSocket(onSocketMsg);

watch([guilds, selectedGuildId, selectedChannel], scheduleSave, { deep: true });
watch([selectedGuildId, selectedChannel], saveLayoutNow, { deep: true });
watch(
  () => JSON.stringify(channelAliases),
  saveLayoutNow
);
watch(
  () => JSON.stringify(pinnedChannelsByGuild),
  saveLayoutNow
);
watch(
  () => JSON.stringify(unreadCountByChannelId),
  () => scheduleSave()
);

watch(
  () => JSON.stringify(channelGroupsByGuild),
  saveLayoutNow
);
watch(
  () => JSON.stringify(ungroupedOrderByGuild),
  saveLayoutNow
);
watch(selectedGuildId, (gid) => {
  if (gid) {
    void loadChannelsForGuild(gid);
    void warmGuildMessageSnapshot(gid);
  }
});

watch(selectedChannel, (ch, prev) => {
  if (ch?.channelId && ch.channelId !== prev?.channelId) {
    channelStickBottom.value = true;
  }
  syncPaneMessagesFromStore();
  if (ch) void scrollMsgsToBottomAfterLayout();
  if (ch && showSignalCards.value) {
    void nextTick(() => signalCardRailRef.value?.reload());
  }
});

onMounted(async () => {
  void kolvipSig.init();
  try {
    const res = await fetch("/api/kolvip/mappings");
    const j = await res.json();
    const set = new Set();
    for (const row of j.channels ?? []) {
      const id = String(row.discordChannelId ?? "").trim();
      if (id) set.add(id);
    }
    kolvipMappedDiscordIds.value = set;
  } catch {
    /* ignore */
  }
  try {
    signalConfig.value = await fetchSignalConfig();
  } catch {
    signalConfig.value = { channelIds: [] };
  }
  await loadShowDiscordGroupsConfig();
  const hadCache = loadCache();
  pruneChannelsToShowGroups();
  if (hadCache) {
    for (const list of Object.values(channelsByGuild)) {
      if (!Array.isArray(list)) continue;
      for (const ch of list) {
        if (ch?.iconUrl) ch.iconUrl = normalizeShowAvatarUrl(ch.iconUrl);
      }
    }
  }
  await initShowLayout();
  if (route.name === "show-rank") {
    selectedChannel.value = null;
    reportQueueOpen.value = false;
  }
  if (!SHOW_GUILD_RAIL) selectedGuildId.value = DEFAULT_SHOW_GUILD_ID;
  await reloadGuilds();
  if (selectedGuildId.value) {
    await loadChannelsForGuild(selectedGuildId.value, { force: true });
    await refreshChannelIconsForGuild(selectedGuildId.value);
    await warmGuildMessageSnapshot(selectedGuildId.value);
  }
  try {
    const cdp = await fetchCdpActiveChannel();
    if (cdp.cdpChannelId) {
      updateCdpActive(cdp.cdpChannelId, cdp.cdpGuildId);
      if (selectedChannel.value) {
        const cdpGid = String(cdp.cdpGuildId ?? "");
        if (SHOW_GUILD_RAIL || !cdpGid || cdpGid === DEFAULT_SHOW_GUILD_ID) {
          await syncViewToIncomingMessage({
            channelId: cdp.cdpChannelId,
            guildId: cdp.cdpGuildId,
          });
        }
      }
    }
  } catch {
    /* CDP 未就绪 */
  }
  if (selectedChannel.value) {
    const cached = messagesByChannelId[selectedChannel.value.channelId] ?? [];
    if (!cached.length) {
      try {
        await loadMessagesForChannel(selectedChannel.value);
      } catch {
        /* ignore */
      }
    }
  }
  void loadChannelStripStats();
  startChannelStripTimer();
  syncPaneMessagesFromStore();
  if (selectedChannel.value) {
    channelStickBottom.value = true;
    void scrollMsgsToBottomAfterLayout();
  }
  bumpShowUserActivity();
  window.addEventListener(SHOW_RESET_HOME_EVENT, onShowResetHome);
});

function onShowResetHome() {
  showBloggerRankHome();
}

watch(
  () => route.name,
  (name) => {
    if (name === "show-rank") {
      reportQueueOpen.value = false;
      selectedChannel.value = null;
    }
  },
);

function stopChannelStripTimer() {
  if (channelStripTimer) {
    clearInterval(channelStripTimer);
    channelStripTimer = null;
  }
}

function startChannelStripTimer() {
  stopChannelStripTimer();
  channelStripTimer = setInterval(() => void loadChannelStripStats(), 60_000);
}

onActivated(() => {
  startChannelStripTimer();
  flushPendingDiscordBatchesImmediate();
  syncPaneMessagesFromStore();
});

onDeactivated(() => {
  if (discordBatchFlushTimer) {
    clearTimeout(discordBatchFlushTimer);
    discordBatchFlushTimer = null;
  }
  discordBatchFlushFirstAt = 0;
  stopChannelStripTimer();
});

onUnmounted(() => {
  window.removeEventListener(SHOW_RESET_HOME_EVENT, onShowResetHome);
  flushPendingDiscordBatchesImmediate();
  if (idleJumpBottomTimer) {
    clearTimeout(idleJumpBottomTimer);
    idleJumpBottomTimer = null;
  }
  stopChannelStripTimer();
});
</script>

<template>
  <div
    class="show-app"
    :class="{
      'has-signal-cards': showSignalCards,
      'no-guild-rail': !SHOW_GUILD_RAIL,
      'has-kolvip-sig-detail': true,
    }"
    @pointerdown="bumpShowUserActivity"
    @keydown="bumpShowUserActivity"
  >
    <aside v-if="SHOW_GUILD_RAIL" class="guild-rail">
      <button
        v-for="g in guilds"
        :key="g.guildId"
        type="button"
        class="guild-icon-btn"
        :class="{ active: g.guildId === selectedGuildId, 'has-unread': guildUnreadCount(g.guildId) > 0 }"
        :title="g.name"
        @click="selectGuild(g)"
      >
        <img v-if="g.iconUrl" :src="g.iconUrl" :alt="g.name" referrerpolicy="no-referrer" />
        <span v-else>{{ guildInitial(g.guildId, g.name) }}</span>
        <span v-if="guildUnreadCount(g.guildId)" class="guild-unread-dot" aria-hidden="true" />
      </button>
      <p v-if="!loadingGuilds && !guilds.length" class="kook-wait">
        等待 READY / GUILD_CREATE…（若已有消息，请刷新页面或确认 MySQL 已连接）
      </p>
    </aside>

    <aside class="channel-panel" data-onboard="show-channels">
      <div v-if="cacheBanner" class="kook-cache-banner">{{ cacheBanner }}</div>
      <div v-if="selectedGuild" class="channel-panel-toolbar">
        <span class="channel-panel-guild-name" :title="selectedGuild.name">{{ selectedGuild.name }}</span>
        <button type="button" class="channel-group-add-btn" title="新建分组" @click="createChannelGroup">+ 分组</button>
      </div>
      <div class="guild-channel-scroll">
        <p v-if="loadingChannels" class="kook-wait">加载频道…</p>
        <p v-else-if="selectedGuildId && !currentGuildChannels.length" class="kook-wait">
          暂无文本频道；请在 Discord 网页打开该服务器以同步频道列表。
        </p>
        <template v-for="item in channelSections" :key="sectionItemKey(item)">
          <div v-if="item.kind === 'pinned-label'" class="channel-section-label">置顶</div>
          <div
            v-else-if="item.kind === 'group-label'"
            class="channel-group-head"
            :class="{ 'drop-target': dropHighlightTarget === item.group.id }"
            @click="toggleGroupCollapsed(item.group)"
            @dragover="onDropZoneDragOver($event, item.group.id)"
            @dragleave="onDropZoneDragLeave(item.group.id)"
            @drop="onDropToGroup($event, item.group.id)"
          >
            <span class="channel-group-chevron">{{ item.group.collapsed ? "▸" : "▾" }}</span>
            <input
              v-if="renamingGroupId === item.group.id"
              v-model="renameGroupDraft"
              class="channel-group-rename-input"
              @click.stop
              @keydown.enter.prevent="commitRenameGroup"
              @keydown.escape.prevent="cancelRenameGroup"
              @blur="commitRenameGroup"
            />
            <span
              v-else
              class="channel-group-name"
              :title="item.group.name"
              @dblclick.stop="startRenameGroup(item.group)"
            >{{ item.group.name }}</span>
            <span class="channel-group-count">{{ (item.group.channelIds ?? []).length }}</span>
            <button
              type="button"
              class="channel-group-rename-btn"
              title="重命名分组"
              @click.stop="startRenameGroup(item.group)"
            >✎</button>
            <button
              type="button"
              class="channel-group-del-btn"
              title="删除分组"
              @click.stop="deleteChannelGroup(item.group)"
            >×</button>
          </div>
          <div
            v-else-if="item.kind === 'ungrouped-label'"
            class="channel-section-label channel-ungrouped-drop"
            :class="{ 'drop-target': dropHighlightTarget === '__ungrouped__' }"
            @dragover="onDropZoneDragOver($event, '__ungrouped__')"
            @dragleave="onDropZoneDragLeave('__ungrouped__')"
            @drop="onDropToUngrouped"
          >未分组</div>
          <button
            v-else-if="item.kind === 'channel'"
            type="button"
            class="channel-row"
            draggable="true"
            :data-channel-id="item.ch.channelId"
            :data-member-locked="isChannelMemberLocked(item.ch.channelId) ? '1' : null"
            :class="{
              active: !reportQueueOpen && selectedChannel?.channelId === item.ch.channelId,
              renaming: renamingChannelId === item.ch.channelId,
              pinned: item.pinned,
              unread: channelUnreadCount(item.ch.channelId) > 0 && selectedChannel?.channelId !== item.ch.channelId,
              dragging: dragChannelId === item.ch.channelId,
              'drop-before': dropBeforeChannelId === item.ch.channelId && dragChannelId !== item.ch.channelId,
              'member-locked': isChannelMemberLocked(item.ch.channelId),
            }"
            @click="selectChannel(item.ch)"
            @dblclick="startRenameChannel(item.ch, $event)"
            @contextmenu.prevent="startRenameChannel(item.ch, $event)"
            @dragstart="onChannelDragStart(item.ch, $event)"
            @dragend="onChannelDragEnd"
            @dragover="onChannelDragOver($event, item.ch, { groupId: item.groupId ?? '', pinned: item.pinned })"
            @dragleave="onChannelDragLeave(item.ch)"
            @drop="onDropOnChannel($event, item.ch, { groupId: item.groupId ?? '', pinned: item.pinned })"
          >
            <img
              v-if="item.ch.iconUrl && !channelAvatarFailed[item.ch.channelId]"
              :src="normalizeShowAvatarUrl(item.ch.iconUrl)"
              class="channel-av"
              width="32"
              height="32"
              alt=""
              referrerpolicy="no-referrer"
              loading="lazy"
              @error="onChannelAvatarError(item.ch.channelId)"
            />
            <span v-else class="channel-av ph" aria-hidden="true" />
            <p class="channel-row-main">
            <span
              v-if="renamingChannelId === item.ch.channelId && selectedChannel?.channelId !== item.ch.channelId"
              class="title-line rename-line"
              @click.stop
            >
              <span class="hash">#</span>
              <input
                ref="renameInputEl"
                v-model="renameDraft"
                class="channel-rename-input"
                placeholder="输入自定义名称"
                @keydown.enter.prevent="commitRename"
                @keydown.escape.prevent="cancelRename"
                @blur="commitRename"
              />
            </span>
            <span
              v-else-if="renamingChannelId !== item.ch.channelId || selectedChannel?.channelId === item.ch.channelId"
              class="title-line"
            >
              <span class="hash">#</span>
              <span
                class="channel-name"
                :title="visibleChannelTitle(item.ch)"
              >{{ visibleChannelName(item.ch) }}</span>
              <span
                v-if="isChannelMemberLocked(item.ch.channelId)"
                class="channel-member-lock"
                title="巨鲸榜前10频道：可查看24小时前历史，近24小时内容模糊"
                aria-label="近24小时内容受限"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                  <rect x="5" y="11" width="14" height="10" rx="2" stroke="currentColor" stroke-width="2" />
                  <path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
                </svg>
              </span>
              <span
                v-if="channelIdLabel(item.ch)"
                class="channel-id-tag"
                :title="channelIdLabel(item.ch)"
              >{{ channelIdShort(item.ch) }}</span>
              <span
                v-if="formatUnreadBadge(item.ch.channelId)"
                class="channel-unread-badge"
              >{{ formatUnreadBadge(item.ch.channelId) }}</span>
              <button
                type="button"
                class="channel-pin-btn"
                :class="{ active: item.pinned }"
                :title="item.pinned ? '取消置顶' : '置顶'"
                @click.stop="toggleChannelPin(item.ch, $event)"
              >📌</button>
              <button
                type="button"
                class="channel-rename-btn"
                title="重命名"
                @click.stop="startRenameChannel(item.ch, $event)"
              >✎</button>
              <button
                v-if="hasChannelAlias(item.ch.channelId, channelAliases)"
                type="button"
                class="channel-reset-alias-btn"
                title="恢复 Discord 原名"
                @click="resetChannelAlias(item.ch, $event)"
              >↺</button>
            </span>
            <span
              v-if="
                (item.ch.lastMessagePreview || item.ch.lastMessageAtMs) &&
                renamingChannelId !== item.ch.channelId
              "
              class="preview-line"
            >
              <span class="preview-text">{{ item.ch.lastMessagePreview }}</span>
              <time
                v-if="formatChannelPreviewTime(item.ch.lastMessageAtMs)"
                class="preview-time"
                :datetime="new Date(item.ch.lastMessageAtMs).toISOString()"
              >{{ formatChannelPreviewTime(item.ch.lastMessageAtMs) }}</time>
            </span>
            <span
              v-if="channelStripVisible(item.ch.channelId) && renamingChannelId !== item.ch.channelId"
              class="channel-strip-stats"
            >
              <span
                v-if="formatStripToday(channelStrip(item.ch.channelId))"
                class="channel-strip-today"
                :title="'当日已结算：止盈 / 止损（策略含止盈的卡片）'"
              >{{ formatStripToday(channelStrip(item.ch.channelId)) }}</span>
            </span>
            </p>
          </button>
        </template>
      </div>
    </aside>

    <section class="main" data-onboard="show-messages">
      <div
        v-if="deployLoginGate.detailLocked.value && route.name === 'show-messages'"
        class="deploy-messages-login"
        data-deploy-messages-login
      >
        <p class="deploy-messages-login-title">频道详情需要登录后查看</p>
        <p class="deploy-messages-login-sub">频道列表和榜单可直接浏览；查看频道消息 / 详情前请先登录。</p>
        <div class="deploy-messages-login-actions">
          <button
            type="button"
            class="deploy-messages-login-btn"
            @click="deployLoginGate.openLoginDialog('查看频道详情需要先登录')"
          >
            登录后查看详情
          </button>
          <button type="button" class="kolvip-back-rank" @click="showBloggerRankHome">← 榜单</button>
        </div>
      </div>
      <header class="main-header">
        <template v-if="reportQueueOpen">
          <span class="main-hash">▣</span>
          <span class="main-title">形态/OI 报告队列</span>
          <span class="main-sub">每 5 分钟 · 周期最低 5m · 形态 / 是否放量 / OI 异常</span>
        </template>
        <template v-else-if="selectedChannel">
          <button type="button" class="kolvip-back-rank" title="返回博主胜率榜单" @click="showBloggerRankHome">← 榜单</button>
          <span class="main-hash">#</span>
          <template v-if="renamingChannelId === selectedChannel.channelId">
            <input
              ref="renameInputEl"
              v-model="renameDraft"
              class="channel-rename-input header-rename"
              placeholder="输入自定义名称"
              @keydown.enter.prevent="commitRename"
              @keydown.escape.prevent="cancelRename"
              @blur="commitRename"
            />
          </template>
          <template v-else>
            <span
              class="main-title"
              :title="channelAliasTitle(selectedChannel.channelId, selectedChannel.name)"
              @dblclick="startRenameChannel(selectedChannel, $event)"
            >{{ displayChannelName(selectedChannel) }}</span>
            <button
              type="button"
              class="channel-pin-btn header"
              :class="{ active: channelIsPinned(selectedChannel) }"
              :title="channelIsPinned(selectedChannel) ? '取消置顶' : '置顶'"
              @click="toggleChannelPin(selectedChannel, $event)"
            >📌</button>
            <button
              type="button"
              class="channel-rename-btn header"
              title="重命名频道"
              @click="startRenameChannel(selectedChannel, $event)"
            >✎</button>
            <button
              v-if="hasChannelAlias(selectedChannel.channelId, channelAliases)"
              type="button"
              class="channel-reset-alias-btn header"
              title="恢复 Discord 原名"
              @click="resetChannelAlias(selectedChannel, $event)"
            >↺</button>
          </template>
        </template>
        <template v-else>
          <span class="main-title">博主胜率</span>
          <span class="main-sub">kolvip 本地镜像 · 点左侧频道看消息流</span>
          <button
            v-if="hideKolControlVisible"
            type="button"
            class="kv-hide-kol-btn"
            :class="{ on: hideKolName }"
            :title="hideKolName ? '显示 KOL 频道名称' : '隐藏 KOL 频道名称，便于本地截图调试'"
            @click="toggleHideKol"
          >
            {{ hideKolName ? "显示频道名称" : "隐藏频道名称" }}
          </button>
        </template>
      </header>

      <div v-if="navError" class="kook-nav-alert err">{{ navError }}</div>
      <p v-if="navPending" class="kook-nav-alert info">同步消息库…</p>
      <p v-if="channelMessagesHint" class="kook-nav-alert info">{{ channelMessagesHint }}</p>

      <div
        ref="msgsScrollEl"
        class="msg-scroll msg-scroll-loadable"
        @scroll="onMsgsScroll"
        @wheel="bumpShowUserActivity"
      >
        <OiReportQueuePane
          v-if="reportQueueOpen"
          :reload-token="reportQueueReloadToken"
          @loaded="refreshReportQueueSummary"
        />
        <ShowMessagePane
          v-else-if="selectedChannel"
          :key="selectedChannel.channelId"
          :messages="paneMessages"
          :channel-icon-url="selectedChannelIconUrl"
          :loading="channelMessagesLoading"
          :loading-older="channelOlderLoading"
          :snapshot-warming="snapshotWarming"
          :highlight-message-id="highlightMessageId"
          empty-hint="该频道近 7 天暂无已入库消息，且库中无更早记录；新消息入库后会自动出现。"
        />
        <KolvipSigRankPane v-else-if="showKolvipRankHome" />
        <p v-else class="kook-wait">选择左侧频道查看消息（含头像、昵称、时间）。</p>
      </div>
      <MemberLockOverlay
        v-if="showChannelMessageLock"
        title="开通会员后可查看该频道消息"
        detail="该频道属于默认列表前 15 个会员频道。非会员无法查看完整消息；前 15 之外的频道可以正常查看。切回「会员」可查看全部。"
      />
    </section>

    <SignalCardRail
      v-if="showSignalCards && !showChannelMessageLock"
      ref="signalCardRailRef"
      :channel-id="selectedChannel?.channelId ?? ''"
      :guild-id="selectedGuildId"
      @scroll-to-message="scrollToSignalMessage"
      @card-updated="onSignalCardUpdated"
    />
    <KolvipSigBloggerDetailPane
      v-if="!showChannelMessageLock && route.name !== 'show-messages'"
      :channel-label="kolvipDetailChannelLabel"
    />
  </div>
</template>

<style scoped>
@import "../styles/show-theme.css";
.main {
  position: relative;
}
.channel-member-lock {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  margin-left: 0.2rem;
  color: #e8c57a;
  flex-shrink: 0;
}
.channel-row.member-locked {
  position: relative;
}
a.main-sub {
  color: #5865f2;
  text-decoration: none;
  margin-left: 0.25rem;
}
.kolvip-back-rank {
  margin-right: 0.5rem;
  padding: 0.25rem 0.5rem;
  border-radius: 6px;
  border: 1px solid #404249;
  background: #2b2d31;
  color: #b5bac1;
  font-size: 0.78rem;
  cursor: pointer;
}
.kolvip-back-rank:hover {
  color: #fff;
  border-color: #5865f2;
}

.kv-hide-kol-btn {
  margin-left: auto;
  flex-shrink: 0;
  padding: 0.35rem 0.7rem;
  border-radius: 8px;
  border: 1px solid #404249;
  background: #2b2d31;
  color: #dbdee1;
  font-size: 0.78rem;
  font-weight: 600;
  cursor: pointer;
}
.kv-hide-kol-btn.on {
  border-color: #5865f2;
  background: rgba(88, 101, 242, 0.18);
  color: #aeb4ff;
}
</style>

<style scoped>
.deploy-messages-login {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.4rem;
  padding: 1.5rem;
  background: #313338;
  text-align: center;
}
.deploy-messages-login-title {
  margin: 0;
  color: #f2f3f5;
  font-size: 1rem;
  font-weight: 700;
}
.deploy-messages-login-sub {
  margin: 0 0 0.6rem;
  color: #949ba4;
  font-size: 0.82rem;
}
.deploy-messages-login-actions {
  display: flex;
  align-items: center;
  gap: 0.6rem;
}
.deploy-messages-login-btn {
  border: 1px solid #5865f2;
  background: #5865f2;
  color: #fff;
  padding: 0.4rem 0.9rem;
  border-radius: 6px;
  font-size: 0.82rem;
  cursor: pointer;
}
</style>
