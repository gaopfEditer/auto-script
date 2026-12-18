# 开发规则（仓库级）

汇总自根 `AGENTS.md`、`.cursor/rules/` 与 [`discord-collector/docs/development.md`](../discord-collector/docs/development.md)。**改代码前必读对应 Cursor 规则。**

## 默认工作区

- **未点名不要改**：`stream-collector/`、`telegram/`、`youtube-fetch/`、`workflow/` 等 P2 目录。
- **日常默认**：`discord-collector/`。

## discord-collector 硬约束

| 项 | 规则 |
|----|------|
| 模块 | ESM（`import`） |
| 环境 | 只读 `discord-collector/.env`（`load-env.js`），不用上级 `.env` |
| CDP | 本机 `127.0.0.1` 禁止走 HTTP(S)_PROXY |
| 行情 | 卡片现价/K 线走 Node `card-price-fetch.js`，不经 OI 取价 |
| OI | 只做雷达/形态/沙盒；`CARD_SINK_*` 收卡片，不是行情源 |
| 新 env | 同步 `src/config.js` + `.env.example` |
| 新表/列 | `store.js` CREATE/ALTER、return、`createOfflineStore` 三处 |
| 提交 | 默认不 commit；不改 `.cursor/plans/` |

## telegram 硬约束

- 建卡走开放 API，**不直连 MySQL**。
- `#prom` 语义勿改（见 `.cursor/rules/telegram-listen.mdc`）。
- 开放 API **无 PATCH**，更新卡用再 POST（`mergeWindowMs`）。

## 文档维护

- 架构/流程变更：更新 `docs/core/discord-collector/data-flow.md` 或 `discord-collector/docs/development.md` **其一为主**，另一处放链接。
- OI 行为变更：更新 `oi_mornitor/docs/signals-and-decision-logic.md`。
- 见 [`DOC_MAINTENANCE.md`](./DOC_MAINTENANCE.md)。