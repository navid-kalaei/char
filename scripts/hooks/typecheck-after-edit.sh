#!/usr/bin/env bash
# Claude Code PostToolUse hook (Edit|Write|MultiEdit): typecheck after a TS edit.
#
# Why: `tsc --noEmit` is ~2s warm here (incremental is on in tsconfig.json), so type
# errors can surface on the edit that caused them instead of at the end of a long
# session. Configured with `asyncRewake`, so it does NOT add latency to the edit —
# it runs in the background and only interrupts on failure.
#
# Exit 0 = quiet. Exit 2 = feed the compiler output back to the model.
set -uo pipefail

payload="$(cat)"
file="$(printf '%s' "$payload" | jq -r '.tool_input.file_path // .tool_response.filePath // empty' 2>/dev/null)"
[ -n "$file" ] || exit 0

# TypeScript only — a docs or JSON edit has nothing to typecheck.
case "$file" in
  *.ts|*.tsx|*.mts|*.cts) ;;
  *) exit 0 ;;
esac

root="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0
# Ignore edits outside this repo (scratchpads, other projects).
case "$file" in
  "$root"/*) ;;
  *) exit 0 ;;
esac
cd "$root" || exit 0

out="$(npm run --silent typecheck 2>&1)" && exit 0

printf 'typecheck failed after editing %s\n\n%s\n' "${file#"$root"/}" "$out" >&2
exit 2
