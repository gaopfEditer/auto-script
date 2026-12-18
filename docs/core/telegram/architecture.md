# telegram 架构

## 层次

```
Telethon session (session.py)
  → listen.py / poll_groups.py（事件或轮询）
       → message_format / trade_signal_detect
       → TradeCardPusher / UiFeedPusher / trade_signal_pusher
            → cards_client.py (HTTP)
            → trade_notify / CDP 相关 push（按 channel_profiles send）
```

## 配置层

- `config.py` — API、会话名、监听 id、`CARDS_API_BASE_URL` / key  
- `channel_profiles.json` — 群元数据、`send`、`placeAnOrder`、`only_names`（DC 与 listen 共读路径约定：profiles 在 `telegram/` 下，DC 通过 `telegram-channel-profiles.js` 读取）

## 与 discord-collector 进程关系

```mermaid
sequenceDiagram
  participant L as listen.py
  participant DC as collector-ui-server
  participant DB as MySQL
  L->>DC: POST /api/v1/cards
  DC->>DB: discord_signal_cards
  Note over DC: supervisor 可选启动 L
```

## 回溯/工具（非主链路）

`backfill_scan.py`, `trade_backfill_engine.py`, `fetch_channel_range.py` — 历史与回测缓存（`.backfill_cache/`）；与 DC `telegram-backfill-api.js` 业务相关但代码分离。