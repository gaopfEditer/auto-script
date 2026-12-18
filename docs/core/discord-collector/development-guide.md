# 开发指南（链接页）

**完整步骤不要在此重复** → 打开 [discord-collector/docs/development.md](../../../discord-collector/docs/development.md)。

## 常见任务快捷链

| 任务 | 章节 |
|------|------|
| 本地启动 | development §3 |
| 新 HTTP API | development §5.1 |
| 新 Vue 页 | development §5.2 |
| 新 Discord 信号频道 | development §5.3 |
| 新表/列 | development §5.4 + [database.md](./database.md) |
| 新 env | development §5.5 + `config.js` |
| 开放建卡 | [cards-api.md](../../../discord-collector/docs/cards-api.md) |
| 部署 | [frontend-deploy.md](../../../discord-collector/docs/frontend-deploy.md) |
| OI 形态/TG | `oi_mornitor/docs/README.md` |
| Cursor 规则 | 仓库 `.cursor/rules/` |

## 测试

```bash
cd discord-collector
pnpm test    # node --test src/*.test.js
```

OI：`oi_mornitor/tests/`（pytest）。

## 修改前影响分析

先读 [module-map.md](./module-map.md) + [data-flow.md](./data-flow.md)。