# 文档维护清单

## 原则

1. **不重复**：discord-collector/docs/*、oi_mornitor/docs/* 为细节源；docs/core/discord-collector/* 只写地图与链接。
2. **分级**：P0 深、P1 中、P2 仅 inventory。
3. **可验证**：重要结论注明文件路径；推测写进 module-status.md UNKNOWN。

## 已有文档 — 保留为主

| 路径 | 用途 |
|------|------|
| discord-collector/docs/development.md | 开发地图（主） |
| discord-collector/docs/cards-api.md | 开放建卡 API |
| discord-collector/docs/websocket-push-architecture.md | WS |
| discord-collector/docs/frontend-deploy.md | 部署 |
| discord-collector/oi_mornitor/docs/signals-and-decision-logic.md | OI 交易/门禁权威 |
| discord-collector/oi_mornitor/docs/README.md | OI 索引 |
| telegram/USAGE.md | Telethon 日志说明 |

## 本仓库 docs/ — 新建索引层

| 文件 | 维护时机 |
|------|----------|
| core/discord-collector/data-flow.md | 采集/卡片/推送链路变更 |
| core/discord-collector/module-map.md | 新增 src 大包或拆分服务 |
| core/discord-collector/database.md | store.js 表结构变更 |
| core/discord-collector/api-contracts.md | 新增 register*Routes |
| core/telegram/interfaces.md | CARDS_API、channel_profiles 变更 |
| inventory/other-modules.md | 新增/删除顶层目录 |
| module-status.md | 每季度或发版前扫 UNKNOWN |

## 建议合并（不删源文件）

- core/discord-collector/development-guide.md → 链到 development.md，不复制 §3–§8。
- core/discord-collector/architecture.md → 与 docs/ARCHITECTURE.md 分工：前者 P0 内视角，后者跨模块。

## Agent 加载顺序（推荐）

1. docs/README.md 或 AGENTS.md
2. core/discord-collector/overview.md
3. 任务相关子文档 + 对应源码 + .cursor/rules
