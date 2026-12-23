#!/usr/bin/env python3
"""Số liệu để quyết định chia hay không chia task trước khi giao Codex. Không gọi model.

Dùng: plan.py <repo> | --selftest
In: quota Codex còn lại (`cdx quota`) và thời gian các run trước trong repo này (kể cả worktree <repo>-*).
"""
import datetime
import json
import os
import pathlib
import statistics
import subprocess
import sys

GAP_MIN = 10  # khoảng lặng dài hơn mức này (chờ trả lời, resume muộn) không tính vào thời gian chạy


def sessions_root():
    return pathlib.Path(os.environ.get("CODEX_HOME", pathlib.Path.home() / ".codex")) / "sessions"


def ts(s):
    return datetime.datetime.fromisoformat(s.replace("Z", "+00:00"))


def scan(path):
    """cwd, source, phút chạy thật, số turn của một rollout."""
    cwd = src = None
    stamps, turns = [], 0
    for line in path.read_text(errors="replace").splitlines():
        try:
            o = json.loads(line)
        except ValueError:
            continue
        p = o.get("payload") or {}
        if o.get("type") == "session_meta":
            cwd, src = p.get("cwd"), p.get("source")
        if o.get("type") == "event_msg" and p.get("type") == "token_count":
            if (p.get("info") or {}).get("last_token_usage"):
                turns += 1
                stamps.append(ts(o["timestamp"]))
    gaps = [(b - a).total_seconds() / 60 for a, b in zip(stamps, stamps[1:])]
    return {"cwd": cwd, "src": src, "min": sum(g for g in gaps if g <= GAP_MIN), "turns": turns,
            "start": stamps[0] if stamps else None}


def quota_line():
    # đọc trực tiếp từ tài khoản: rate_limits trong rollout cũ đi ngay khi giới hạn reset
    try:
        r = subprocess.run(["cdx", "quota"], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.TimeoutExpired) as e:
        return f"codex quota: không đọc được ({e})"
    return "quota " + r.stdout.strip() if r.returncode == 0 else f"codex quota: không đọc được ({r.stderr.strip()[:120]})"


def history_lines(runs):
    if not runs:
        return ["run trước trong repo: chưa có (ước lượng theo cảm quan)"]
    mins = sorted(r["min"] for r in runs)
    per_turn = statistics.median(r["min"] / r["turns"] for r in runs if r["turns"])
    p90 = mins[min(len(mins) - 1, int(len(mins) * 0.9))]
    # Nhiều run bắt đầu cách nhau < 1 phút = một đợt song song
    starts = sorted(r["start"] for r in runs if r["start"])
    waves = sum(1 for a, b in zip(starts, starts[1:]) if (b - a).total_seconds() < 60)
    return [f"run trước trong repo (n={len(runs)}): trung vị {statistics.median(mins):.0f} phút, p90 {p90:.0f} phút, "
            f"trung vị {statistics.median(r['turns'] for r in runs):.0f} turn, ~{per_turn:.2f} phút/turn",
            f"song song đã chạy: {waves} lần khởi động cùng lúc; mỗi worker thêm ~30k token turn đầu (không cache)"]


def report(repo):
    files = sorted(sessions_root().rglob("rollout-*.jsonl"), key=lambda p: p.stat().st_mtime)
    data = [scan(f) for f in files[-200:]]
    runs = [d for d in data if d["src"] == "exec" and d["turns"] and (d["cwd"] or "").startswith(str(repo))]
    return "\n".join(history_lines(runs))


def selftest():
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        os.environ["CODEX_HOME"] = d
        day = pathlib.Path(d, "sessions/2026/11/26")
        day.mkdir(parents=True)
        def roll(name, cwd, minutes, start="2026-11-26T10:00:00"):
            t0 = ts(start + "Z")
            lines = [json.dumps({"type": "session_meta", "payload": {"cwd": cwd, "source": "exec"}})]
            for m in minutes:
                lines.append(json.dumps({"timestamp": (t0 + datetime.timedelta(minutes=m)).isoformat(), "type": "event_msg",
                                         "payload": {"type": "token_count", "info": {"last_token_usage": {"input_tokens": 1}}}}))
            (day / f"rollout-{name}.jsonl").write_text("\n".join(lines))
        roll("a", "/r/app", [0, 2, 4, 6])               # 6 phút, 4 turn
        roll("b", "/r/app-w1", [0, 1, 2, 40, 41])        # gap 38 phút bị bỏ: 3 phút
        roll("c", "/other", [0, 30])
        text = report(pathlib.Path("/r/app"))
        assert "n=2" in text and "trung vị 4 phút" in text, text
        assert "1 lần khởi động cùng lúc" in text, text
        assert history_lines([])
    print("selftest OK")


if __name__ == "__main__":
    if sys.argv[1:] == ["--selftest"]:
        selftest()
    elif len(sys.argv) == 2:
        print(quota_line())
        print(report(pathlib.Path(sys.argv[1]).resolve()))
    else:
        sys.exit(__doc__)
