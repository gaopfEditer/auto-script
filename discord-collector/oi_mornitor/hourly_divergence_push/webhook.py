"""Grok Bot automation webhook。"""
from __future__ import annotations

import json
import os
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_WEBHOOK_URL = (
    "https://api2.cursor.sh/automations/webhook/ea00ce7e-86fc-543f-a0ae-dbef5662da50"
)
DEFAULT_ENV = Path.home() / ".grokbot" / "hourly-divergence" / "config.env"


def load_env_file(path: Path) -> None:
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip())


def resolve_webhook_secret() -> str:
    for name in (
        "ROUTINE_WEBHOOK_SECRET_EA00CE7E86FC",
        "HOURLY_DIV_WEBHOOK_SECRET",
        "HOURLY_DIV_WEBHOOK_KEY",
    ):
        v = os.environ.get(name, "").strip()
        if v:
            return v
    return ""


def resolve_webhook_url() -> str:
    return (
        os.environ.get("HOURLY_DIV_WEBHOOK_URL", "").strip()
        or DEFAULT_WEBHOOK_URL
    )


def post_webhook(*, url: str, secret: str, text: str, dry_run: bool = False) -> None:
    payload = {
        "text": text,
        "message": text,
        "source": "hourly_divergence_signal_push",
    }
    if dry_run:
        return
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {secret}",
        },
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        resp.read()