#!/usr/bin/env python3
"""Measure 1-worker vs 4-worker CPU burst scaling and sustained quota clamping.

Pre-spawns worker processes behind a start barrier so process-fork overhead
does not skew short 3-second measurement windows.
"""
from __future__ import annotations

import argparse
import json
import math
import multiprocessing as mp
import os
import time
from typing import Any


def _fmt_s(x: float) -> str:
    if abs(x - round(x)) < 1e-6:
        return str(int(round(x)))
    return f"{round(x, 3):g}"


def _cleanup_procs(procs: list[Any], start_ev: Any, *, completed: bool) -> None:
    start_ev.set()
    for p in procs:
        if completed:
            p.join(timeout=10)
        if p.is_alive():
            p.terminate()
            p.join(timeout=5)
        if p.is_alive():
            p.kill()
            p.join(timeout=2)


def _cpu_work_loop(stop_at: float) -> int:
    acc = 0x9E3779B97F4A7C15
    iters = 0
    while time.monotonic() < stop_at:
        for _ in range(1024):
            acc = ((acc * 6364136223846793005) + 1442695040888963407) & 0xFFFFFFFFFFFFFFFF
            acc ^= acc >> 17
        iters += 1
    if acc == 0:
        return iters + 1
    return iters


def _worker_main(
    ready_q: mp.Queue[int],
    start_ev: Any,
    duration_secs: float,
    out_q: mp.Queue[int],
) -> None:
    ready_q.put(1)
    start_ev.wait()
    count = _cpu_work_loop(time.monotonic() + duration_secs)
    out_q.put(count)


def run_synchronized_workers(workers: int, duration_secs: float) -> int:
    ctx = mp.get_context("spawn")
    ready_q: mp.Queue[int] = ctx.Queue()
    out_q: mp.Queue[int] = ctx.Queue()
    start_ev = ctx.Event()
    procs = []
    for _ in range(workers):
        p = ctx.Process(
            target=_worker_main,
            args=(ready_q, start_ev, duration_secs, out_q),
        )
        p.daemon = True
        procs.append(p)
    completed = False
    try:
        for p in procs:
            p.start()
        for _ in procs:
            ready_q.get(timeout=30)
        start_ev.set()
        total = 0
        for _ in procs:
            total += out_q.get(timeout=max(30.0, duration_secs * 4.0))
        completed = True
        return total
    finally:
        _cleanup_procs(procs, start_ev, completed=completed)


def _sustained_worker_main(
    ready_q: mp.Queue[int],
    start_ev: Any,
    window_secs: float,
    windows: int,
    out_q: mp.Queue[list[int]],
) -> None:
    ready_q.put(1)
    start_ev.wait()
    t0 = time.monotonic()
    counts: list[int] = []
    for idx in range(windows):
        counts.append(_cpu_work_loop(t0 + (idx + 1) * window_secs))
    out_q.put(counts)


def run_sustained_4w(window_secs: float, windows: int) -> list[int]:
    ctx = mp.get_context("spawn")
    ready_q: mp.Queue[int] = ctx.Queue()
    out_q: mp.Queue[list[int]] = ctx.Queue()
    start_ev = ctx.Event()
    procs = []
    for _ in range(4):
        p = ctx.Process(
            target=_sustained_worker_main,
            args=(ready_q, start_ev, window_secs, windows, out_q),
        )
        p.daemon = True
        procs.append(p)
    completed = False
    try:
        for p in procs:
            p.start()
        for _ in procs:
            ready_q.get(timeout=30)
        start_ev.set()
        per_window = [0] * windows
        for _ in procs:
            worker_counts = out_q.get(timeout=max(30.0, window_secs * windows * 2.0))
            for idx, val in enumerate(worker_counts):
                per_window[idx] += val
        completed = True
        return per_window
    finally:
        _cleanup_procs(procs, start_ev, completed=completed)


def run_probe(duration_secs: float = 3.0, sustained_windows: int = 0) -> dict[str, Any]:
    if not math.isfinite(duration_secs) or duration_secs <= 0:
        raise ValueError(f"duration_secs must be a positive finite number, got {duration_secs!r}")
    if sustained_windows < 0:
        raise ValueError(f"sustained_windows must be >= 0, got {sustained_windows!r}")

    nproc = os.cpu_count() or 1
    one_worker = run_synchronized_workers(1, duration_secs)
    if sustained_windows > 0:
        raw_windows = run_sustained_4w(duration_secs, sustained_windows)
        four_workers = raw_windows[0]
    else:
        raw_windows = []
        four_workers = run_synchronized_workers(4, duration_secs)

    scale = round(four_workers / max(1, one_worker), 3)
    result: dict[str, Any] = {
        "nproc": nproc,
        "windowSecs": duration_secs,
        "workers1": one_worker,
        "workers4": four_workers,
        "scaleX": scale,
    }
    if sustained_windows > 0:
        windows_out = []
        for idx, total in enumerate(raw_windows):
            start_s = _fmt_s(idx * duration_secs)
            end_s = _fmt_s((idx + 1) * duration_secs)
            windows_out.append(
                {
                    "window": f"{start_s}-{end_s}s",
                    "workers4": total,
                    "scaleX": round(total / max(1, one_worker), 3),
                }
            )
        result["sustainedWindows"] = windows_out
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description="Pre-spawned 1W vs 4W CPU burst probe")
    parser.add_argument("--duration", type=float, default=3.0, help="Window length in seconds (default: 3.0)")
    parser.add_argument(
        "--sustained-windows",
        type=int,
        default=0,
        help="Optional number of consecutive 4-worker windows to observe burst-to-sustained clamp (e.g. 5 for 15s)",
    )
    parser.add_argument("--json", action="store_true", help="Emit JSON output")
    args = parser.parse_args()

    if not math.isfinite(args.duration) or args.duration <= 0:
        parser.error("--duration must be a positive finite number")
    if args.sustained_windows < 0:
        parser.error("--sustained-windows must be >= 0")

    payload = run_probe(duration_secs=args.duration, sustained_windows=args.sustained_windows)
    if args.json:
        print(json.dumps(payload, indent=2))
        return

    dur_label = _fmt_s(args.duration)
    print(f"NPROC={payload['nproc']}")
    print(f"1W_{dur_label}S={payload['workers1']}")
    print(f"4W_{dur_label}S={payload['workers4']}")
    print(f"SCALE={payload['scaleX']:.3f}")
    for entry in payload.get("sustainedWindows", []):
        print(f"WINDOW_{entry['window']}={entry['workers4']} SCALE={entry['scaleX']:.3f}")


if __name__ == "__main__":
    main()
