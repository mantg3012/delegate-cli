#!/usr/bin/env python3
"""Số liệu để quyết định chia hay không chia task trước khi giao Codex. Không gọi model.

Dùng: plan.py <repo> | --selftest
In: quota Codex (từ rollout mới nhất) và thời gian các run trước trong repo này (kể cả worktree <repo>-*).
"""
import datetime
import json
import os
import pathlib
import statistics
import sys

GAP_MIN = 10  # khoảng lặng dài hơn mức này (chờ trả lời, resume muộn) không tính vào thời gian chạy


def sessions_root():
    return pathlib.Path(os.environ.get("CODEX_HOME", pathlib.Path.home() / ".codex")) / "sessions"


def ts(s):
    return datetime.datetime.fromisoformat(s.replace("Z", "+00:00"))


def scan(path):
    """cwd, source, phút chạy thật, số turn, rate_limits cuối cùng của một rollout."""
    cwd = src = limits = None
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
            limits = p.get("rate_limits") or limits
    gaps = [(b - a).total_seconds() / 60 for a, b in zip(stamps, stamps[1:])]
    return {"cwd": cwd, "src": src, "min": sum(g for g in gaps if g <= GAP_MIN), "turns": turns,
            "limits": limits, "start": stamps[0] if stamps else None}


def quota_lines(limits, now):
    if not limits:
        return ["codex quota: không đọc được (chưa có rollout có rate_limits)"]
    out = []
    for key in ("primary", "secondary"):
        q = limits.get(key)
        if not q:
            continue
        w = q.get("window_minutes") or 0
        label = {300: "5 giờ", 10080: "tuần"}.get(w, f"{w} phút")
        left = ""
        if q.get("resets_at"):
            h = (datetime.datetime.fromtimestamp(q["resets_at"], datetime.timezone.utc) - now).total_seconds() / 3600
            left = f", reset sau {h / 24:.0f} ngày" if h >= 48 else f", reset sau {h:.0f} giờ"
        out.append(f"codex quota {label}: đã dùng {q.get('used_percent', '?')}%{left}")
    return out or ["codex quota: không có giới hạn trong rollout"]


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


def report(repo, now=None):
    now = now or datetime.datetime.now(datetime.timezone.utc)
    files = sorted(sessions_root().rglob("rollout-*.jsonl"), key=lambda p: p.stat().st_mtime)
    data = [scan(f) for f in files[-200:]]
    limits = next((d["limits"] for d in reversed(data) if d["limits"]), None)
    runs = [d for d in data if d["src"] == "exec" and d["turns"] and (d["cwd"] or "").startswith(str(repo))]
    return "\n".join(quota_lines(limits, now) + history_lines(runs))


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
                                         "payload": {"type": "token_count", "info": {"last_token_usage": {"input_tokens": 1}},
                                                     "rate_limits": {"primary": {"used_percent": 18.0, "window_minutes": 10080,
                                                                                 "resets_at": 1796181401}, "secondary": None}}}))
            (day / f"rollout-{name}.jsonl").write_text("\n".join(lines))
        roll("a", "/r/app", [0, 2, 4, 6])               # 6 phút, 4 turn
        roll("b", "/r/app-w1", [0, 1, 2, 40, 41])        # gap 38 phút bị bỏ: 3 phút
        roll("c", "/other", [0, 30])
        text = report(pathlib.Path("/r/app"), datetime.datetime(2026, 11, 26, tzinfo=datetime.timezone.utc))
        assert "tuần: đã dùng 18.0%" in text and "reset sau" in text, text
        assert "n=2" in text and "trung vị 4 phút" in text, text
        assert "1 lần khởi động cùng lúc" in text, text
        assert history_lines([]) and quota_lines(None, None)
    print("selftest OK")


if __name__ == "__main__":
    if sys.argv[1:] == ["--selftest"]:
        selftest()
    elif len(sys.argv) == 2:
        print(report(pathlib.Path(sys.argv[1]).resolve()))
    else:
        sys.exit(__doc__)
