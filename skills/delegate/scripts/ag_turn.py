#!/usr/bin/env python3
"""One Antigravity worker round in one command: send, wait, review, return findings, print the reports.

Run it with Bash run_in_background, cwd = the checkout the worker edits, AG_PANE = the worker's pane.

  ag_turn.py new "<model>" <spec.md> [--after-fail <chat>] [--review <review-spec.md>]
  ag_turn.py next <spec.md> [--compact] [--review <review-spec.md>]   next task in the same chat; --compact: shorten a long history first
  ag_turn.py reply <answer.txt> [--review <review-spec.md>]     continue the pane's chat
  ag_turn.py wait [--review <review-spec.md>]                   after an approval or a timeout

--review: when the author reports done, a second chat reviews; P0/P1 go back to the author word for
word and the reviewer checks the fix, at most MAX_ROUNDS times. Anything that needs a decision
(question, blocked, approval, timeout, no JSON) stops the loop and is printed for the coordinator.
Exit 0: finished, nothing open. Exit 2: the coordinator has to act.
"""
import argparse
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
APPROVE = HERE.parent / "references" / "approve-ios.txt"
REVIEW_MODEL = "helium high"
MAX_ROUNDS = 2
WAIT_S = 3000
PANE_WAIT_S = 1800
FOOTER = ("\n\nWork only inside this project folder, plus the rule, skill and main-checkout doc files your rules name. "
          "Do not explore the machine, other folders or tools the spec does not name. "
          "Your final message is ONLY a JSON object matching this schema, no prose:\n")


class Stop(Exception):
    """The coordinator has to act."""


def ag(pane, *args):
    env = dict(os.environ, **({"AG_PANE": pane} if pane else {}))
    r = subprocess.run(["ag", *args], env=env, capture_output=True, text=True)
    if r.returncode:
        raise Stop(f"ag {args[0]} failed: {(r.stderr or r.stdout).strip()[:500]}")
    return r.stdout.strip()


def brief(rules, spec):
    return (f"{(HERE / rules).read_text()}\nSpec file: {spec}\n{Path(spec).read_text()}"
            f"{FOOTER}{(HERE / 'handoff.schema.json').read_text()}")


def next_brief(spec, compact):
    """The chat already has the rules and the schema; a compacted one may have lost them. /compact must come first."""
    task = f"Spec file: {spec}\n{Path(spec).read_text()}"
    if not compact:
        return f"Next task, same rules and same JSON report format as before. {task}"
    return (f"/compact Keep the worker rules, all decisions and open findings. Next task, same rules. {task}"
            f"{FOOTER}{(HERE / 'handoff.schema.json').read_text()}")


def parse_report(text):
    """Last JSON report in a rendered chat turn: prose around it, line breaks inside strings."""
    decoder, report, at = json.JSONDecoder(strict=False), None, text.find("{")
    while at >= 0:
        try:
            value, end = decoder.raw_decode(text, at)
        except ValueError:
            end = at + 1
        else:
            if isinstance(value, dict) and "status" in value:
                report = value
        at = text.find("{", end)
    return report


def blockers(report):
    return [f for f in report.get("findings") or [] if re.match(r"\s*P[01]\b", str(f))]


def chat_id(pane):
    for _ in range(20):
        chat = json.loads(ag(pane, "status")).get("chat")
        if chat:
            return chat
        time.sleep(1)
    raise Stop(f"{pane} shows no chat")


def wait(pane, who, chat):
    approve = ["--approve", str(APPROVE)] if who == "author" else []
    out = ag(pane, "wait", "--timeout", str(WAIT_S), *approve)
    if chat_id(pane) != chat:
        raise Stop(f"{pane} no longer shows the {who}'s chat {chat}; reopen it (ag panes --open {chat}) and run `wait`")
    state = next((l for l in reversed(out.splitlines()) if re.match(r"(idle|running|waiting-input)", l)), "")
    if not re.match(r"idle(?!-bg)", state) or "(timed out)" in state:
        raise Stop(f"{who} {pane}: {out[-1500:] or 'no state from ag wait'}")
    text = ag(pane, "last", "-n", "1", "--max-chars", "20000")
    report = parse_report(text)
    if report is None:
        raise Stop(f"{who} {pane}: idle without a JSON report. Last message:\n{text[-1500:]}")
    return report


def reviewer_pane(author):
    """A window holds 4 panes; lanes share the free ones, so wait for another reviewer to give its pane back."""
    end = time.time() + PANE_WAIT_S
    while True:
        try:
            match = re.search(r"\w+/pane-\d+", ag(author, "panes", "--new"))
        except Stop as e:
            if "already has" not in str(e):
                raise
            if time.time() > end:
                raise Stop("review not started: the window has no free pane. Close a finished pane of yours, "
                           "then run `wait` with the same --review")
            time.sleep(30)
            continue
        if not match:
            raise Stop("ag panes --new printed no pane id")
        return match.group()


def show(who, pane, report):
    print(f"## {who} {pane}")
    print(json.dumps({k: v for k, v in report.items() if v not in (None, [], "")}, ensure_ascii=False, indent=1))


def review(author, chat, report, spec):
    """review_loop in a pane that is always given back; a stopped review starts again with `wait --review`."""
    reviewer = reviewer_pane(author)
    try:
        return review_loop(author, chat, reviewer, report, spec)
    finally:
        print(ag(reviewer, "panes", "--close"))


