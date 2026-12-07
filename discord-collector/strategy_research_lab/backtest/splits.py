from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class TimeSplit:
    train_end: int
    val_end: int
    n_bars: int


def chronological_splits(n_bars: int, train_ratio: float = 0.5, val_ratio: float = 0.25) -> TimeSplit:
    if n_bars < 30:
        te = max(1, int(n_bars * train_ratio))
        ve = max(te + 1, int(n_bars * (train_ratio + val_ratio)))
        return TimeSplit(train_end=te, val_end=min(ve, n_bars - 1), n_bars=n_bars)
    te = int(n_bars * train_ratio)
    ve = int(n_bars * (train_ratio + val_ratio))
    return TimeSplit(train_end=te, val_end=ve, n_bars=n_bars)


def segment_for_index(idx: int, split: TimeSplit) -> str:
    if idx < split.train_end:
        return "train"
    if idx < split.val_end:
        return "validation"
    return "oos"