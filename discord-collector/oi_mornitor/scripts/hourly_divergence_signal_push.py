#!/usr/bin/env python3
"""整点背离信号 → 专用 Grok Bot「整点背离信号」（不下单、不碰跟单 live-feed）。"""
from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

_REPO = Path(__file__).resolve().parents[2]
if str(_REPO) not in sys.path:
    sys.path.insert(0, str(_REPO))

from oi_mornitor.hourly_divergence_push.runner import run_push_once
from oi_mornitor.hourly_divergence_push.webhook import DEFAULT_ENV, load_env_file

BJ = ZoneInfo("Asia/Shanghai")


def _parse_now(raw: str | None) -> datetime | None:
    if not raw:
        return None
    s = raw.strip()
    if s.isdigit():
        return datetime.fromtimestamp(int(s), tz=BJ)
    return datetime.fromisoformat(s).astimezone(BJ)


def main() -> int:
    parser = argparse.ArgumentParser(description="整点背离信号 webhook 推送")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="只扫描并打印 JSON 结果，不 POST、不写 state",
    )
    parser.add_argument(
        "--env-file",
        default=os.environ.get("HOURLY_DIV_ENV", str(DEFAULT_ENV)),
        help="本地 secrets 配置（不进 git）",
    )
    parser.add_argument(
        "--now",
        default="",
        help="模拟当前北京时间（ISO 或 unix 秒），用于测试时间窗",
    )
    parser.add_argument("-v", "--verbose", action="store_true")
    args = parser.parse_args()

    load_env_file(Path(args.env_file))

    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.INFO,
        format="%(levelname)s %(message)s",
    )

    now_bj = _parse_now(args.now or None)
    result = asyncio.run(run_push_once(dry_run=args.dry_run, now_bj=now_bj))
    print(json.dumps(result, ensure_ascii=False, indent=2))

    if result.get("skipped") == "missing_webhook_secret":
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())