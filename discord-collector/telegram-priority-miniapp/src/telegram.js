/** @typedef {import('telegram-web-app').WebApp} WebApp */

export function getTg() {
  const w = typeof window !== "undefined" ? window : null;
  if (!w || !w.Telegram || !w.Telegram.WebApp) return null;
  return /** @type {WebApp} */ (w.Telegram.WebApp);
}

/** TG WebApp 6.x 部分方法会抛 WebAppMethodUnsupported，统一吞掉避免卡死整页 */
function safeTg(fn) {
  try {
    fn();
  } catch {
    /* unsupported in this client version */
  }
}

let themeChangedBound = false;

export function applyTelegramChrome(onSettings) {
  const tg = getTg();
  if (!tg) {
    document.documentElement.dataset.theme = "browser";
    return { tg: null };
  }
  safeTg(() => tg.ready());
  safeTg(() => tg.expand());
  // 关闭确认会弹出 Telegram 确认框；显式关掉，避免旧会话或旧包残留。
  // 6.0 无该方法，safeTg 吞掉 WebAppMethodUnsupported。
  safeTg(() => {
    if (typeof tg.disableClosingConfirmation === "function") {
      tg.disableClosingConfirmation();
    }
  });
  const scheme = tg.colorScheme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = scheme;
  document.documentElement.dataset.scheme = tg.colorScheme || "light";
  const p = tg.themeParams || {};
  const root = document.documentElement;
  const map = {
    "--tg-theme-bg-color": p.bg_color,
    "--tg-theme-text-color": p.text_color,
    "--tg-theme-hint-color": p.hint_color,
    "--tg-theme-link-color": p.link_color,
    "--tg-theme-button-color": p.button_color,
    "--tg-theme-button-text-color": p.button_text_color,
    "--tg-theme-secondary-bg-color": p.secondary_bg_color,
    "--tg-theme-header-bg-color": p.header_bg_color,
    "--tg-theme-accent-text-color": p.accent_text_color,
    "--tg-theme-section-bg-color": p.section_bg_color,
    "--tg-theme-section-header-text-color": p.section_header_text_color,
    "--tg-theme-subtitle-text-color": p.subtitle_text_color,
    "--tg-theme-destructive-text-color": p.destructive_text_color,
  };
  Object.entries(map).forEach(([key, val]) => {
    if (val) root.style.setProperty(key, val);
  });
  safeTg(() => {
    if (p.bg_color) tg.setBackgroundColor(p.bg_color);
    if (p.header_bg_color) tg.setHeaderColor(p.header_bg_color);
  });
  safeTg(() => {
    if (typeof tg.SettingsButton?.show === "function") {
      tg.SettingsButton.show();
      tg.SettingsButton.onClick(() => onSettings?.());
    }
  });
  // themeChanged 回调里不能再注册 themeChanged：Telegram SDK 遍历监听数组时，
  // 每次新注册的（匿名）回调都会被追加到数组末尾并继续执行，形成同步死循环，
  // Telegram 客户端打开/刷新小程序时下发 theme_changed 就会把页面卡死。只注册一次。
  if (!themeChangedBound) {
    themeChangedBound = true;
    tg.onEvent("themeChanged", () => applyTelegramChrome(onSettings));
  }
  return { tg };
}

/** @type {(() => void) | null} */
let mainButtonHandler = null;

function detachMainButtonHandler(tg) {
  if (!tg?.MainButton || !mainButtonHandler) return;
  try {
    tg.MainButton.offClick(mainButtonHandler);
  } catch {
    /* noop */
  }
  mainButtonHandler = null;
}

export function setMainButton(tg, { text, visible, enabled, onClick }) {
  if (!tg || !tg.MainButton) return;
  detachMainButtonHandler(tg);
  if (!visible) {
    tg.MainButton.hide();
    return;
  }
  if (text) tg.MainButton.setText(text);
  if (enabled === false) tg.MainButton.disable();
  else tg.MainButton.enable();
  tg.MainButton.show();
  if (typeof onClick === "function") {
    mainButtonHandler = onClick;
    tg.MainButton.onClick(mainButtonHandler);
  }
}

export function bindBackButton(tg, onBack) {
  if (!tg || !tg.BackButton) return () => {};
  const handler = () => onBack?.();
  tg.BackButton.onClick(handler);
  return () => {
    try {
      tg.BackButton.offClick(handler);
    } catch {
      /* noop */
    }
  };
}

export function showBackButton(tg, visible) {
  if (!tg || !tg.BackButton) return;
  safeTg(() => {
    if (visible) tg.BackButton.show();
    else tg.BackButton.hide();
  });
}

function tgVersionAtLeast(tg, version) {
  return !!(tg && typeof tg.isVersionAtLeast === "function" && tg.isVersionAtLeast(version));
}

export function inAppNotify(tg, text) {
  // 不调用 showAlert / showPopup / window.alert，避免 Telegram 弹出消息框。
  // 仅保留触觉（设置项「新卡片应用内提醒（触觉）」）；文案由调用方走行内状态。
  if (tgVersionAtLeast(tg, "6.1")) {
    safeTg(() => {
      const h = tg?.HapticFeedback;
      if (h && typeof h.notificationOccurred === "function") {
        h.notificationOccurred("success");
      }
    });
  }
  if (typeof console !== "undefined" && console.info) {
    console.info("[priority-miniapp]", text);
  }
}

export function safeInsets() {
  const tg = getTg();
  const inset = tg?.safeAreaInset || { top: 0, bottom: 0, left: 0, right: 0 };
  const content = tg?.contentSafeAreaInset || { top: 0, bottom: 0, left: 0, right: 0 };
  return {
    top: Math.max(inset.top || 0, content.top || 0),
    bottom: Math.max(inset.bottom || 0, content.bottom || 0),
    left: Math.max(inset.left || 0, content.left || 0),
    right: Math.max(inset.right || 0, content.right || 0),
  };
}