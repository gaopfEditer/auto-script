"""北京时间推送窗口：每日 06:00～次日 02:00（含端点），02:00～06:00 不推。"""
from __future__ import annotations

from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

BJ = ZoneInfo("Asia/Shanghai")


def hour_end_floor_bj(dt: datetime) -> datetime:
    """所在整点（分钟秒归零）。"""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=BJ)
    else:
        dt = dt.astimezone(BJ)
    return dt.replace(minute=0, second=0, microsecond=0)


def reporting_hour_window(now_bj: datetime) -> tuple[datetime, datetime]:
    """
    本次运行应对账的上一整点小时：(start, end]，左开右闭的毫秒边界在调用方转换。
    例：10:05 运行 → 报告 (09:00, 10:00] 内确认的触发。
    """
    end = hour_end_floor_bj(now_bj)
    start = end - timedelta(hours=1)
    return start, end


def push_allowed_at_hour_end(hour_end_bj: datetime) -> bool:
    """该整点是否允许推送（按 hour_end 判断）。"""
    h = hour_end_floor_bj(hour_end_bj).hour
    if h >= 6:
        return True
    if h <= 2:
        return True
    return False


def confirm_in_window(confirm_close_ms: int, start_bj: datetime, end_bj: datetime) -> bool:
    start_ms = int(start_bj.timestamp() * 1000)
    end_ms = int(end_bj.timestamp() * 1000)
    return start_ms < confirm_close_ms <= end_ms