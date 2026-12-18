# 已知问题与技术债

## 环境与运行

| 项 | 说明 |
|----|------|
| CDP + 系统代理 | Clash 等劫持 `127.0.0.1:9222` → 400；`NO_PROXY` 已部分处理 |
| `browser.close()` | 只断 Playwright，不关用户 Chrome |
| MySQL 离线 | 必须 `createOfflineStore` stub 完整 |
| Windows TG supervisor | 不杀重复 `listen.py` pid（见 `telegram-supervisor.mjs`） |

来源：development.md §7。

## 产品/架构债

| 项 | 说明 |
|----|------|
| OI Agent 研究策略 | 已登记无调度器，P1 |
| 纸面结算 vs 实盘 | OI `pattern_settle` 与交易所成交不一致 |
| API 无 OpenAPI | 以 `register*` 为准 |
| Deploy Local 页 | 构建期剔除 telegram/debug 等 |

## OI

见 `oi_mornitor/docs/signals-and-decision-logic.md` 与 `module-status.md` UNKNOWN。

## 报告新问题

追加本文件一行 + 可选 Git issue；若已修复则移入「已关闭」并注明 commit。