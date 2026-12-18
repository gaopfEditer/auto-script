# telegram 约束

## 开发约束（Cursor）

见 `.cursor/rules/telegram-listen.mdc`：

- 未点名不要改 `telegram/`（与 AGENTS 一致）
- 建卡只走开放 API
- `#prom` 语义固定
- 无 PATCH，合并用再 POST

## 运行约束

| 项 | 说明 |
|----|------|
| 单 session | 同一 `.session` 不宜多进程长期并行（SQLite 锁） |
| 工作目录 | 建议在 `telegram/` 下跑，会话路径一致 |
| 下单 | **listen 不下单**；`placeAnOrder` 由 DC 判定 |

## 修改影响

| 改动 | 可能影响 |
|------|----------|
| `trade_signal_detect.py` | 漏卡/错解析 → 建卡内容 |
| `cards_client.py` | API 兼容性 |
| `channel_profiles.json` | DC 展示 + 自动下单白名单 |
| `listen.py` 监听列表 | 流量与建卡来源 |

**通常不影响**：Discord CDP、OI 扫描逻辑。

## 依赖 discord-collector 时

- `collect:ui` 必须可达（建卡）
- `CARDS_API_KEY` 与服务器一致

否则 listen 可运行但建卡失败（以日志/`signal_pipeline_log` 为准）。