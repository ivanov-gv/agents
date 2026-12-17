#!/bin/sh
# Runs opencode non-interactively as the developer subagent. See ../SKILL.md.
# Usage: run-opencode.sh <worktree> <model> <log name> <task text>
# The developer rules come first; the project's own AGENTS.md applies on top.
set -u
worktree=$1; model=$2; name=$3; task=$4
script_dir=$(dirname "$0")
opencode=${OPENCODE:-$HOME/.opencode/bin/opencode}
log_dir=${AGENTS_LOG_DIR:-$HOME/.agents/logs}
mkdir -p "$log_dir" || exit 1
log_dir=$(cd "$log_dir" && pwd) || exit 1
log="$log_dir/$name.log"
rules_file="$log_dir/$name.rules.md"
# Split SKILLS into names without allowing pathname expansion.
set -f
if ! node "$script_dir/select-rules.mjs" ${SKILLS:-} > "$rules_file"; then
  exit 1
fi
set +f
rules_text=$(cat "$rules_file") || exit 1
cd "$worktree" || exit 1
start=$(date +%s)
# Inline the selected rules from the rules file before the task.
"$opencode" run --auto --archived --model "$model" --title "$name" "$rules_text

$task" >"$log" 2>&1
status=$?
echo "exit $status after $(( $(date +%s) - start ))s log $log"
tail -40 "$log"
exit "$status"
