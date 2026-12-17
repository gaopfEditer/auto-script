import {
  PRIORITY_FOOTER_TABS,
  ITEM_RANGE_OPTIONS,
  arrangeSourcesForFooterTab,
  buildSourceCountIndex,
  describeItem,
  displayFeedItems,
  filterItemsByRange,
  foldList,
  footerRows,
  formatCopyTradingAddOnMarker,
  footerTabLabel,
  footerTabUnseenCounts,
  formatLatestCardHint,
  formatTime,
  isCdpFeedFragment,
  isTradeCard,
  itemBelongsToFeedSource,
  latestItemForSource,
  markSeen,
  parseFooterTabKey,
  rangeOptionLabel,
  seenSet,
} from "../vendor/priority-footer.js";

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function fieldRow(label, value) {
  const row = el("div", "field-row");
  row.appendChild(el("span", "field-label", label));
  row.appendChild(el("span", "field-value", value || "—"));
  return row;
}

export function renderTabs(container, activeTab, unseen, onPick) {
  container.replaceChildren();
  PRIORITY_FOOTER_TABS.forEach((tab) => {
    const btn = el("button", "tab-chip" + (tab.id === activeTab ? " is-active" : ""), tab.name);
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", tab.id === activeTab ? "true" : "false");
    const n = unseen?.[tab.id] || 0;
    if (n > 0) {
      const badge = el("span", "tab-badge", String(n));
      btn.appendChild(badge);
    }
    btn.addEventListener("click", () => onPick?.(tab.id));
    container.appendChild(btn);
  });
}

export function renderRangeBar(container, rangeKey, onPick) {
  container.replaceChildren();
  ITEM_RANGE_OPTIONS.forEach((opt) => {
    const btn = el(
      "button",
      "range-chip" + (opt.id === rangeKey ? " is-active" : ""),
      opt.name,
    );
    btn.type = "button";
    btn.addEventListener("click", () => onPick?.(opt.id));
    container.appendChild(btn);
  });
}

export function renderSourceList(
  container,
  { tabId, sources, items, seenMap, configured, rangeKey, onOpenSource },
) {
  container.replaceChildren();
  const now = new Date();
  const pool = items || [];
  const visible = filterItemsByRange(pool, rangeKey, now);
  // 与 Task OS 气泡一致：来源行用全量队列发现频道，消息/新卡/气泡仅用当前时段
  const tabSources = arrangeSourcesForFooterTab(tabId, sources, pool);
  const countIndex = buildSourceCountIndex(visible, seenMap);
  const rows = footerRows(tabSources, visible, seenMap, configured, null, countIndex, rangeKey, now, sources);
  if (!rows.length) {
    container.appendChild(el("p", "empty-hint", "暂无来源"));
    return;
  }
  rows.forEach((row) => {
    const card = el("button", "source-card" + (row.unconfigured ? " is-muted" : ""));
    card.type = "button";
    const head = el("div", "source-card-head");
    head.appendChild(el("span", "source-name", row.name));
    const meta = el("span", "source-meta");
    if (row.unconfigured) meta.textContent = "未连接";
    else meta.textContent = `${row.messages} 条 · 新卡 ${row.newCards}`;
    head.appendChild(meta);
    card.appendChild(head);
    const latest = latestItemForSource(visible, row.id);
    const hint = formatLatestCardHint(latest);
    if (hint) card.appendChild(el("p", "source-hint", hint));
  if (row.newCards > 0) card.classList.add("has-new");
    card.addEventListener("click", () => onOpenSource?.({ sourceId: row.id, name: row.name }));
    container.appendChild(card);
  });
}

export function renderMessageList(container, { sourceId, sourceName, items, rangeKey, seenMap, onOpen, onMarkRead }) {
  container.replaceChildren();
  const now = new Date();
  const ranged = filterItemsByRange(items || [], rangeKey, now);
  const packed = displayFeedItems(ranged, sourceId);
  const visible = packed.items;
  const fold = foldList(visible, 200, true);
  if (!fold.items.length) {
    container.appendChild(
      el("p", "empty-hint", `该时段暂无消息（${rangeOptionLabel(rangeKey)}）`),
    );
    return;
  }
  const seen = seenSet(seenMap, sourceId);
  fold.items.slice().reverse().forEach((item) => {
    const view = describeItem(item, sourceName);
    const row = el("button", "msg-row" + (isTradeCard(item) ? " is-card" : ""));
    row.type = "button";
    if (item.id && !seen[item.id] && isTradeCard(item)) row.classList.add("is-new");
    const title = el("div", "msg-title");
    const parts = [];
    if (view.symbol) parts.push(view.symbol);
    if (view.direction) parts.push(view.direction);
    if (view.channel) parts.push(view.channel);
    const addon = formatCopyTradingAddOnMarker(packed.mergeById?.[item.id]);
    title.textContent =
      (parts.length ? parts.join(" · ") : view.text || view.sourceName || item.id) + (addon || "");
    row.appendChild(title);
    const sub = el("div", "msg-sub");
    const time = view.time ? formatTime(view.time) : "";
    sub.textContent = [view.feedOrigin, time, view.yieldValue].filter(Boolean).join(" · ");
    row.appendChild(sub);
    row.addEventListener("click", () => {
      onOpen?.(item, view);
      if (isTradeCard(item) && item.id) onMarkRead?.(sourceId, item.id);
    });
    container.appendChild(row);
  });
}

