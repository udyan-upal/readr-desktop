#!/usr/bin/env bash
# Execute an approved plan with opencode (DeepSeek V4.1 Flash by default).
#
# Usage: .claude/scripts/opencode-exec.sh <plan.md> [verifier-report.md]
#   With a verifier report, opencode fixes only the findings in that report.
#
# Env:
#   PEV_MODEL   opencode model id (default: opencode-go/deepseek-v4.1-flash)
#
# Writes the full transcript to .claude/runs/<plan-name>-<timestamp>.log and
# prints the log path and the `git status --short` after the run.
set -euo pipefail

plan="${1:?usage: opencode-exec.sh <plan.md> [verifier-report.md]}"
report="${2:-}"
model="${PEV_MODEL:-opencode-go/deepseek-v4.1-flash}"

root="$(git rev-parse --show-toplevel)"
cd "$root"

[[ -f "$plan" ]] || { echo "plan not found: $plan" >&2; exit 2; }
[[ -z "$report" || -f "$report" ]] || { echo "report not found: $report" >&2; exit 2; }

name="$(basename "$plan" .md)"
mkdir -p .claude/runs
log=".claude/runs/${name}-$(date +%Y%m%d-%H%M%S).log"

read -r -d '' rules <<'EOF' || true
You are the EXECUTOR in a plan -> execute -> verify pipeline for this repository.

Rules:
- Read AGENTS.md first and follow it (Biome style, migrations, library paths, no renderer network calls).
- Implement the attached plan exactly. Do not add scope, refactor unrelated code, or change files the plan does not name unless a step is impossible without it.
- If a step is ambiguous or impossible, stop that step and explain it in your final message instead of guessing.
- Run the verification commands the plan lists (e.g. pnpm lint, pnpm typecheck, pnpm test) and fix failures caused by your changes.
- Never commit, amend, push, tag, open pull requests, or edit .claude/.
- End with a short report: each plan step -> done / skipped (why), files changed, and the result of every command you ran.
EOF

if [[ -n "$report" ]]; then
	msg="$rules

FIX ROUND: the verifier rejected the previous implementation. The plan and the verifier report are attached. Fix only the findings in the report, keep the rest of the work, then re-run the verification commands."
	files=(--file "$plan" --file "$report")
else
	msg="$rules

Implement the attached plan."
	files=(--file "$plan")
fi

echo "model: $model"
echo "log:   $log"

status=0
opencode run \
	--model "$model" \
	--auto \
	--archived \
	--title "pev: $name" \
	"${files[@]}" \
	"$msg" >"$log" 2>&1 || status=$?

echo "opencode exit: $status"
echo "--- tail of log ---"
tail -n 40 "$log"
echo "--- git status ---"
git status --short
exit "$status"
