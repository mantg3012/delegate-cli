#!/bin/zsh
# Usage: clean.sh <slug>... | --selftest — xoá hẳn spec, prompt, answer, log, report, notes của việc đã xong trong .ai/specs
# của repo (hoặc worktree) đang đứng, kèm <slug>-review.*. Đợt song song: thêm tên <wave> để xoá <wave>.board.
# Giữ: file git đang theo dõi, board.log chung, .patch/.applied/.collected (t-wave.sh còn cần).
d=${0:A:h}

if [[ $1 == --selftest ]]; then
  set -e; T=$(mktemp -d); trap "rm -rf $T" EXIT; cd $T; git init -q; mkdir -p .ai/specs; cd .ai/specs
  touch a.md a.prompt.txt a.answer1.txt a.run1.log a.report1.json a.notes1.md a-review.md a-review.run1.log w.board
  touch a.applied a.collected a.patch a-b.md ab.md board.log t.md; git add t.md
  zsh $d/clean.sh a t w >/dev/null
  [[ $(print -l *) == $'a-b.md\na.applied\na.collected\na.patch\nab.md\nboard.log\nt.md' ]]
  for bad in '' '*' '../x' board; do if zsh $d/clean.sh "$bad" >/dev/null 2>&1; then exit 1; fi; done
  if zsh $d/clean.sh >/dev/null 2>&1; then exit 1; fi
  print "selftest OK"; exit 0
fi

(( $# )) || { sed -n '2,4p' ${0:A}; exit 1; }
for s in "$@"; do
  [[ $s =~ '^[A-Za-z0-9][A-Za-z0-9._-]*$' && $s != board ]] || { echo "Slug không hợp lệ: '$s'"; exit 1; }
done
cd "$(git rev-parse --show-toplevel)" || exit 1
for s in "$@"; do
  for f in .ai/specs/$s.*(N.) .ai/specs/$s-review.*(N.); do
    [[ $f == *.(md|txt|log|json|board) ]] || continue
    if git ls-files --error-unmatch -- $f >/dev/null 2>&1; then echo "giữ (git theo dõi): $f"; continue; fi
    rm -f -- $f && echo "đã xoá $f"
  done
done
