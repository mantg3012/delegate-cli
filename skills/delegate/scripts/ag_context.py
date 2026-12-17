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
SKILL_LINKS = pathlib.Path.home() / ".gemini" / "config" / "skills"
DEVLOCK_RULE = ("`devlock` needs files outside the workspace, so run every `devlock` command with sandbox bypass from the "
                "first attempt; inside the sandbox it fails with \"operation not permitted\".")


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
    claude = read(main / "CLAUDE.md")
    if source.exists() and claude != read(source) and not any(l.startswith("@") and l.endswith("AGENTS.md") for l in claude.splitlines()):
        out.append(f"{main}/CLAUDE.md is missing or does not import AGENTS.md: Claude Code does not load the rules")
    return out


def skill_folders(links=SKILL_LINKS):
    """Skills are links in the app's config folder, which the app does not let an agent read: name their real folders."""
    folders = {}
    for link in sorted(links.iterdir()) if links.is_dir() else []:
        if link.is_symlink() and link.exists():
            folders.setdefault(link.resolve().parent, []).append(link.name)
    return [f"- {folder}/<skill>/SKILL.md: {', '.join(names)}" for folder, names in folders.items()]


def context(cwd, home=AGENTS_HOME, links=SKILL_LINKS):
    main, _ = main_checkout(cwd)
    parts = []
    for title, path in (("Machine values", home / "local.md"),
                        ("Global memory index", home / "memory" / "global" / "MEMORY.md"),
                        (f"Memory index of project {main.name}", home / "memory" / main.name / "MEMORY.md")):
        text = read(path)
        if text:
            parts.append(f"## {title} (from {path}; links are relative to {path.parent}, open one only when its line is relevant)\n{text}")
    folders = skill_folders(links)
    if folders:
        parts.append("## Where skill files are (read them here, not under ~/.gemini/config/skills)\n" + "\n".join(folders))
    if (home / "devlock.json").exists():
        parts.append("## Builds and tests\n" + DEVLOCK_RULE)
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
        (tmp / "real" / "demo").mkdir(parents=True)
        (tmp / "links").mkdir()
        (tmp / "links" / "demo").symlink_to(tmp / "real" / "demo")
        text = context(lane, home, tmp / "links")
        assert "- project fact" in text, "a worktree gets the main checkout's memory"
        assert f"{tmp}/real/<skill>/SKILL.md: demo" in text and "sandbox bypass" not in text
        (home / "devlock.json").write_text("{}")
        assert "sandbox bypass" in context(lane, home, tmp / "links")
        assert rule_warnings(lane) == [] and rule_warnings(repo) == []
        (repo / "AGENTS.md").write_text("new")
        assert "differs" in rule_warnings(lane)[0]
        (repo / "CLAUDE.md").write_text("other")
        assert "does not import" in rule_warnings(repo)[0]
        (repo / "CLAUDE.md").write_text("@AGENTS.md")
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
