# 项目总览（auto-script / script 工作区）

## 是什么

本仓库是 **多项目脚本 monorepo**（本地路径常为 `script` 或 `auto-script`）。日常产品核心是 **Discord 网页 CDP 采集 → 信号卡片 → MySQL → Vue 面板 / Telegram / 交易所 / OI 雷达**。

## 分析分级（文档策略）

| 级别 | 目录 | 文档深度 |
|------|------|----------|
| **P0** | `discord-collector/` | 完整业务与代码地图 → [`core/discord-collector/`](./core/discord-collector/) |
| **P1** | `telegram/` | 辅助建卡与监听 → [`core/telegram/`](./core/telegram/) |
| **P2** | 其余顶层目录 | 仅索引 → [`inventory/other-modules.md`](./inventory/other-modules.md) |

## 核心价值链（一句话）

已登录 Chrome 上的 Discord → Node `collector-ui-server` 采集与解析 → `discord_signal_cards` → 评估 / 推送 / 可选 Bitget·WEEX 下单；Python **OI Monitor**（`:8765`）通过 `CARD_SINK` **接收**卡片做雷达与形态，**不是**行情主源。

## Agent 统一入口

1. 根 [`AGENTS.md`](../AGENTS.md)（Cursor 默认）
2. 本文件 + [`MODULE_INDEX.md`](./MODULE_INDEX.md)
3. P0 深入：[`core/discord-collector/overview.md`](./core/discord-collector/overview.md)
4. Cursor 规则：仓库根 [`.cursor/rules/`](../.cursor/rules/)

## 相关交付物（本轮）

- Discord Collector 架构与模块地图：见 `core/discord-collector/*`
- Telegram 与核心依赖：见 `core/telegram/*` + `ARCHITECTURE.md` §跨模块
- 其它模块轻量索引：`inventory/other-modules.md`
- 保留/合并/新增清单：[`DOC_MAINTENANCE.md`](./DOC_MAINTENANCE.md)
- 未确认项：[`module-status.md`](./module-status.md) §UNKNOWN