"""实验审计：记录全部尝试与参数组合。"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def append_experiment_log(path: Path, record: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    row = dict(record)
    row["logged_at"] = datetime.now(timezone.utc).isoformat()
    with path.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(row, ensure_ascii=False, default=str) + "\n")


def trial_counter(log_path: Path) -> int:
    if not log_path.is_file():
        return 0
    return sum(1 for _ in log_path.open(encoding="utf-8"))