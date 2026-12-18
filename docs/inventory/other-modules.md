# 其它模块轻量索引（P2）

**不深读代码**；任务涉及某目录时再展开。依赖列「与 P0/P1」关系。

| 目录 | 功能概述 | 技术栈 | 典型入口 | 与核心依赖 |
|------|----------|--------|----------|------------|
| `stream-collector/` | 流采集 + Vue UI（兄弟项目） | Node + Vue | `collector-ui-vue`, `src/` | **无**强制依赖 DC；结构类似 |
| `youtube-fetch/` | YouTube 文稿拉取服务 | Node | `src/`, :3920 | DC **代理** `youtube-fetch-proxy.js` |
| `youtube-fetch-py/` | Python 版拉取 | Python | `youtube_fetch/` | 可选，与 DC 弱相关 |
| `workflow/` | 工作流前端/API 碎片 | TS/Vue | `workflow/frontend` | **无** |
| `realtime-btc/` | BTC 实时指标实验 | Python | `realtime_btc/` | **无** |
| `tv_ws/` | TradingView/WS 小工具 | JS | 根目录脚本 | **无** |
| `dealMsg/` | 消息/TV playwright 等 | 混合 | `tv_playwright/` | **无** |
| `post_card/` | 发帖/卡片工具 | Python | `tests/` | **无** |
| `binance/` | Binance 小脚本 | ？ | 少量文件 | **无** |
| `prompts/` | 提示词模板 | 文本 | — | **无** |
| `system/` | 系统脚本 | ？ | 1 文件级 | **无** |
| `macstudio/` | 本机/部署备忘 | ？ | — | **无** |
| `test/` | 根级杂项测试 | — | — | **无** |
| `auto_git_commit_and_set_task/` | 自动 git 任务 | — | — | **无** |

## 仓库根工具

| 文件 | 用途 |
|------|------|
| `kill-port.bat` | 本机杀端口 |
| `startwin.config.json` | 开机启动项 |
| `git_repos.py` / `pull_code.bat` | 多仓库拉取 |

## 何时升级文档

某 P2 模块重新投入开发时：在 `docs/core/<name>/overview.md` 升格为 P1，并更新本表状态。