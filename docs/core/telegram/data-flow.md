# telegram 数据流

## 1. 主群建卡

```
新消息 (main_monitored 群)
  → looks_like_trade_message / trade_signal_detect
  → TradeCardPusher 窗口合并
  → cards_client.post_card(...)
  → discord-collector POST /api/v1/cards
  → discord_signal_cards + 可选 Show inject
```

`#prom` 立即建卡；10 分钟内补 TP/SL 再 POST（`mergeWindowMs`）。

## 2. 次要群

```
monitored 群消息
  → 检测信号片段
  → push_chat 推送（非主卡 API）
```

## 3. CDP / UI Feed

`UiFeedPusher` + `channel_profiles` 中 **`send`** 白名单 → 供 DC 侧 CDP/展示链路（非下单）。

## 4. discord-collector 反向数据

| DC → TG | 说明 |
|---------|------|
| Discord 信号推送 | `discord-telegram-message-push.js` |
| OI 形态 TG | Python `notify_telegram`（非 telegram/ 目录） |
| 归档卡片展示 | Vue `/telegram` Local 页读 DC API |

**telegram/ 脚本不消费 OI WebSocket。**

## 5. 输入输出小结

| 输入 | 输出 |
|------|------|
| TG 群文本/图 | HTTP JSON 卡片 |
| env: CARDS_API_* | MySQL（经 DC） |
| channel_profiles | DC 自动下单/展示元数据 |