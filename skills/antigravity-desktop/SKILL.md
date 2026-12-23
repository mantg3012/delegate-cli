---
name: antigravity-desktop
description: Drive the Antigravity desktop app's agent from the shell with the `ag` CLI - send a prompt and read the reply, check whether it is running or waiting for approval, approve or reject its commands, switch conversations. Use when the user asks to send something to Antigravity, ask/hand a task to the Antigravity agent, check on or approve what Antigravity is doing ("gửi cho antigravity", "hỏi antigravity", "duyệt lệnh antigravity"). Not for the headless `agy` CLI.
---

# Antigravity desktop via `ag`

`ag` drives the running Antigravity app over CDP and prints short plain text. Never use screenshots to read the app.
A window can be split into panes, one chat each; with `AG_PANE=<id>` every command below acts on that pane only (see Parallel tasks).

## First call
`ag status` → JSON: `state` (`idle` | `idle-bg` | `running` | `waiting-input`; `idle-bg` = turn ended while this chat's background command (e.g. xcodebuild) or subagent still runs, shown in `bg`; `tasks` = the whole app's commands), open `conversation` (title ends with ` - <project>`), `model`, and an `ask` block when waiting.
- `no CDP on 127.0.0.1:9222` or app not open → run `ag quit` then `ag start` yourself. `ag quit` refuses while any window runs or waits or an agent command runs; then tell the user instead of forcing it. Never quit the app another way (Cmd+Q, kill).
- Breaks after an Antigravity update → `ag doctor`; a `FAIL` line names the broken selector in `SEL` in `ag.mjs`.

