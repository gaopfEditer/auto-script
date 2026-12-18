# discord-collector 总览（P0）

## 定位

通过 Playwright **CDP** 连接已登录 Chrome，采集 Discord Gateway/REST，将频道消息转为 **信号卡片**（`discord_signal_cards`），并提供 Vue 面板、评估、Telegram 推送、可选交易所下单，以及向 OI Monitor 外送卡片。

## 权威长文（请优先打开）

| 文档 | 内容 |
|------|------|
| [development.md](../../../discord-collector/docs/development.md) | 目录、端口、加 API/页面/频道、模块速查、坑 |
| [cards-api.md](../../../discord-collector/docs/cards-api.md) | `POST/GET /api/v1/cards` |
| [oi_mornitor/docs/signals-and-decision-logic.md](../../../discord-collector/oi_mornitor/docs/signals-and-decision-logic.md) | OI 信号、Agent、门禁、实盘边界 |

## 本目录子文档（按需）

| 文件 | 何时读 |
|------|--------|
| [architecture.md](./architecture.md) | 进程与子服务 |
| [module-map.md](./module-map.md) | 改哪个文件 |
| [data-flow.md](./data-flow.md) | 消息→卡片→下游 |
| [database.md](./database.md) | MySQL 表 |
| [api-contracts.md](./api-contracts.md) | HTTP/WS 路由索引 |
| [business-rules.md](./business-rules.md) | 评估、下单、频道白名单 |
| [development-guide.md](./development-guide.md) | 开发步骤速链 |
| [known-issues.md](./known-issues.md) | 坑与技术债 |

## 入口命令

```bash
cd discord-collector
pnpm run collect:ui      # 后台 :3851
pnpm run dev:ui-vue      # 前端 :5178
```

## 子目录

- `src/` — Node 后台
- `collector-ui-vue/` — Vue3
- `oi_mornitor/` — Python `:8765`
- `news_mornitor/` — Python `:8770`
- `public/collector-ui/` — 构建产物