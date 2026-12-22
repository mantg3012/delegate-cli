#!/bin/sh
# Install ag and cdx: link them into ~/.local/bin, link the Claude Code skill, make sure ~/.local/bin is on PATH.
# Safe to run again. Links point at this folder, so do not move or delete it afterwards.
set -e
DIR=$(cd "$(dirname "$0")" && pwd)

major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
[ "$major" -ge 22 ] || { echo "install: need Node 22+ (found: $(node -v 2>/dev/null || echo none))" >&2; exit 1; }

chmod +x "$DIR/ag.mjs" "$DIR/cdx.mjs"
mkdir -p "$HOME/.local/bin" "$HOME/.claude/skills"
ln -sfn "$DIR/ag.mjs" "$HOME/.local/bin/ag"
ln -sfn "$DIR/cdx.mjs" "$HOME/.local/bin/cdx"
chmod +x "$DIR"/skills/delegate/scripts/*.sh
# the skill was renamed delegate-cli -> delegate; drop the old link so it is not loaded twice or broken
[ -L "$HOME/.claude/skills/delegate-cli" ] && rm "$HOME/.claude/skills/delegate-cli"
for s in antigravity-desktop delegate; do
  T="$HOME/.claude/skills/$s"
  # a real folder there (old copy) would make ln put the link inside it; back it up outside skills/ so it is not loaded twice
  if [ -d "$T" ] && [ ! -L "$T" ]; then B="$HOME/.claude/skills-backup/$s.$(date +%Y%m%d%H%M%S)"; mkdir -p "${B%/*}"; mv "$T" "$B"; echo "moved old $T to $B"; fi
  ln -sfn "$DIR/skills/$s" "$T"
done

# Antigravity: every new chat gets ~/.agents/local.md and the memory indexes (it does not inline @path imports)
python3 - "$HOME/.gemini/config/hooks.json" "/usr/bin/python3 '$DIR/skills/delegate/scripts/ag_context.py'" <<'EOF'
import json, os, sys
path, command = sys.argv[1:]
hooks = json.load(open(path)) if os.path.exists(path) else {}
hooks["agent-context"] = {"SessionStart": [{"type": "command", "command": command, "timeout": 10}]}
os.makedirs(os.path.dirname(path), exist_ok=True)
with open(path + ".tmp", "w") as f:
    json.dump(hooks, f, indent=2)
    f.write("\n")
os.replace(path + ".tmp", path)
EOF

RC="$HOME/.zshrc"
if ! grep -qs '\.local/bin' "$RC"; then
  echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$RC"
  echo "added ~/.local/bin to PATH in $RC"
fi

echo "installed: ~/.local/bin/ag, ~/.local/bin/cdx, ~/.claude/skills/antigravity-desktop, ~/.claude/skills/delegate"
echo
echo "Next:"
echo "  1. Open a new terminal tab (or: source ~/.zshrc)"
echo "  2. Quit Antigravity (Cmd+Q)"
echo "  3. ag start"
echo "  4. ag doctor   -> should print: ok: all ... selectors match"
