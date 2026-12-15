#!/usr/bin/env bash
# Block text that must never be published. Patterns live in .opsec-patterns at the repo root: one Perl regex per
# line, `#` for comments. That file is untracked on purpose, because the list is itself private; without it this
# script warns and passes.
#
#   tools/opsec-scan.sh            scan the lines being added by the staged changes (pre-commit)
#   tools/opsec-scan.sh --all      scan every tracked file
#   tools/opsec-scan.sh --file F   scan one file (commit-msg passes the message file)
#
# Install the hooks once per clone:  git config core.hooksPath tools/hooks
set -euo pipefail
root="$(git rev-parse --show-toplevel)"
patterns="$root/.opsec-patterns"
if [[ ! -f "$patterns" ]]; then
  echo "opsec-scan: no .opsec-patterns file, nothing checked" >&2
  exit 0
fi

case "${1:-}" in
  --all) text="$(cd "$root" && git ls-files -z | xargs -0 grep -nI '' -- 2>/dev/null || true)" ;;
  --file) text="$(grep -v '^#' "$2" || true)" ;;
  *) text="$(git diff --cached --no-color -U0 | grep -E '^\+' | grep -vE '^\+\+\+ ' || true)" ;;
esac

hits=0
n=0
while IFS= read -r pattern; do
  n=$((n + 1))
  [[ -z "$pattern" || "$pattern" == \#* ]] && continue
  if found="$(grep -P -- "$pattern" <<<"$text")"; then
    hits=$((hits + 1))
    # Say which pattern and where, never the matched text: it stays out of terminals and CI logs.
    echo "opsec-scan: line $n of .opsec-patterns matched $(wc -l <<<"$found") line(s)" >&2
    [[ "${1:-}" == --all ]] && cut -d: -f1,2 <<<"$found" | head -5 | sed 's/^/  /' >&2
  fi
done <"$patterns"

if ((hits)); then
  echo "opsec-scan: blocked. Fix the text; use --no-verify only for a confirmed false positive." >&2
  exit 1
fi
