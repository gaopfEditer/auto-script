"""各 strategy_id 的资产分层、侧重与风格元数据（load_registry 合并进 strategies.yaml）。"""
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

_FOCUS_MAJOR_MTF = {
    "primary_tier": "major_crypto",
    "summary": "BTC/ETH：多周期共振、趋势中继；固定极端阈值辅、分位优先",
    "recommended_assets": ["BTCUSDT", "ETHUSDT"],
    "not_recommended_assets": [],
    "not_recommended_primary_for_tiers": ["high_vol_alt", "us_equity"],
}

_FOCUS_MAJOR_MR = {
    "primary_tier": "major_crypto",
    "summary": "BTC/ETH：相对稳健均值回归；大周期震荡；分位+固定并用",
    "recommended_assets": ["BTCUSDT", "ETHUSDT"],
    "not_recommended_assets": [],
    "not_recommended_primary_for_tiers": ["high_vol_alt"],
}

_FOCUS_MAJOR_FB = {
    "primary_tier": "major_crypto",
    "summary": "BTC/ETH：结构/假突破失败；1h/4h 为主",
    "recommended_assets": ["BTCUSDT", "ETHUSDT"],
    "not_recommended_assets": [],
    "not_recommended_primary_for_tiers": ["us_equity"],
}

_FOCUS_ALT_VOL = {
    "primary_tier": "high_vol_alt",
    "summary": "山寨主线：ATR/波动扩张衰减、放量假突破/假跌破、短持仓；BTC 上仅作对照",
    "recommended_assets": ["SOLUSDT", "DOGEUSDT"],
    "not_recommended_assets": [],
    "not_recommended_primary_for_tiers": ["us_equity"],
}

_FOCUS_US = {
    "primary_tier": "us_equity",
    "summary": "美股/ETF：会话/VWAP/缺口；本批无数据不与加密混表",
    "recommended_assets": ["SPY", "QQQ"],
    "not_recommended_assets": ["BTCUSDT", "ETHUSDT"],
    "not_recommended_primary_for_tiers": ["major_crypto", "high_vol_alt"],
}

REGISTRY_ENRICHMENT: dict[str, dict] = {
    "S01": {
        **_MAJOR,
        "style": "mean_reversion",
        "intervals_recommended": ["15m", "1h", "4h"],
        "asset_focus": _FOCUS_MAJOR_MR,
    },
    "S02": {**_MAJOR, "style": "mean_reversion", "intervals_recommended": ["1h", "4h"], "asset_focus": _FOCUS_MAJOR_MR},
    "S04": {
        **_MAJOR,
        "style": "mean_reversion",
        "intervals_recommended": ["15m", "1h"],
        "asset_focus": {
            **_FOCUS_MAJOR_MR,
            "summary": "BTC/ETH 量价衰竭均值回归；不宜作为山寨主线",
            "not_recommended_primary_for_tiers": ["high_vol_alt"],
        },
    },
    "S05": {**_MAJOR, "style": "mean_reversion", "intervals_recommended": ["15m", "1h"], "asset_focus": _FOCUS_ALT_VOL},
    "S06": {**_MAJOR, "style": "mean_reversion", "intervals_recommended": ["15m", "1h"], "asset_focus": _FOCUS_ALT_VOL},
    "S07": {**_MAJOR, "style": "fake_breakout", "intervals_recommended": ["1h", "4h"], "asset_focus": _FOCUS_MAJOR_FB},
    "S08": {**_MAJOR, "style": "fake_breakout", "intervals_recommended": ["15m", "1h"], "asset_focus": _FOCUS_MAJOR_FB},
    "S09": {
        **_MAJOR,
        "style": "flow_divergence",
        "intervals_recommended": ["15m", "1h"],
        "not_applicable_notes": "缺 OI/CVD 不跑",
        "asset_focus": {**_FOCUS_MAJOR_FB, "summary": "需 OI/CVD；有数据时偏 BTC/ETH 流动性标的"},
    },
    "S11": {**_MAJOR, "style": "trend_continuation", "intervals_recommended": ["15m", "1h", "4h"], "asset_focus": _FOCUS_MAJOR_MTF},
    "P0-RSI": {**_ALT_OK, "style": "benchmark", "intervals_recommended": ["15m", "1h", "4h"], "asset_focus": _FOCUS_MAJOR_MR},
    "P0-CCI": {**_ALT_OK, "style": "benchmark", "intervals_recommended": ["1h", "4h"], "asset_focus": _FOCUS_MAJOR_MR},
    "P0-STOCH": {**_ALT_OK, "style": "benchmark", "intervals_recommended": ["15m", "1h"], "asset_focus": _FOCUS_MAJOR_MR},
    "P0-MACD-HIST": {**_MAJOR, "style": "benchmark", "intervals_recommended": ["1h", "4h"], "asset_focus": _FOCUS_MAJOR_MR},
    "P0-EMA-DEV": {**_MAJOR, "style": "benchmark", "intervals_recommended": ["1h", "4h"], "asset_focus": _FOCUS_MAJOR_MR},
    "C13": {**_ALT_OK, "style": "fake_breakout", "intervals_recommended": ["1h", "4h"], "asset_focus": _FOCUS_ALT_VOL},
    "C14": {**_ALT_OK, "style": "fake_breakout", "intervals_recommended": ["15m", "1h"], "asset_focus": _FOCUS_ALT_VOL},
    "C15": {**_MAJOR, "style": "fake_breakout", "intervals_recommended": ["1h", "4h"], "asset_focus": _FOCUS_MAJOR_FB},
    "C16": {**_ALT_OK, "style": "volatility_reversal", "intervals_recommended": ["15m", "1h"], "asset_focus": _FOCUS_ALT_VOL},
    "C17": {**_MAJOR, "style": "trend_continuation", "intervals_recommended": ["1h", "4h"], "asset_focus": _FOCUS_MAJOR_MTF},
    "C18": {**_MAJOR, "style": "trend_continuation", "intervals_recommended": ["1h", "4h"], "asset_focus": _FOCUS_MAJOR_MTF},
    "C19": {**_ALT_OK, "style": "mean_reversion", "intervals_recommended": ["15m", "1h"], "asset_focus": _FOCUS_ALT_VOL},
    "C20": {**_MAJOR, "style": "structure_breakout", "intervals_recommended": ["1h", "4h"], "asset_focus": _FOCUS_MAJOR_MTF},
    "C21": {
        "asset_tiers": ["major_crypto"],
        "applicable_assets": ["BTCUSDT", "ETHUSDT"],
        "excluded_assets": [],
        "not_applicable_tiers": ["us_equity"],
        "style": "vwap_session",
        "intervals_recommended": ["15m", "1h"],
        "not_applicable_notes": "加密 24h VWAP 近似；美股会话见 us_equity",
        "asset_focus": {
            **_FOCUS_US,
            "primary_tier": "major_crypto",
            "summary": "BTC/ETH 日线 VWAP 近似；美股会话语义见 us_equity 框架",
            "recommended_assets": ["BTCUSDT", "ETHUSDT"],
            "not_recommended_assets": [],
        },
    },
    "C22": {**_MAJOR, "style": "trend_continuation", "intervals_recommended": ["15m", "1h", "4h"], "asset_focus": _FOCUS_MAJOR_MTF},
}


def all_strategy_ids() -> list[str]:
    return list(REGISTRY_ENRICHMENT.keys())