def review_loop(author, chat, reviewer, report, spec):
    review_chat = None
    for round_no in range(1, MAX_ROUNDS + 1):
        if review_chat is None:
            ag(reviewer, "ask", "--new", "--no-wait", "--model", REVIEW_MODEL, brief("review-rules.md", spec))
            review_chat = chat_id(reviewer)
        else:
            ag(reviewer, "ask", "--no-wait", "The author changed the code after your findings. Check each P0/P1 "
               "again and the new changes, then send the same JSON report.\nAuthor report:\n" + json.dumps(report, ensure_ascii=False))
        verdict = wait(reviewer, "reviewer", review_chat)
        found = blockers(verdict)
        print(f"review round {round_no}: {verdict['status']}, {len(found)} P0/P1")
        if verdict["status"] != "done" or not found or round_no == MAX_ROUNDS:
            show("reviewer", reviewer, verdict)
            return report, verdict["status"] == "done" and not found
        for f in verdict["findings"]:
            print(f"  {f}")
        if chat_id(author) != chat:
            raise Stop(f"{author} no longer shows the author's chat {chat}; findings above were not sent")
        ag(author, "ask", "--no-wait", "Reviewer findings. Fix each one, or say with evidence why it is wrong, "
           "rerun the checks and report again in the same JSON format:\n" + "\n".join(map(str, found)))
        report = wait(author, "author", chat)
        if report["status"] != "done":
            return report, False


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    new, nxt, reply, again = (sub.add_parser(c) for c in ("new", "next", "reply", "wait"))
    new.add_argument("model")
    new.add_argument("file")
    new.add_argument("--after-fail")
    nxt.add_argument("file")
    nxt.add_argument("--compact", action="store_true")
    reply.add_argument("file")
    for s in (new, nxt, reply, again):
        s.add_argument("--review")
    a = p.parse_args()
    pane = os.environ.get("AG_PANE") or p.error("set AG_PANE to the worker's pane (ag panes --new)")
    for f in filter(None, (getattr(a, "file", None), a.review)):
        Path(f).is_file() or p.error(f"no such file: {f}")
    report, clean = None, False
    try:
        if a.cmd == "new":
            extra = ["--after-fail", a.after_fail] if a.after_fail else []
            ag(pane, "ask", "--new", "--no-wait", "--model", a.model, *extra, brief("worker-rules.md", a.file))
        elif a.cmd == "next":
            ag(pane, "ask", "--no-wait", next_brief(a.file, a.compact))
        elif a.cmd == "reply":
            ag(pane, "ask", "--no-wait", Path(a.file).read_text())
        chat = chat_id(pane)
        report = wait(pane, "author", chat)
        clean = report["status"] == "done"
        if clean and a.review:
            report, clean = review(pane, chat, report, a.review)
        elif clean:
            print("review: not run")
    except Stop as e:
        print(f"STOPPED: {e}")
        clean = False
    if report:
        show("author", pane, report)
    print("RESULT:", "finished" if clean else "coordinator must act")
    sys.exit(0 if clean else 2)


def selftest():
    """Fake `ag`: one scripted reply list per pane; checks the review loop, the stops and the parser."""
    global ag
    done = {"status": "done", "summary": "ok", "findings": []}
    bad = dict(done, findings=["P1|bug|a.swift:3|wrong", "P3|x|b:1|minor"])
    rendered = 'Waiting for job {1}.\n\nWorked for 2m\n\njson\n{ "status": "done", "artifacts": ["a/artif\nacts"] }\n\n[1 file changed +3 -0]'
    assert parse_report(rendered)["artifacts"] == ["a/artif\nacts"] and parse_report("plain {text}") is None
    assert blockers(bad) == bad["findings"][:1]
    plain, short = next_brief(__file__, False), next_brief(__file__, True)
    assert not plain.startswith("/") and FOOTER not in plain and short.startswith("/compact ") and FOOTER in short
    sent, closed, last, state, shown = [], [], {}, {"now": "idle"}, {}

    def ag(pane, cmd, *args):
        if cmd == "ask":
            sent.append((pane, args[-1]))
        if cmd == "panes" and "--close" in args:
            closed.append(pane)
        if cmd == "last":
            return "## agent\n" + json.dumps(last[pane].pop(0))
        return {"panes": "W/pane-2", "wait": f"approved once: devlock build\n{state['now']}",
                "status": json.dumps({"chat": shown.get(pane, pane)})}.get(cmd, "")

    last.update({"W/pane-1": [done], "W/pane-2": [bad, done]})
    assert review("W/pane-1", "W/pane-1", done, __file__) == (done, True)
    assert [s[0] for s in sent] == ["W/pane-2", "W/pane-1", "W/pane-2"] and "P1|bug" in sent[1][1] and "P3" not in sent[1][1]
    last.update({"W/pane-1": [done], "W/pane-2": [bad, bad]})
    assert review("W/pane-1", "W/pane-1", done, __file__) == (done, False) and len(closed) == 2

    def stops(call):
        try:
            call()
        except Stop:
            return True
        return False
    sent.clear()
    shown["W/pane-1"], last["W/pane-2"] = "other", [bad]
    assert stops(lambda: review("W/pane-1", "W/pane-1", done, __file__)) and len(sent) == 1 and len(closed) == 3
    shown.clear()
    for state["now"] in ("idle-bg", "waiting-input ?", "running (timed out)", "idle (timed out)", ""):
        assert stops(lambda: wait("W/pane-1", "author", "W/pane-1")), state
    print("selftest ok")


if __name__ == "__main__":
    selftest() if sys.argv[1:] == ["--selftest"] else main()
