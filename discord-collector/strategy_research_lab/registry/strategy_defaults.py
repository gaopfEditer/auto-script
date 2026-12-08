"""各 strategy_id 的资产分层与风格元数据（load_registry 合并进 strategies.yaml）。"""
from __future__ import annotations

_MAJOR = {
    "asset_tiers": ["major_crypto"],
    "applicable_assets": ["BTCUSDT", "ETHUSDT"],
    "excluded_assets": [],
    "not_applicable_tiers": ["us_equity"],
    "not_applicable_notes": "禁止与美股/ETF 混合统计；山寨需改用 high_vol_alt 阈值",
}
_ALT_OK = {
    "asset_tiers": ["major_crypto", "high_vol_alt"],
    "applicable_assets": ["BTCUSDT", "ETHUSDT"],
    "excluded_assets": [],
    "not_applicable_tiers": ["us_equity"],
    "not_applicable_notes": "山寨默认可跑但须独立阈值；与 BTC 不可混表",
}

REGISTRY_ENRICHMENT: dict[str, dict] = {
    "S01": {**_MAJOR, "style": "mean_reversion", "intervals_recommended": ["15m", "1h", "4h"]},
    "S02": {**_MAJOR, "style": "mean_reversion", "intervals_recommended": ["1h", "4h"]},
    "S04": {**_MAJOR, "style": "mean_reversion", "intervals_recommended": ["15m", "1h"]},
    "S05": {**_MAJOR, "style": "mean_reversion", "intervals_recommended": ["15m", "1h"]},
    "S06": {**_MAJOR, "style": "mean_reversion", "intervals_recommended": ["15m", "1h"]},
    "S07": {**_MAJOR, "style": "fake_breakout", "intervals_recommended": ["1h", "4h"]},
    "S08": {**_MAJOR, "style": "fake_breakout", "intervals_recommended": ["15m", "1h"]},
    "S09": {
        **_MAJOR,
        "style": "flow_divergence",
        "intervals_recommended": ["15m", "1h"],
        "not_applicable_notes": "缺 OI/CVD 不跑；有数据也不与美股混表",
    },
    "S11": {**_MAJOR, "style": "trend_continuation", "intervals_recommended": ["15m", "1h", "4h"]},
    "P0-RSI": {**_ALT_OK, "style": "benchmark", "intervals_recommended": ["15m", "1h", "4h"]},
    "P0-CCI": {**_ALT_OK, "style": "benchmark", "intervals_recommended": ["1h", "4h"]},
    "P0-STOCH": {**_ALT_OK, "style": "benchmark", "intervals_recommended": ["15m", "1h"]},
    "P0-MACD-HIST": {**_MAJOR, "style": "benchmark", "intervals_recommended": ["1h", "4h"]},
    "P0-EMA-DEV": {**_MAJOR, "style": "benchmark", "intervals_recommended": ["1h", "4h"]},
    "C13": {**_ALT_OK, "style": "fake_breakout", "intervals_recommended": ["1h", "4h"]},
    "C14": {**_ALT_OK, "style": "fake_breakout", "intervals_recommended": ["15m", "1h"]},
    "C15": {**_MAJOR, "style": "fake_breakout", "intervals_recommended": ["1h", "4h"]},
    "C16": {**_ALT_OK, "style": "volatility_reversal", "intervals_recommended": ["15m", "1h"]},
    "C17": {**_MAJOR, "style": "trend_continuation", "intervals_recommended": ["1h", "4h"]},
    "C18": {**_MAJOR, "style": "trend_continuation", "intervals_recommended": ["1h", "4h"]},
    "C19": {**_ALT_OK, "style": "mean_reversion", "intervals_recommended": ["15m", "1h"]},
    "C20": {**_MAJOR, "style": "structure_breakout", "intervals_recommended": ["1h", "4h"]},
    "C21": {
        "asset_tiers": ["major_crypto"],
        "applicable_assets": ["BTCUSDT", "ETHUSDT"],
        "excluded_assets": [],
        "not_applicable_tiers": ["us_equity"],
        "style": "vwap_session",
        "intervals_recommended": ["15m", "1h"],
        "not_applicable_notes": "美股 VWAP/时段语义见 asset_tiers.us_equity；加密 24h 仅近似",
    },
    "C22": {**_MAJOR, "style": "trend_continuation", "intervals_recommended": ["15m", "1h", "4h"]},
}