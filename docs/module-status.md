# 模块状态与未确认项

> 盘点日：2026-12-18 · commit `528b093` · branch `main`

## 活跃度（Git 最后触及，仅供参考）

| 模块 | 最后提交（约） | 说明 |
|------|----------------|------|
| discord-collector | 2026-12-17 | 主维护 |
| telegram | 2026-11-10 | 辅助，仍生产使用 |
| stream-collector / workflow 等 | 2026-06～07 | 低活跃，见 inventory |

## UNKNOWN / 待人工确认

| 项 | 说明 |
|----|------|
| 生产部署拓扑 | 文档描述本机开发为主；线上 Nginx/隧道组合以 [`frontend-deploy.md`](../discord-collector/docs/frontend-deploy.md) 为准，**未在本轮核对实际主机** |
| `news_mornitor` 默认 Python 路径 | `package.json` 中 `NEWS_PYTHON` 指向外部 `auto-deal-eth` 路径，本机可能不同 |
| Windows 上 `telegram-supervisor` 杀重复 listen | `findExternalListenPids` 在 `win32` 返回空数组，行为与 Linux 不同 |
| 全量 API 列表 | 以 `collector-ui-server.js` 的 `register*` 为准；未导出 OpenAPI |
| 各 P2 模块是否仍部署 | 仅索引，未跑进程审计 |

## 技术债务（已知，非阻塞文档）

- OI Agent / 研究策略无统一调度器（P1 规划）→ `signals-and-decision-logic.md` §5
- 部分评估/回测口径与实盘不一致 → `backtest-vs-live.md`（OI docs，若存在）

确认后请删除或移到「已关闭」小节。