export function renderDetail(container, item, sourceName) {
  container.replaceChildren();
  const view = describeItem(item, sourceName);
  const title = el("h1", "detail-title", view.symbol
    ? `${view.symbol} ${view.direction || ""}`.trim()
    : view.text || "消息");
  container.appendChild(title);
  if (view.feedOrigin) container.appendChild(el("p", "detail-sub", view.feedOrigin));
  const grid = el("div", "detail-grid");
  grid.appendChild(fieldRow("频道", view.channel));
  grid.appendChild(fieldRow("时间", view.time ? formatTime(view.time) : ""));
  grid.appendChild(fieldRow("收益", view.yieldValue));
  grid.appendChild(fieldRow("现价", view.price || view.entry));
  grid.appendChild(fieldRow("交易所", view.exchange));
  grid.appendChild(fieldRow("状态", view.status || view.reason));
  container.appendChild(grid);
  if (view.text) {
    container.appendChild(el("h2", "detail-section", "正文"));
    container.appendChild(el("pre", "detail-body", view.text));
  }
}

export function renderSettingsForm(container, settings, onSave) {
  container.replaceChildren();
  const form = el("form", "settings-form");
  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const data = new FormData(form);
    onSave?.({
      baseUrl: String(data.get("relay") || "").trim(),
      autoscriptFeedBase: String(data.get("autoscript") || "").trim(),
      secret: String(data.get("secret") || "").trim(),
      notify: data.get("notify") === "on",
    });
  });
  form.appendChild(el("p", "settings-lead", "连接 auto-script 实时源与可选中转；密钥仅存本机 Telegram WebView。"));
  const relayLbl = el("label", "settings-field");
  relayLbl.appendChild(el("span", "", "中转地址（胖猫等，可选）"));
  const relayInput = document.createElement("input");
  relayInput.name = "relay";
  relayInput.type = "url";
  relayInput.inputMode = "url";
  relayInput.placeholder = settings.defaultRelay;
  relayInput.value = settings.relayBase || "";
  relayLbl.appendChild(relayInput);
  form.appendChild(relayLbl);

  const autoLbl = el("label", "settings-field");
  autoLbl.appendChild(el("span", "", "auto-script 实时源"));
  const autoInput = document.createElement("input");
  autoInput.name = "autoscript";
  autoInput.type = "url";
  autoInput.inputMode = "url";
  autoInput.placeholder = settings.defaultAutoscriptFeed || "https://op.c.ezcoin.ink";
  autoInput.value = settings.autoscriptFeedBase || settings.defaultAutoscriptFeed || "";
  autoLbl.appendChild(autoInput);
  form.appendChild(autoLbl);

  const secretLbl = el("label", "settings-field");
  secretLbl.appendChild(el("span", "", "密钥（外网访问 live-feed 时必填）"));
  const secretInput = document.createElement("input");
  secretInput.name = "secret";
  secretInput.type = "password";
  secretInput.autocomplete = "off";
  secretInput.value = settings.secret || "";
  secretLbl.appendChild(secretInput);
  form.appendChild(secretLbl);

  const notifyLbl = el("label", "settings-check");
  const notifyBox = document.createElement("input");
  notifyBox.type = "checkbox";
  notifyBox.name = "notify";
  notifyBox.checked = settings.notify !== false;
  notifyLbl.appendChild(notifyBox);
  notifyLbl.appendChild(document.createTextNode(" 新卡片应用内提醒（触觉）"));
  form.appendChild(notifyLbl);

  const rangeNote = el("p", "settings-hint", "拉取范围在列表页顶部切换。");
  form.appendChild(rangeNote);

  const submit = el("button", "btn-primary", "保存并连接");
  submit.type = "submit";
  form.appendChild(submit);
  container.appendChild(form);
}

export function tabTitle(tabId) {
  return footerTabLabel(parseFooterTabKey(tabId));
}

export function unseenByTab(items, seenMap, rangeKey = "today") {
  const visible = filterItemsByRange(items || [], rangeKey, new Date());
  return footerTabUnseenCounts(visible, seenMap);
}

export function nextSeen(seenMap, sourceId, itemId) {
  if (!itemId) return seenMap;
  return markSeen(seenMap, sourceId, [itemId]);
}