# delegate + ag: Claude Code as coordinator, CLI agents as workers

Lets Claude Code plan and hand work to worker agents (the Antigravity desktop app's agent, a Codex desktop app thread, or Codex CLI, picked per task), answer their questions and read short reports, so Claude spends few tokens.

| Part | What it is |
| --- | --- |
| `ag.mjs` → `ag` | CLI that drives the **Antigravity desktop app's** agent: send a prompt and print the reply, approve or reject commands, switch conversations, models and projects. One file, plain Node, no `npm install`. |
| `cdx.mjs` → `cdx` | CLI that drives **Codex desktop app** threads: create a thread with a chosen model and effort, queue a prompt with `codex queue`, wait and print the reply. Reads `~/.codex` SQLite read-only. |
| `menubar/` | **Delegate Bar**, a macOS menu bar app: which agents run in which project, and the quota left. See [Delegate Bar](#delegate-bar-agents-and-quota-in-the-macos-menu-bar). |
| `skills/antigravity-desktop/` | Claude Code skill that teaches the agent to use `ag`. |
| `skills/delegate/` | Claude Code skill (Vietnamese), `/delegate` hands work to Antigravity (default), `/delegate codex app …` to a Codex desktop thread via `cdx`, `/delegate codex …` to headless Codex CLI: spec → worker → compact JSON report, answering worker questions by resume, read-only review, parallel workers in git worktrees. Scripts in `scripts/`, per-worker details in `references/`. |

`ag` and `cdx` print short plain text, so an agent can read results without screenshots.

## Requirements
- macOS. Windows/Linux untested; the script may work, but you must launch the app with the debug flags yourself.
- Node 22+ (built-in `fetch` and `WebSocket`; `ag usage` needs `node:sqlite`, Node 22.13+). Check: `node -v`.
- For `delegate` with Codex: Codex CLI 0.169+ (scripts pass `--trust`; measured on 0.172), Python 3.11+, zsh, git.
- The Antigravity desktop app.
- For `cdx`: the Codex desktop app (ChatGPT.app) and Codex CLI with `codex queue` (tested with 0.179).

## Install
1. Keep this folder in a fixed place: `ag`, `cdx` and the skills are symlinks into it.
2. Run:
   ```bash
   ./install.sh
   ```
   It checks Node 22+, links `ag` and `cdx` into `~/.local/bin`, links the skills into `~/.claude/skills/antigravity-desktop` and `~/.claude/skills/delegate`, and adds `~/.local/bin` to PATH in `~/.zshrc` if missing. A real (non-symlink) skill folder already there is moved to `~/.claude/skills-backup/`. A `delegate-cli` link from older versions is removed. Safe to run again.
3. Open a new terminal tab (or `source ~/.zshrc`).
4. Reopen Antigravity with the debug flag (`ag quit` quits it only when no agent is working):
   ```bash
   ag quit && ag start
   ```
   Use this every time you reopen the app. `ag start` never quits a running app; `ag quit` refuses while any window runs, waits for an answer, or an agent command runs. Set `AG_PORT=<port>` to change the port.
5. Check: `ag doctor` must print `ok: all … selectors match`.

The skill takes effect in a new Claude Code session. Other agents can read `skills/antigravity-desktop/SKILL.md` directly.

### For an agent installing on the user's behalf
Run `./install.sh` in this folder. Then run `ag quit && ag start` and `ag doctor`. If `ag quit` refuses (an agent is working), tell the user and wait. If the user wants the menu bar app, also run `menubar/build.sh && open "menubar/build/Delegate Bar.app"`.

## Usage
```bash
ag status                       # idle | idle-bg | running | waiting-input, open conversation, model, bg (this chat's background work), tasks
ag wait                         # prints the state, turns, context and, when idle, the last reply; --max-turns 150 stops waiting on a looping agent; waits through idle-bg (this chat's background command/subagent) + 90s grace; --no-bg to skip
ag ask --new "Summarize README" # new chat in this folder's project, send, wait, print the reply
ag ask --new --model "gemini neon medium" "…"  # new chats default to helium high
ag ask "Continue"               # send into the OPEN conversation (refused if it is another project's)
ag ask --no-wait "..."          # send and return at once; later: ag wait
ag steer "Use X instead"        # the busy agent reads it now; plain `ag steer` pushes prompts already queued (status: queued)
ag lanes                        # every lane: state, model, files changed, devlock job, last test
ag steer --all "Scope: X"       # every working lane of this repo
ag wait --approve <file>        # approve once the commands listed in the file, stop at any other
ag answer 1                     # approve the command the agent asks to run (1 = allow once)
ag answer 4 "Don't, do X"       # reject, with a message for the agent
ag answer skip                  # dismiss (the agent treats it as denied)
ag last -n 2                    # last 2 turns
ag archive <id> [<id> ...]      # archive old chats (restorable); refuses chats open in a window/pane or still working
ag list / ag open <id> / ag new  # in a split window set AG_PANE: both replace that pane's chat, layout kept
ag panes [--new|--open <id>|--close]  # list panes / split off a new-chat pane / split and load a chat / close your pane
ag project                      # projects and their folders; [cwd] = this folder's project
ag model                        # list models
ag model helium high            # pick Gemini Helium, effort High (after ag new)
ag quota                        # account limits left (weekly, 5h) per model family
ag usage [<id>]                 # tokens of a conversation (cached %, context, age) from the local DB
ag stop                         # stop the agent
ag help                         # every command and option
```
Errors print `ag: <reason>` and exit 1.

### Parallel tasks: one pane each, in one window
An Antigravity window splits into panes (the pane title bar's Split Right / Split Down, or dragging a chat in), and each pane runs its own agent. One window with a pane per task is lighter than many windows and lets you watch every task side by side.
- `ag panes --new` splits off a new-chat pane and prints its id (`6439F9C3/pane-5`: window/pane, so it works whichever window is first). It splits the biggest pane along its longer side, so 2 panes sit side by side and 4 form a 2x2 grid; it refuses past 4 panes.
- `ag panes` lists them (`<id>\t<state>\t<chat - project>`). Prefix every command with `AG_PANE=<id>` to drive that pane; ids stay fixed while other panes open or close. Without it `ag` acts on the whole window as before; in a split window `ag new` / `ag open` then refuse rather than drop the split.
- Several Claude sessions can drive panes of one window at once: `ag` holds a short per-window lock (`$TMPDIR/ag-<window>.lock`) only while it types, opens a menu or focuses a pane. Each session keeps its own pane; never drive a pane another session uses.
- A window still on the new-chat page has no panes and cannot split: the first `ag panes --new` there hands out `<window>/pane-1` (the page itself, a pane once its first prompt is sent); a second caller waits for that prompt, then splits.
- Closing never stops an agent: `AG_PANE=<id> ag panes --close` closes your pane and `AG_WINDOW=<id> ag windows --close` a window (never the last); the chats keep working, stay in the sidebar and are printed. Other panes keep their ids; closing the last pane puts the window back on the new-chat page.
- `ag panes --open <chat id>` splits like `--new` and loads an existing chat, even a running one, into the new pane (it swaps the chat into the window URL `/c/<id>+<id>…` the way Back does, so the layout stays). `AG_PANE=<id> ag open <chat id>` swaps a pane's chat in place.
- More than 4 tasks: `ag windows --new` opens another window (same as Cmd+Shift+N); `ag windows` lists them and `AG_WINDOW=<id>` picks one (default: the first).
- `idle-bg` is read from each chat's own status line ("1 task running", "Waiting for subagent"), so a pane waits only for its own background commands and subagents, never for another pane's xcodebuild.

### Projects follow the folder you run `ag` in
Antigravity keeps each project's folders in `~/.gemini/config/projects/*.json`. `ag` matches the current directory against them (deepest folder wins), so an agent that runs `ag` from the repo it works on talks to the right Antigravity project:
- `ag new` and `ag ask --new` select that project on the new-chat page.
- `ag ask` without `--new` refuses when the open conversation (window title `<chat> - <project>`) belongs to a different project.
- No project contains the folder → `ag` creates one for it (its git root, named after the folder; the app picks it up live). It refuses only for `~` and `/`.
- Override with `--project <name|path>`; `--project keep` skips the check and leaves the selection as it is.

## Good to know
- **Security:** while the app runs with the debug flag, any program on this machine (local only; the port binds to 127.0.0.1) can control Antigravity, including approving commands. Reopen the app normally when you are not using `ag`.
- **Account risk:** Google's terms may not allow third-party agents to drive Antigravity with a personal account, and accounts have been banned for it. Use `ag` only when you accept that risk.
- **Approval cards** only appear when Antigravity's permission preset asks for them (e.g. "Request Review"; the "Default" preset runs many commands on its own). `ag` cannot change the preset; set it in the app.
- `ag ask --new` creates a new conversation in the sidebar every time.
- **When Antigravity updates**, its UI may change and break `ag`. Run `ag doctor`; a `FAIL` line names the selector to fix in the `SEL` block at the top of `ag.mjs`.
- Tested against the Antigravity UI of 2026-12-20 (model menu: Gemini Neon, Carbon, Helium, Hydrogen, Claude, Orchestrator).

## cdx: Codex desktop threads
```bash
cdx new --model gpt-6.2-sol --effort medium "Summarize README"   # new thread in this folder, shown in the app
cdx send <id> "Continue"        # queue into the thread, wait, print the reply
cdx wait <id> / cdx last <id> -n 2 / cdx status <id> / cdx list / cdx open <id>
```
- Sending uses `codex queue`. The app only runs queued messages of threads it has loaded, so when nothing picks the message up within ~5 s, `cdx` opens the thread with `codex://threads/<id>` (the app switches to it).
- `cdx new` runs one tiny first turn ("ready") with the chosen model: a thread keeps the model of its first turn, and queued messages carry none.
- Approvals happen in the app; `cdx` cannot see or answer them. A turn waiting for approval looks like `running`.
- Without the app, use the headless Codex CLI path of `delegate` (`t-run.sh`).

## Delegate Bar: agents and quota in the macOS menu bar
A native menu bar app that shows which agents run in which project, opens their chats, and shows the quota left for Claude, Antigravity and Codex. It costs no tokens.

### Run it
Needs macOS 14+, the Xcode command line tools (`xcode-select --install`) and the [install](#install) above. Antigravity, Codex and Claude Code are each optional; what is missing is left out.
```bash
menubar/build.sh && open "menubar/build/Delegate Bar.app"
```
- The build is local and ad-hoc signed: run it on each Mac, do not copy the app to another one.
- Antigravity must have been started with `ag start`, otherwise the panel shows `no CDP on 127.0.0.1:9222`.
- After `git pull` or a Node upgrade, run the same command again: it quits the old copy, and the app stores the folder `node` was found in.
- Start at login: System Settings → General → Login Items → add `menubar/build/Delegate Bar.app`.

### Use it
- **Icon:** the number is how many agents are working. It turns into a speech bubble when one waits for approval, into a walking figure while out of desk is on.
- **Projects:** the Claude Code sessions of a repository, then the Antigravity, Codex and Claude sub-agents working in it (worktrees count as their main checkout). Click an agent to open its chat, a project to fold it. Point at a project, or right-click it, to pin it or to hide it until an agent works there again.
- **Which projects show:** the pinned ones, then the most recent, 3 in all (more when more are pinned). The rest, and every unpinned project idle for an hour, sit under "Show more".
- **Quota:** one line per subscription with its tightest limit; click it for every limit. Read when the panel opens, at most every 5 minutes.
- **Settings** (gear): language (English by default, or Vietnamese), notifications, how long out of desk lasts, the auto-approved commands and the approval log.

### Out of desk
Answers "once" to Antigravity commands that match your list, so workers keep going while you are away. Everything else keeps waiting and sends a notification.
- Off by default. It ends after 1, 2, 4 or 8 hours, or when the app quits. It keeps the Mac from idle sleep; a closed lid still sleeps.
- The list has one regex per line, matched against the whole command; a command with a shell operator (`;`, `|`, `&`, `$`, …) never passes. It starts as a copy of `skills/delegate/references/approve-ios.txt`, which only allows a few `devlock` commands: add your own. Never add a command that can run another one (`zsh`, `python3`, `xcrun`).
- List and log: `~/Library/Application Support/Delegate Bar/approve.txt` and `approvals.log`.

### More than one Claude account
The app shows every account signed in to Claude Code on this Mac. Give each extra account its own profile folder, named `~/.claude-<name>`:
```bash
CLAUDE_CONFIG_DIR="$HOME/.claude-max" claude auth login
```
An account that is signed in only in the Claude desktop app is not seen.

### Limits
- An Antigravity chat that is not open in a pane is not listed.
- A Codex turn waiting for approval looks like running; `cdx` cannot see or answer it.
- With several Claude sessions in one project, workers are listed under the project, not under the session that started them.
- Reading the Antigravity quota opens a menu inside its window for about 2 s.

### For agents
The same data without the app, as text or JSON:
```bash
ag lanes --json      # every open Antigravity pane: state, chat, model, folder, pending question
cdx active           # Codex threads working now, codex exec workers and subagents included (JSON)
ag quota; cdx quota  # limits left, one line per model family
AG_PANE=<window>/<pane> ag show   # bring that pane to the front
ag approve <file>    # one pass: approve once what the file allows, leave the rest
```
Turning on out of desk or widening its list is the user's decision: never do it on your own. Code: `menubar/Data.swift` (what is read), `Views.swift` (the panel), `StatusBar.swift` (the icon). `build.sh` runs the self-test and fails when it does.

## delegate in short
In Claude Code: `/delegate <task>` hands the task to Antigravity (default worker): it checks the environment, splits the task into parts, recommends a model per part and parallel windows when worth it, then sends it. `/delegate codex app <task>` sends it to a thread in the Codex desktop app (`cdx`), where you can watch it and approve commands; `/delegate codex <task>` runs headless Codex CLI with a JSON report. Scripts:
```bash
d=~/.claude/skills/delegate/scripts
python3 $d/ag_env.py <repo>                # Antigravity app, quota, device, rules/skills/MCP/permissions/hooks; static part only when changed
python3 $d/codex_env.py <repo>             # Codex environment snapshot, prints only what changed
python3 $d/plan.py <repo>                  # Codex quota + past run times, for the split-or-not question
zsh $d/t-run.sh <slug> 1                     # worker runs .ai/specs/<slug>.md, prints a compact report + usage line
zsh $d/t-resume.sh <slug> 2 <answer-file>    # answer its questions; refuses when the session is cold (cache gone)
MODE=review zsh $d/t-run.sh <slug>-review 1  # read-only reviewer
zsh $d/t-wave.sh new|run|resume|collect|rm <wave> <name>   # parallel workers, one git worktree each
zsh $d/clean.sh <slug>...                    # job finished: delete its spec, prompts, answers, logs, reports
```
Self-tests: `python3 $d/ag_env.py --selftest`, `python3 $d/report.py --selftest`, `python3 $d/plan.py --selftest`, `python3 $d/codex_env.py --selftest`, `zsh $d/t-wave.sh --selftest`, `zsh $d/clean.sh --selftest`, `ag usage --selftest`.
