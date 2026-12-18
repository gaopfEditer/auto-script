# 数据库（MySQL）

**运行时真相源**：`discord-collector/src/store.js`（`CREATE TABLE` / `ALTER` / 查询）。  
**参考**：`discord-collector/schema/init.sql`（首次建库，不可替代运行时迁移）。

## 核心业务表

| 表 | 用途 |
|----|------|
| `discord_messages` | 频道消息原文与元数据 |
| `discord_signal_cards` | **信号卡片主表**（归档、评估、执行共用） |
| `discord_channels` / `discord_guilds` | 频道/服务器缓存 |
| `discord_channel_message_dedup` | 消息/卡片去重 |
| `discord_channel_text_cache` | 文本缓存 |

## 社区（可选功能）

`community_members`, `community_posts`, `community_comments`, `community_likes`, `community_checkins`, `community_tips`, `community_chat_messages`, `community_feed_messages`, `community_twitter_authors`, `community_admin_audit`

## Twitter CDP

`twitter_seen_tweets`

## 其它

`frames` — CDP 调试帧（若启用）

## OI / Telegram 本地数据（非 MySQL）

| 存储 | 路径 |
|------|------|
| OI 形态状态 | `oi_mornitor/data/pattern_state.db` 等 |
| 胜率 JSON | `oi_mornitor/data/pattern_alert_stats.json` |
| TG listen 状态 | `telegram/.session`、`telegram/channel_profiles.json` |

## 变更检查清单

1. `store.js` 迁移 + 读写 API  
2. `createOfflineStore` 同名 stub  
3. 评估/开放 API 是否读新字段  
4. 更新本文件表列表（无需抄全列）

列级文档：**未导出**；改表时请 `grep` `store.js` 对应表名。