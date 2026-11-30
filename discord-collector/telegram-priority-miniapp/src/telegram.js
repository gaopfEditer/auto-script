/** @typedef {import('telegram-web-app').WebApp} WebApp */

export function getTg() {
  const w = typeof window !== "undefined" ? window : null;
  if (!w || !w.Telegram || !w.Telegram.WebApp) return null;
  return /** @type {WebApp} */ (w.Telegram.WebApp);
}

export function applyTelegramChrome(onSettings) {
  const tg = getTg();
  if (!tg) {
    document.documentElement.dataset.theme = "browser";
    return { tg: null };
  }
  tg.ready();
  tg.expand();
  tg.enableClosingConfirmation();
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
  if (p.bg_color) tg.setBackgroundColor(p.bg_color);
  if (p.header_bg_color) tg.setHeaderColor(p.header_bg_color);
  if (typeof tg.SettingsButton?.show === "function") {
    tg.SettingsButton.show();
    tg.SettingsButton.onClick(() => onSettings?.());
  }
  tg.onEvent("themeChanged", () => applyTelegramChrome(onSettings));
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
  if (visible) tg.BackButton.show();
  else tg.BackButton.hide();
}

export function inAppNotify(tg, text) {
  if (tg?.HapticFeedback?.notificationOccurred) {
    tg.HapticFeedback.notificationOccurred("success");
  }
  if (tg?.showAlert) {
    tg.showAlert(text);
    return;
  }
  // eslint-disable-next-line no-alert
  alert(text);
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