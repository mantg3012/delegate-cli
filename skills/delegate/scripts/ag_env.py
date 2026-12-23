#!/usr/bin/env python3
"""Kiểm môi trường Antigravity (worker qua `ag`) cho skill delegate. Không gọi model, không in secret.

Dùng: ag_env.py <repo> [--full] | --selftest
Phần động (app, quota, máy thật, git) luôn in. Phần tĩnh (rules, skills, MCP, quyền, hooks)
in đầy đủ lần đầu, sau đó chỉ in phần đổi so với snapshot trước.
Dòng cần xử lý trước khi giao bắt đầu bằng THIẾU / BẬN / THẤP / KHÔNG CÓ / LUẬT.
"""
import difflib
import hashlib
import json
import pathlib
import re
import subprocess
import sys

from ag_context import rule_warnings

HOME = pathlib.Path.home()
CFG = HOME / ".gemini" / "config"
MCP_CACHE = HOME / ".gemini" / "antigravity" / "mcp"
CACHE = HOME / ".cache" / "delegate-cli" / "ag-env"
UDID_RE = re.compile(r"\b0000[0-9A-F]{4}-[0-9A-F]{16}\b")


def run(cmd, cwd=None, timeout=30):
    try:
        r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True,
                           timeout=timeout, stdin=subprocess.DEVNULL)
        return r.returncode, (r.stdout + r.stderr).strip()
    except Exception as e:  # timeout, binary thiếu
        return -1, str(e)


def quota_flags(text, low=20):
    """'Gemini Models: Weekly limit 65% left ..., 5h limit 80% left' -> ['Gemini Models 65%']."""
    out = []
    for line in text.splitlines():
        fam, _, rest = line.partition(":")
        pcts = [int(p) for p in re.findall(r"(\d+)% left", rest)]
        if pcts and min(pcts) < low:
            out.append(f"{fam.strip()} {min(pcts)}%")
    return out


def load_json(p):
    try:
        return json.loads(p.read_text())
    except Exception:
        return {}


def device_text():
    # the test iPhone UDID lives in ~/.agents/local.md, which the global rules import
    paths = [CFG / "AGENTS.md", pathlib.Path.home() / ".agents" / "local.md"]
    return "\n".join(p.read_text() for p in paths if p.exists())


def static_lines():
    out = []
    rules = CFG / "AGENTS.md"
    text = rules.read_text() if rules.exists() else ""
    out.append(f"rules: {rules} " + ("có" if text else "THIẾU") + (", có UDID máy thật" if UDID_RE.search(device_text()) else ""))
    skills = CFG / "skills"
    names, broken = [], []
    for d in sorted(skills.iterdir()) if skills.exists() else []:
        (names if (d / "SKILL.md").exists() else broken).append(d.name)
    out.append(f"skills ({len(names)}): {', '.join(names)}")
    if broken:
        out.append(f"THIẾU SKILL.md (symlink hỏng?): {', '.join(broken)}")
    for name, s in sorted(load_json(CFG / "mcp_config.json").get("mcpServers", {}).items()):
        # chỉ tên, cờ disabled và số tool đã cache: args/env/headers có thể chứa secret
        n = len(list((MCP_CACHE / name).glob("*.json"))) if (MCP_CACHE / name).exists() else 0
        out.append(f"mcp: {name}{' (disabled)' if s.get('disabled') else ''}, {n} tool" + ("" if n else " - chưa kết nối lần nào"))
    u = load_json(CFG / "config.json").get("userSettings", {})
    grants = u.get("globalPermissionGrants", {})
    out.append(f"quyền: preset={u.get('permissionPreset', '?').split('_')[-1]}, sandbox={u.get('enableTerminalSandbox')}, "
               + ", ".join(f"{k} {len(v)}" for k, v in grants.items()))
    if u.get('permissionPreset') != 'AGENT_PERMISSION_PRESET_AUTO':
        out.append("PRESET quyền không phải AUTO → app thoát rồi `ag_preset.py auto` trước `ag start`")
    cmds = [g[8:-1] for g in grants.get("allow", []) if g.startswith("command(") and "\n" not in g]
    out.append(f"  lệnh allow: {'; '.join(cmds)}")
    hooks = load_json(CFG / "hooks.json")
    out.append("hooks: " + (", ".join(f"{k}[{','.join(e for e in v if e != 'enabled')}]" for k, v in hooks.items()) or "không có"))
    return out


