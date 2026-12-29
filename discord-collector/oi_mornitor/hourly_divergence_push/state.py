"""已推送事件去重（防同一信号每整点重复）。"""
from __future__ import annotations

import json
from pathlib import Path

DEFAULT_STATE_PATH = Path.home() / ".grokbot" / "hourly-divergence" / "push_state.json"


def load_state(path: Path = DEFAULT_STATE_PATH) -> dict:
    if path.is_file():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"sent_keys": []}


def save_state(state: dict, path: Path = DEFAULT_STATE_PATH) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def was_sent(key: str, state: dict) -> bool:
    sent = state.get("sent_keys") or []
    return key in sent


def mark_sent(keys: list[str], state: dict) -> None:
    sent = list(state.get("sent_keys") or [])
    for k in keys:
        if k not in sent:
            sent.append(k)
    # 控制体积：只保留最近 5000 条
    if len(sent) > 5000:
        sent = sent[-5000:]
    state["sent_keys"] = sent