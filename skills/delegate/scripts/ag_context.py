#!/usr/bin/env python3
"""Antigravity SessionStart hook: give every new chat the context its rules only link to.

Antigravity does not inline `@path` imports, so ~/.agents/local.md and the memory indexes never reach it.
Reads the hook's JSON on stdin and prints injectSteps; `--selftest` checks itself; `--check <repo>` prints the warnings only.
<project> is the main checkout's folder name, so git worktrees share one memory (same rule as agent-memory-link).
"""
import json
import pathlib
import subprocess
import sys
import tempfile

AGENTS_HOME = pathlib.Path.home() / ".agents"
RULE_FILE_LIMIT = 24000  # bytes; Antigravity cuts a longer rule file (docs/rules, "Size limits")
NEAR_LIMIT = 22000


def main_checkout(cwd):
    try:
        r = subprocess.run(["git", "-C", str(cwd), "rev-parse", "--path-format=absolute", "--git-common-dir", "--show-toplevel"],
                           capture_output=True, text=True, timeout=5)
    except (OSError, subprocess.TimeoutExpired):
        return pathlib.Path(cwd), pathlib.Path(cwd)
    if r.returncode != 0:
        return pathlib.Path(cwd), pathlib.Path(cwd)
    common, top = r.stdout.splitlines()[:2]
    return pathlib.Path(common).parent, pathlib.Path(top)


def read(path):
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def rule_warnings(cwd):
    main, top = main_checkout(cwd)
    mine, source = top / "AGENTS.md", main / "AGENTS.md"
    if not source.exists() and not mine.exists():
        return [f"{main.name} has no AGENTS.md: project rules are missing"]
    out = []
    stale = source.exists() and (not mine.exists() or mine.read_bytes() != source.read_bytes())
    size = mine.stat().st_size if mine.exists() else 0
    if stale:
        out.append(f"{mine} is missing or differs from the main checkout's: read {source} in full and follow it instead")
    elif size > RULE_FILE_LIMIT:
        out.append(f"{mine} is {size} bytes, the app cuts rule files at {RULE_FILE_LIMIT}: read it in full")
    elif size > NEAR_LIMIT:
        out.append(f"{mine} is {size} bytes, close to the {RULE_FILE_LIMIT}-byte cut: shorten it")
    if main.joinpath("AGENTS.md").exists() and not (main / "CLAUDE.md").exists():
        out.append(f"{main} has AGENTS.md but no CLAUDE.md: Claude Code does not load the rules")
    return out


def context(cwd, home=AGENTS_HOME):
    main, _ = main_checkout(cwd)
    parts = []
    for title, path in (("Machine values", home / "local.md"),
                        ("Global memory index", home / "memory" / "global" / "MEMORY.md"),
                        (f"Memory index of project {main.name}", home / "memory" / main.name / "MEMORY.md")):
        text = read(path)
        if text:
            parts.append(f"## {title} (from {path}; links are relative to {path.parent}, open one only when its line is relevant)\n{text}")
    warnings = rule_warnings(cwd)
    if warnings:
        parts.append("## Rule file warnings\n" + "\n".join(f"- {w}" for w in warnings))
    return "\n\n".join(parts)


def selftest():
    with tempfile.TemporaryDirectory() as tmp:
        tmp = pathlib.Path(tmp).resolve()
        repo, lane, home = tmp / "app", tmp / "app-lane", tmp / "home"
        git = lambda *a: subprocess.run(["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", *a],
                                        check=True, capture_output=True)
        repo.mkdir()
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        (repo / "AGENTS.md").write_text("old")
        (repo / "CLAUDE.md").write_text("@AGENTS.md")
        git("add", ".")
        git("commit", "-qm", "x")
        git("worktree", "add", "-q", "--detach", str(lane))
        (home / "memory" / "app").mkdir(parents=True)
        (home / "memory" / "app" / "MEMORY.md").write_text("- project fact")
        assert "- project fact" in context(lane, home), "a worktree gets the main checkout's memory"
        assert rule_warnings(lane) == [] and rule_warnings(repo) == []
        (repo / "AGENTS.md").write_text("new")
        assert "differs" in rule_warnings(lane)[0]
        (repo / "AGENTS.md").write_text("x" * (RULE_FILE_LIMIT + 1))
        assert "cuts" in rule_warnings(repo)[0]
        (repo / "AGENTS.md").unlink()
        (lane / "AGENTS.md").unlink()
        assert "no AGENTS.md" in rule_warnings(repo)[0]
    print("selftest OK")


def main():
    if sys.argv[1:] == ["--selftest"]:
        return selftest()
    if sys.argv[1:2] == ["--check"]:
        return print("\n".join(rule_warnings(sys.argv[2])))
    event = json.load(sys.stdin)
    cwd = (event.get("workspacePaths") or [event.get("cwd")])[0]
    text = context(cwd) if cwd else ""
    print(json.dumps({"injectSteps": [{"systemMessage": {"systemMessage": text}}]} if text else {}))


if __name__ == "__main__":
    main()