## Commands
| Command | Does | Prints |
| --- | --- | --- |
| `ag ask "<prompt>" [--new]` | send to the OPEN conversation (`--new`: fresh one in cwd's project), wait, print the reply | `## agent` + reply |
| `ag ask ... --no-wait` | send and return | `sent` |
| `ag lanes` | every open pane of every window: state, folder, model, files changed, unread prompts, devlock job, last test |
| `ag steer --all "<prompt>"` | one message to every working lane (linked worktree) of the repo in the current folder; idle lanes are skipped and listed. Only for the coordinator that owns every working lane of that repo; otherwise steer each of your own lanes |
| `ag steer ["<prompt>"]` | correct or inform an agent that is `running` or `idle-bg`: it reads the prompt now and its background commands keep running. Without a prompt: pushes everything queued (`queued` in `ag status`). `ag ask --queue` leaves the prompt waiting until the turn and its commands end | `sent now` |
| `ag wait [--timeout s] [--max-turns n] [--no-bg]` | block until not running, through `idle-bg` and up to 90 s after it ends (the agent usually wakes); `--max-turns` also returns, agent still working, after n model turns in this wait | `idle` + `[turns= ctx=]` + last reply / `waiting-input` + question |
| `ag answer <n> ["text"]` / `ag answer skip` | answer the pending card (`1` allow once, last option = No + text) / dismiss it (= denied) | `ok` |
| `ag last [-n 2]` | last n turns of the open conversation | turns |
| `ag list [-n 10]` / `ag open <id>` / `ag new` | newest chats (short id, age like `6m` or `open`, title) / open one / new-chat page in cwd's project. In a split window both need `AG_PANE` and replace that pane's chat, layout kept | |
| `ag panes [--new\|--open <chat id>\|--close]` | the window's panes / split off a new-chat pane (biggest pane, along its longer side, max 4) / same, loading an existing chat / close your pane (agent keeps working) | `6439F9C3/pane-2 idle <chat - project>` / `6439F9C3/pane-5` |
| `ag project [<name\|path>]` | list projects (`[cwd]`, `[selected]`) / select one on the new-chat page | |
| `ag model ["<name>" effort]` | list models / pick one, e.g. `ag model helium high` | |
| `ag quota` | account limits left (weekly, 5h) for Gemini and for Claude/GPT models, from the model menu's View Usage | `Gemini Models: Weekly limit 100% left, 5h limit 100% left` |
| `ag usage [<id>]` | tokens of a chat from the app's local DB, no CDP (default: most recently active) | `turns= cached=% ctx=/limit age=m` |
| `ag archive <id> [<id> …]` | archive old sidebar chats (restorable in the app); refuses one that is open in any window/pane or still working. Only chats you made or the user named | `archived <id> <title>` |
| `ag stop` | stop the running agent | `stopped` / `not running` |
| `ag quit` / `ag start` | quit the app when safe / open it with CDP | `quit` / `ok` |
| `ag swarm` | Swarm board overview of the open swarm (tasks, blocked workers) | text |
| `ag click "<text>"` | click any button in the conversation (fallback) | `clicked: …` |

Errors print `ag: <reason>` on stderr and exit 1. `ask` refuses while the agent is `running` or `waiting-input`.

## Project = the repo you work in
Run `ag` with cwd inside the repo you work on (`cd <repo> && ag …`). Projects map to folders (`~/.gemini/config/projects/*.json`).
- `ag new` / `ag ask --new` select the project containing cwd (deepest match); none → `ag` creates one for cwd's git root. `--project <name|path>` overrides.
- `ag ask` without `--new` refuses if the open chat belongs to another project. Do not use `--project keep` to push one repo's work into another's chat.

## Parallel tasks: one pane each, in one window
A window splits into panes, each with its own agent, so the user can watch every task side by side.
- `ag panes --new` splits off a new-chat pane and prints its id (`6439F9C3/pane-5` = window/pane); it splits the biggest pane along its longer side (2 panes side by side, 4 = a 2x2 grid) and refuses past 4 panes: then `ag windows --new` and split that window.
- Closing a pane or window never stops its agent: the chat keeps working and stays in the sidebar. `AG_PANE=<id> ag panes --close` closes your pane, `AG_WINDOW=<id> ag windows --close` a window (never the last); both print the chat ids.
- `ag panes --open <chat id>` splits a pane the same way and loads that existing chat (even a running one) into it, printing the pane id; a chat already shown in a pane returns that pane. `AG_PANE=<id> ag open <chat id>` swaps the chat of a pane in place. So a task running in its own window moves over with: note its chat id (`ag list`), close the window, `AG_WINDOW=<shared> ag panes --open <chat id>`.
- Done with a task (report read, no follow-up): close your pane to free the slot. Never close another session's pane or window.
- A shared window still on the new-chat page has no panes: the first `ag panes --new` there hands out `<window>/pane-1` (send your first prompt soon: `ag ask --new`), later callers wait for that chat, then split.
- Prefix every command with `AG_PANE=<id>` exactly as printed (it names the window too, so no `AG_WINDOW`); `ag panes` lists `<id> <state> <chat - project>`. Pane ids stay fixed while other panes open or close.
- Each delegating Claude session keeps its own pane; never drive a pane another session uses. Several sessions may drive panes of one window at once: `ag` locks the window only while it types or opens a menu.
- `idle-bg` comes from the pane's own chat (status line `bg`, e.g. "1 task running", "Waiting for subagent"), so other panes' commands never hold up `ag wait` or `ag ask`; `tasks` lists the whole app's commands for information only.

## Approvals
`ask`/`wait` ending in `[state: waiting-input]` already show the question, command and numbered options; do not call `status` again.
- `ag answer 1` (once) only for what the user's request clearly covers. Destructive, outside the project, credentials, or network beyond the task → show the user the command and ask first.
- Never pick `2`/`3` (always allow) yourself; if a harmless tool keeps asking, tell the user they can choose it in the app.
- Then `ag wait`; it prints the reply when the agent is done.
- `ag wait --approve <file>` picks option 1 for commands that match a line (regex, whole command) of the file and stops at any other; shell operators never match. Put in it only commands the task assigned, never one that runs another command (`devlock run`, `zsh`).

## New chat or continue
Decide before every `ask`. **Default: continue.** A new chat pays ~17k tokens to start and then re-reads the code (often 100k+); a cold cache (> ~15 min, per model) only re-bills the history the chat already has.

Same topic = same feature or files: fixes, answers, review findings, and **the next phase or plan of the same feature**. Only use a chat you used this session or the user named (never write into another of the user's chats on your own).

Start a new chat only for one of these reasons:
1. Different topic, or no usable chat yet.
2. Parallel part (own pane), or an independent review.
3. The part needs another model (tier up after a failure, or a harder part), or the user asked for a new chat or model.
4. The chat is broken, or must pick up new MCP/skill config.

Age, number of turns or a long history is not a reason. Unsure → continue.

**Long chat → compact, not a new chat.** Same topic, `ag wait` prints `long chat` (or `ag usage <id>` shows `ctx` > ~200k), and the next work is more than a small fix or an answer: `ag ask --no-wait "/compact Keep <decisions, rules, report format>. Next task: <task>"` summarizes the history, then does the task in the same turn. Bare `/compact` summarizes and stops.
- Only when the agent is idle and you have read its last reply; never in the middle of a question or a running task.
- The next turn re-reads the summary without cache, so do not compact a small chat. Measured 2026-12-21: `ctx` 61k → 29k, of which ~20k is fixed overhead; decisions and report format survived.
- `/compact` must be the first word. `ag` picks it from the app's menu and stops if it is not there. After bare `/compact`, `ag usage` shows the new `ctx` only after the next turn.
Continue: `ag open <id>` if it is not the open one, then `ag ask` without `--new`.
Tell the user in one line: continued `<title>`, or new chat and which reason above.

## Choosing a model
User named one → use it. Continuing → keep the chat's model (a change breaks the cache); never change an open chat's model unasked. New chat → lowest tier that fits (Neon ≈ 2x Helium):
1. Easy (explain, summarize, rename, docs, obvious one-file edit) → `--model "helium medium"`
2. Normal, default (feature or known-cause fix in 1-3 files, tests, small UI) → `helium high` (used when `--model` is omitted)
3. Hard (many files, cross-file debugging, interface refactor, long implement-and-test) → `--model "orchestrator"` (planner Neon reads and plans, Helium edits and tests; Google: near-Carbon results, 24% less quota). One agent, not parallel; planner/executor are set in the app (Settings > Models). Not offered (`ag model` lists names) → `gemini neon medium`
4. Very hard, and a cheaper model already failed at it → `--model "gemini neon high" --after-fail <that chat's id>`; `ag` refuses Neon High without it

- New chat: `ag ask --new --model "<name> <effort>" "…"`; it never inherits the app's last model. Model unavailable → `ag model` to list, fall back to the default, tell the user.
- Say which tier and why in one line. A tier-1/2 task that fails or gets stuck → retry once a tier up in a new chat.

## Saving tokens
- `ask` and `wait` print the reply; do not follow them with `last` or `status`.
- `--max-chars N` caps output (default 4000; a few hundred for checks). A cut reply ends with `…[+N chars; all: …]`; run that only if needed.
- Tell the agent to be brief and to write long results to a file and reply with the path.
- Never poll. Long tasks: `ag ask --no-wait`, then one `ag wait --timeout 3000` in a background shell (`run_in_background`), which wakes you once. Every extra wait re-reads your whole context (measured: ~230k tokens a time). Not above 3000: past an hour your own cache is cold. Foreground `ag wait --timeout 110` (below Bash's 120 s) only for replies due within two minutes; a killed `ag` leaves the agent running.
- `ag screenshot` only to debug `ag` itself.

## Know before using
- `ag` cannot change the permission preset; ask the user to set it in the app.
- Every `--new` adds a chat to the user's sidebar; mention test chats you created so they can archive them.