def dynamic_lines(repo):
    out = []
    rc, st = run(["ag", "status"], cwd=repo, timeout=20)
    if rc != 0:
        out.append(f"THIẾU app/CDP: {st[:150]} → `ag quit && python3 $d/ag_preset.py auto && ag start`")
        return out
    s = json.loads(st)
    busy = s.get("state") != "idle"
    out.append(f"{'BẬN' if busy else 'app'}: state={s.get('state')}, chat={s.get('conversation')!r}, model={s.get('model')}")
    rc, q = run(["ag", "quota"], cwd=repo, timeout=30)
    out.append("quota: " + (q.replace("\n", " | ") if rc == 0 else f"không đọc được ({q[:80]})"))
    low = quota_flags(q if rc == 0 else "")
    for f in low:
        out.append(f"THẤP: {f} còn lại")
    if any(f.startswith("Gemini") for f in low):  # số để người dùng chọn chờ hay chuyển Codex
        rc, cq = run(["cdx", "quota"], cwd=repo, timeout=30)
        out.append("quota " + cq if rc == 0 else f"quota Codex: không đọc được ({cq[:80]})")
    rc, w = run(["ag", "windows"], cwd=repo, timeout=20)
    if rc == 0:
        out.append(f"cửa sổ: {len(w.splitlines())}")
    rc, p = run(["ag", "panes"], cwd=repo, timeout=20)
    if rc == 0:
        out.append("pane (cửa sổ đầu, tối đa 4): " + ", ".join(" ".join(l.split("\t")[:2]) for l in p.splitlines()))
    udid = UDID_RE.search(device_text())
    ios = any(repo.glob("*.xcodeproj")) or any(repo.glob("*/*.xcodeproj")) or any(repo.glob("*.xcworkspace"))
    if ios and udid:
        rc, dev = run(["xcrun", "devicectl", "list", "devices"], timeout=25)
        line = next((l for l in dev.splitlines() if udid.group(0) in l), "")
        state = "available" if ("available (paired)" in line or " connected " in line) else (re.sub(r"\s+", " ", line)[:90] or "không thấy")
        out.append(f"{'máy thật' if state == 'available' else 'KHÔNG CÓ máy thật'}: {udid.group(0)} {state}")
    rc, wts = run(["git", "worktree", "list", "--porcelain"], cwd=repo)
    trees = [l[9:] for l in wts.splitlines() if l.startswith("worktree ")] if rc == 0 else [str(repo)]
    out += [f"LUẬT: {w}" for t in trees for w in rule_warnings(t)]
    rc, g = run(["git", "status", "--short"], cwd=repo)
    out.append(f"git: {len(g.splitlines()) if rc == 0 and g else 0} file đang đổi" if rc == 0 else "git: không phải repo")
    return out


def selftest():
    q = ("Gemini Models: Weekly limit 65% left Resets in 3d 2h, 5h limit 15% left Resets in 3h\n"
         "Claude and GPT models: Weekly limit 100% left, 5h limit 100% left")
    assert quota_flags(q) == ["Gemini Models 15%"], quota_flags(q)
    assert quota_flags("Gemini Models: Weekly limit 50% left, 5h limit 90% left") == []
    assert quota_flags("") == []
    assert UDID_RE.search("UDID `00008110-001154440EC3401E`")
    print("selftest OK")


def main():
    if sys.argv[1:] == ["--selftest"]:
        return selftest()
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    repo = pathlib.Path(sys.argv[1]).resolve()
    print("\n".join(dynamic_lines(repo)))
    now = "\n".join(static_lines()) + "\n"
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / (hashlib.sha1(str(repo).encode()).hexdigest()[:12] + ".txt")
    old = path.read_text() if path.exists() else None
    path.write_text(now)
    if old is None or "--full" in sys.argv:
        print(now, end="")
    elif old == now:
        print(f"cấu hình tĩnh KHÔNG ĐỔI so với snapshot trước ({path}). Thêm --full để xem.")
    else:
        print("cấu hình tĩnh ĐÃ ĐỔI:")
        print("".join(difflib.unified_diff(old.splitlines(True), now.splitlines(True), "trước", "nay", n=0)), end="")


if __name__ == "__main__":
    main()
