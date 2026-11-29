/**
 * 挂载 Telegram Login Widget（需 BotFather /setdomain 绑定当前站点域名）。
 * @param {HTMLElement} container
 * @param {string} botUsername 不含 @
 * @param {(user: Record<string, unknown>) => void | Promise<void>} onAuth
 */
export function mountTelegramLoginWidget(container, botUsername, onAuth) {
  if (!container || !botUsername) return;
  const name = botUsername.replace(/^@/, "").trim();
  if (!name) return;
  container.innerHTML = "";
  const callbackName = "__dcCommunityTelegramAuth";
  /** @type {any} */ (window)[callbackName] = (user) => {
    void onAuth(user);
  };
  const s = document.createElement("script");
  s.async = true;
  s.src = "https://telegram.org/js/telegram-widget.js?22";
  s.setAttribute("data-telegram-login", name);
  s.setAttribute("data-size", "large");
  s.setAttribute("data-radius", "8");
  s.setAttribute("data-onauth", `${callbackName}(user)`);
  s.setAttribute("data-request-access", "write");
  container.appendChild(s);
}