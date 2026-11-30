# Telegram 优先队列 Mini App

在 Telegram 内打开 **Task OS 桌面行情气泡下方 footer / 面板** 同款能力：关注分区、拉取范围、来源列表、消息/卡片详情、连接设置。  
数据主源为 `taskos-live-feed`（`GET`/`WS` `/queue/priority*`），不是 collect:ui 的 `/telegram` 页。

## 本地开发

1. 启动 live-feed（默认 `3852`）与 collect:ui（默认 `3851`）：

```bash
cd discord-collector
pnpm run taskos:live-feed:fg   # 或 collect:ui 会自动守护
pnpm run collect:ui
```

2. 构建或开发 Mini App：

```bash
pnpm run build:tg-priority-miniapp
# 或热更新：
pnpm run dev:tg-priority-miniapp
```

3. 浏览器打开（经 collect:ui 静态托管）：

- 生产构建：`http://127.0.0.1:3851/tg-priority/`
- Vite 开发服：`http://127.0.0.1:5182/tg-priority/`（已代理 `/queue` → `3852`）

首次进入点右上角 **Telegram 设置按钮** 或等效入口，填写 **auto-script 实时源**（本机 `http://127.0.0.1:3852`，外网示例 `http://45.207.196.71:39137`）与 **密钥**（与 `.env` 中 `TASKOS_LIVE_FEED_TOKEN` / `PRIORITY_QUEUE_SECRET` 一致）。

## HTTPS 与 Telegram

Telegram Mini App **必须 HTTPS**。常见做法：

1. 用 Nginx/Caddy 在公网域名上反代 `collect:ui`（3851），并单独暴露 `https://你的域名/tg-priority/`。
2. 或用 **FRP / 云隧道** 将本机 3851 映射为公网 HTTPS（与现有 `39137` 映射 live-feed 类似；页面与 API 可以是同一反代上的不同路径）。

live-feed 若仅 HTTP 内网，手机需能访问映射后的 **同一主机** 上的 `/queue/priority*`（或 Mini App 设置里填映射后的 live-feed 根 URL）。

## BotFather 配置（需你本机操作一次）

1. 在 [@BotFather](https://t.me/BotFather) 选中机器人 → **Bot Settings → Menu Button → Configure menu button**（或 **/setmenubutton**）。
2. 类型选 **Web App**，填写标题（如「信号关注」）与 **HTTPS** URL，例如：  
   `https://你的域名/tg-priority/`
3. 或在 **Bot Settings → Configure Mini App → Edit Mini App URL** 填入同上地址。
4. 保存后，在 Telegram 客户端打开该 Bot，点菜单按钮即可加载 Web App。

本仓库 **不会** 代你注册 Bot 或提交 URL；仅提供可托管的静态页。

## 功能对照（桌面 `priorityFooter` / `priorityPanel`）

| 桌面 footer / 面板 | Mini App |
|---|---|
| 关注分区 Tab（主要关注 / 跟单 / Telegram / 策略） | 顶部横向 Tab |
| 拉取范围（今天 / 24h / 一周） | 首页与列表页范围芯片 |
| 来源行 + 消息/新卡计数 | 来源卡片列表 |
| 点击来源 → 消息/卡片列表 | 列表屏 |
| 点击行 → 详情 | 详情屏 |
| 齿轮 → 连接设置 | `SettingsButton` + 设置屏（中转、live-feed、密钥、应用内提醒） |
| 新卡系统通知 | Telegram 触觉 + 可选 `showAlert`（非桌面系统通知） |
| WS 实时 `priority_card` | 同协议 `ws/priority?token=` |
| 刷新保留 last-good 列表 | `priority-miniapp-feed.js` |

桌面 **行情气泡**（现价、orbit、拖动、打开主窗口）不在此 Mini App 范围内。

## 相关环境变量（`.env`，勿提交密钥）

```bash
# taskos-live-feed 端口（默认 3852）
# TASKOS_LIVE_FEED_PORT=3852
# TASKOS_LIVE_FEED_TOKEN=
# PRIORITY_QUEUE_SECRET=
```

## 测试

```bash
cd discord-collector
pnpm test -- src/priority-miniapp-feed.test.js
```

核心映射/范围逻辑与 `task-os` 的 `priority-footer.js` vendor 副本对齐。