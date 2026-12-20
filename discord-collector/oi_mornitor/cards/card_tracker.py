"""卡片订单 SQLite（仅 card_orders 表）。"""
from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Any

from oi_mornitor.config import SANDBOX_STATE_DB
from oi_mornitor.sqlite_util import connect as sqlite_connect

# payload 里仅时间戳变化时不落盘
_SKIP_PAYLOAD_KEYS = frozenset({"last_price_ts", "updated_at"})


def _norm_payload(payload: Any) -> Any:
    if not isinstance(payload, dict):
        return payload
    out = {k: v for k, v in payload.items() if k not in _SKIP_PAYLOAD_KEYS}
    return out


def _stable_json(obj: Any) -> str:
    try:
        return json.dumps(obj, ensure_ascii=False, sort_keys=True, default=str)
    except TypeError:
        return str(obj)


class CardTracker:
    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = Path(db_path or SANDBOX_STATE_DB)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._conn: sqlite3.Connection | None = None
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        """复用单一连接，避免每次 upsert 泄漏句柄（sqlite3 with 不关闭连接）。"""
        if self._conn is not None:
            try:
                self._conn.execute("SELECT 1")
                return self._conn
            except sqlite3.Error:
                try:
                    self._conn.close()
                except Exception:
                    pass
                self._conn = None
        self._conn = sqlite_connect(self.db_path)
        return self._conn

    def close(self) -> None:
        if self._conn is not None:
            try:
                self._conn.close()
            except Exception:
                pass
            self._conn = None

    def _init_db(self) -> None:
        conn = self._connect()
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS card_orders (
                card_id TEXT PRIMARY KEY,
                symbol TEXT NOT NULL,
                side TEXT NOT NULL,
                status TEXT NOT NULL,
                payload_json TEXT NOT NULL,
                position_id INTEGER,
                created_at REAL NOT NULL,
                updated_at REAL NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_card_orders_status ON card_orders(status);
            """
        )
        conn.commit()

    def _row_unchanged(self, row: sqlite3.Row | None, order: dict[str, Any], payload_json: str) -> bool:
        if row is None:
            return False
        if str(row["symbol"] or "").upper() != str(order.get("symbol") or "").upper():
            return False
        if str(row["side"] or "").upper() != str(order.get("side") or "").upper():
            return False
        if str(row["status"] or "") != str(order.get("status") or ""):
            return False
        prev_pos = row["position_id"]
        next_pos = order.get("position_id")
        if prev_pos != next_pos:
            return False
        try:
            prev_payload = json.loads(row["payload_json"] or "{}")
        except (TypeError, json.JSONDecodeError):
            prev_payload = {}
        try:
            next_payload = json.loads(payload_json or "{}")
        except (TypeError, json.JSONDecodeError):
            next_payload = {}
        return _stable_json(_norm_payload(prev_payload)) == _stable_json(_norm_payload(next_payload))

    def upsert_card_order(self, order: dict[str, Any]) -> bool:
        """写入一条；内容/价格未变则跳过。返回是否真正写入。"""
        return self.upsert_card_orders([order]) > 0

    def upsert_card_orders(self, orders: list[dict[str, Any]]) -> int:
        """同一事务批量 upsert；跳过未变更行。返回写入条数。"""
        if not orders:
            return 0
        now = time.time()
        conn = self._connect()
        wrote = 0
        try:
            conn.execute("BEGIN")
            for order in orders:
                card_id = str(order["card_id"]).upper()
                payload_obj = order.get("payload") or order
                payload_json = json.dumps(payload_obj, ensure_ascii=False)
                row = conn.execute(
                    "SELECT symbol, side, status, payload_json, position_id, created_at FROM card_orders WHERE card_id = ?",
                    (card_id,),
                ).fetchone()
                if self._row_unchanged(row, order, payload_json):
                    continue
                conn.execute(
                    """
                    INSERT INTO card_orders (
                        card_id, symbol, side, status, payload_json, position_id, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(card_id) DO UPDATE SET
                        symbol=excluded.symbol,
                        side=excluded.side,
                        status=excluded.status,
                        payload_json=excluded.payload_json,
                        position_id=excluded.position_id,
                        updated_at=excluded.updated_at
                    """,
                    (
                        card_id,
                        str(order["symbol"]).upper(),
                        str(order["side"]).upper(),
                        str(order["status"]),
                        payload_json,
                        order.get("position_id"),
                        float(order["created_at"]) if order.get("created_at") is not None else (float(row["created_at"]) if row is not None else now),
                        now,
                    ),
                )
                wrote += 1
            if wrote == 0:
                conn.rollback()
            else:
                conn.commit()
        except Exception:
            try:
                conn.rollback()
            except Exception:
                pass
            raise
        return wrote

    def get_card_order(self, card_id: str) -> dict[str, Any] | None:
        conn = self._connect()
        row = conn.execute(
            "SELECT * FROM card_orders WHERE card_id = ?",
            (str(card_id).upper(),),
        ).fetchone()
        return self._row_to_card(row) if row else None

    def list_card_orders(self, *, status: str | None = None, limit: int = 200) -> list[dict[str, Any]]:
        conn = self._connect()
        if status:
            rows = conn.execute(
                """
                SELECT * FROM card_orders WHERE status = ?
                ORDER BY updated_at DESC LIMIT ?
                """,
                (status, int(limit)),
            ).fetchall()
        else:
            rows = conn.execute(
                """
                SELECT * FROM card_orders
                ORDER BY updated_at DESC LIMIT ?
                """,
                (int(limit),),
            ).fetchall()
        return [self._row_to_card(r) for r in rows]

    def list_active_card_orders(self) -> list[dict[str, Any]]:
        conn = self._connect()
        rows = conn.execute(
            """
            SELECT * FROM card_orders
            WHERE status IN ('watching', 'near', 'ordered', 'filled')
            ORDER BY updated_at DESC
            """
        ).fetchall()
        return [self._row_to_card(r) for r in rows]

    @staticmethod
    def _row_to_card(row: sqlite3.Row) -> dict[str, Any]:
        try:
            payload = json.loads(row["payload_json"] or "{}")
        except (TypeError, json.JSONDecodeError):
            payload = {}
        flat = {
            k: v
            for k, v in payload.items()
            if k not in ("card_id", "symbol", "side", "created_at", "updated_at", "payload")
        }
        return {
            "card_id": str(row["card_id"]),
            "symbol": str(row["symbol"]),
            "side": str(row["side"]),
            "status": str(row["status"]),
            "position_id": row["position_id"],
            "created_at": float(row["created_at"] or 0),
            "updated_at": float(row["updated_at"] or 0),
            "payload": payload,
            **flat,
        }
