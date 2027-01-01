"""各 strategy_id 的资产分层、侧重与风格元数据（load_registry 合并进 strategies.yaml）。"""
from __future__ import annotations

_MAJOR = {
    "target_universes": ["crypto_majors"],
    "asset_tiers": ["major_crypto"],
    "applicable_assets": ["BTCUSDT", "ETHUSDT"],
    "excluded_assets": [],
    "not_applicable_tiers": ["us_equity", "us_equity_perp"],
    "not_applicable_notes": "禁止与 us_equity_perps 宇宙混表；山寨用 crypto_alts 宇宙",
}

_ALT_OK = {
    "target_universes": ["crypto_majors", "crypto_alts"],
    "asset_tiers": ["major_crypto", "high_vol_alt"],
    "applicable_assets": [],
    "excluded_assets": [],
    "not_applicable_tiers": ["us_equity", "us_equity_perp"],
    "not_applicable_notes": "山寨须在 crypto_alts 分表；与 BTC 不可混排",
}

_ALT_ONLY = {
    "target_universes": ["crypto_alts"],
    "asset_tiers": ["high_vol_alt"],
    "applicable_assets": [],
    "excluded_assets": [],
    "not_applicable_tiers": ["us_equity", "us_equity_perp", "major_crypto"],
    "not_applicable_notes": "仅 crypto_alts 宇宙（热点/新上/高波动）",
}

_US_PERP = {
    "target_universes": ["us_equity_perps"],
    "asset_tiers": ["us_equity_perp"],
    "applicable_assets": [],
    "excluded_assets": ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
    "not_applicable_tiers": ["major_crypto", "high_vol_alt"],
    "not_applicable_notes": "仅 us_equity_perps；与 crypto_* 永久分表",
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
    "primary_tier": "us_equity_perp",
    "summary": "us_equity_perps：会话/VWAP/缺口；与 crypto 宇宙永不同表",
    "recommended_assets": ["QQQUSDT", "SPYUSDT", "AAPLUSDT", "NVDAUSDT"],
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
  # —— S13+ / C23+：对接 oi_mornitor 模块的研究假设（仅 OHLCV 或未伪造 OI）——
    "S13": {
        **_US_PERP,
        "style": "vwap_session",
        "intervals_recommended": ["15m", "1h"],
        "asset_focus": {**_FOCUS_US, "summary": "VWAP 下方拉伸 + reclaim（pa/vwap_sessions）"},
    },
    "S14": {
        **_ALT_ONLY,
        "style": "fake_breakout",
        "intervals_recommended": ["15m", "1h"],
        "asset_focus": {**_FOCUS_ALT_VOL, "summary": "小级别假跌破（STV2 s06 简化）"},
    },
    "S15": {
        **_ALT_ONLY,
        "style": "volatility_reversal",
        "intervals_recommended": ["15m", "1h"],
        "asset_focus": _FOCUS_ALT_VOL,
    },
    "S16": {
        **_MAJOR,
        "style": "trend_continuation",
        "intervals_recommended": ["15m", "1h", "4h"],
        "asset_focus": {**_FOCUS_MAJOR_MTF, "summary": "EMA21 趋势回踩（tight_sl_15m 思路简化）"},
    },
    "S17": {
        **_ALT_ONLY,
        "style": "volatility_reversal",
        "intervals_recommended": ["15m", "1h"],
        "asset_focus": {**_FOCUS_ALT_VOL, "summary": "区间极端放量（range_extreme_volume 简化）"},
    },
    "C23": {
        **_MAJOR,
        "style": "trend_continuation",
        "intervals_recommended": ["1h", "4h"],
        "asset_focus": {**_FOCUS_MAJOR_MTF, "summary": "pullback_engine：上升趋势 RSI 回调至 EMA21 带"},
    },
    "C24": {
        **_ALT_ONLY,
        "style": "fake_breakout",
        "intervals_recommended": ["15m", "1h"],
        "asset_focus": _FOCUS_ALT_VOL,
    },
    "C25": {
        **_US_PERP,
        "style": "mean_reversion_session",
        "intervals_recommended": ["15m", "1h"],
        "asset_focus": _FOCUS_US,
    },
    "C26": {
        **_US_PERP,
        "style": "trend_continuation",
        "intervals_recommended": ["1h", "4h"],
        "asset_focus": {**_FOCUS_US, "summary": "Sequoia 均线金叉放量（美股 perp OHLCV 版）"},
    },
    "C27": {
        **_MAJOR,
        "style": "fake_breakout",
        "intervals_recommended": ["1h", "4h"],
        "asset_focus": _FOCUS_MAJOR_FB,
    },
}


def all_strategy_ids() -> list[str]:
    return list(REGISTRY_ENRICHMENT.keys())