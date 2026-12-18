# telegram 模块总览（P1）

## 定位

仓库根 **`telegram/`**：基于 **Telethon** 的用户会话脚本，与 `discord-collector` **平级**。主要职责：

1. **监听** Telegram 群/频道新消息  
2. **解析** 交易信号（规则 + `#prom` 约定）  
3. **主群建卡**：HTTP → discord-collector `POST /api/v1/cards`  
4. **次要群**：整理后推送（`push_chat`），不必然建卡  

**不在此目录**：Bitget/WEEX 下单（在 discord-collector Node）。

## 入口脚本

| 脚本 | 用途 |
|------|------|
| `listen.py` | **生产**：实时 `NewMessage` |
| `poll_groups.py` | 定时轮询，本地水位 JSON |
| `list_groups.py` | 只打印，不建卡 |
| `trade_card_pusher.py` | 主群信号窗口合并推 API |
| `trade_signal_detect.py` | 解析币种/方向/入场/TP/SL |

配置：`monitored_groups.txt`、`channel_profiles.json`（示例 `channel_profiles.example.json`）、`config.py` + env。

## 与 discord-collector 关系

| 关联 | 说明 |
|------|------|
| **数据** | 卡片写入 DC MySQL，TG 不直连库 |
| **进程** | DC `telegram-supervisor.mjs` 可守护 `listen.py` |
| **配置** | `discord-collector` 读 `telegram/channel_profiles.json`（下单/展示） |
| **代码共享** | **无** 共用 npm/pip 包；仅路径兄弟 + HTTP |

独立运行：仅启动 `telegram/listen.py` + DC `collect:ui` 即可，**不必**改 DC 源码。

## 子文档

- [architecture.md](./architecture.md)
- [data-flow.md](./data-flow.md)
- [interfaces.md](./interfaces.md)
- [constraints.md](./constraints.md)

## 运行

```bash
cd telegram
python listen.py
```

需 `API_ID`/`API_HASH`、`.session` 已登录。详见 `USAGE.md`（日志）、`listen.py` docstring。