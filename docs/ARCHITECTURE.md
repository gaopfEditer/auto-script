# 仓库级架构

## 物理布局

```
script/                          # 仓库根（亦称 auto-script）
├── AGENTS.md                    # Agent 短入口
├── docs/                        # 本知识库（多 Agent）
├── discord-collector/           # P0
├── telegram/                    # P1
└── …                            # P2，见 inventory/
```

## 逻辑架构（P0 中心）

```mermaid
flowchart TB
  subgraph ingest [采集]
    Chrome[Chrome CDP 9222]
    CDP[cdp-ws-monitor]
    Chrome --> CDP
  end
  subgraph node [discord-collector Node :3851]
    Ingest[discord-message-ingest]
    Cards[discord-signal-card-service]
    API[REST + WS]
    CDP --> Ingest
    Ingest --> Cards
    Cards --> API
  end
  subgraph storage [存储]
    MySQL[(MySQL)]
    Ingest --> MySQL
    Cards --> MySQL
  end
  subgraph consumers [消费]
    Vue[collector-ui-vue]
    TGpush[Discord→TG 推送]
    Trade[Bitget / WEEX]
    Sink[CARD_SINK → OI]
    Vue --> API
    Cards --> TGpush
    Cards --> Trade
    Cards --> Sink
  end
  subgraph py [Python 子服务]
    OI[oi_mornitor :8765]
    News[news_mornitor :8770]
    Sink --> OI
  end
```

依据：[`discord-collector/docs/development.md`](../discord-collector/docs/development.md) §4。

## 跨模块：telegram ↔ discord-collector

| 方向 | 机制 | 代码依据 |
|------|------|----------|
| TG → 卡片库 | `cards_client.py` → `POST /api/v1/cards` + `CARDS_API_KEY` | `telegram/cards_client.py`, `discord-collector/docs/cards-api.md` |
| DC → TG 监听 | `scripts/telegram-supervisor.mjs` spawn `telegram/listen.py` | `collector-ui-server.js` import supervisor |
| DC → TG 推送 | `discord-telegram-message-push.js`、信号卡片 TG | `config.telegramSendUrl` |
| 自动下单白名单 | **Node**：`telegram/channel_profiles.json` 的 `placeAnOrder` | `trade-platform-toggles.js`, `telegram-auto-trade.js` |
| TG 脚本不下单 | `listen.py` docstring 明确 | `telegram/listen.py` |

**独立部分**：`telegram/` 内 Telethon 会话、解析规则、`monitored_groups.txt`；不与 `store.js` 直连 MySQL。

## OI 边界（硬约束）

- 卡片现价 / K 线：**Node** `card-price-fetch.js` 等
- OI：雷达、形态、沙盒、**TG 形态卡片**；经 `CARD_SINK_*` **接收**卡片  
- 详见 Cursor 规则 `discord-collector-overview.mdc`、`oi-mornitor.mdc`

## 进程与端口（常用）

| 端口 | 服务 |
|------|------|
| 3851 | `pnpm run collect:ui` |
| 5178 | `pnpm run dev:ui-vue` |
| 8765 | OI Monitor |
| 8770 | news_mornitor |
| 9222 | Chrome CDP（Discord） |
| 8000 | 可选本机 TG send 网关 |

完整表：[`development.md`](../discord-collector/docs/development.md) §3。