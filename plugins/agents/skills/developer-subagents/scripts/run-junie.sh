#!/bin/sh
# Runs JetBrains Junie (junie-lite) non-interactively as the developer subagent. See ../SKILL.md.
# Usage: run-junie.sh [--resume] <worktree> <log name> <task text>
set -u
resume=false
if [ "${1:-}" = --resume ]; then
  resume=true
  shift
fi
if [ "$#" -ne 3 ]; then
  echo "Usage: $0 [--resume] <worktree> <log name> <task text>" >&2
  exit 2
fi
worktree=$1; name=$2; task=$3
script_dir=$(cd "$(dirname "$0")" && pwd) || exit 1
. "$script_dir/runner-setup.sh" || exit 1
log_dir=${AGENTS_LOG_DIR:-$HOME/.agents/logs}
model=junie-lite
mkdir -p "$log_dir" || exit 1
log_dir=$(cd "$log_dir" && pwd) || exit 1
log="$log_dir/$name.log"
rules_file="$log_dir/$name.rules.md"
load_commit_identity || exit 1
cd "$worktree" || exit 1
mark_developer_run || exit 1
select_rules "$rules_file" || exit 1
read_plugin_version
if [ "$resume" = true ]; then
  index="$HOME/.junie/sessions/index.jsonl"
  if [ ! -r "$index" ]; then
    echo "Junie session index not found: $index" >&2
    exit 1
  fi
  session=$(jq -r --arg dir "$PWD" 'select(.projectDir == $dir) | .sessionId // empty' "$index") || exit 1
  session=$(printf '%s\n' "$session" | tail -n 1)
  if [ -z "$session" ]; then
    echo "No Junie session found for $PWD" >&2
    exit 1
  fi
  set -- --session-id "$session"
else
  set --
fi
start=$(date +%s)
printf 'model: %s\nplugin version: %s\nauthor: %s\n' "$model" "$plugin_version" "${GIT_AUTHOR_NAME:-unset}" > "$log" || exit 1
record_commit_base || exit 1
start_hard_stop "$PWD" "$log" || exit 1
# Use the guidelines file: it merges with project rules and avoids Junie's long-prompt crash.
junie --skip-update-check --model "$model" --skill-location "$script_dir/../.." --ide-guidelines "$rules_file" \
  --project "$PWD" "$@" --task "$task" >>"$log" 2>&1
status=$?
check_commit_messages "$runner_base_commit" || status=1
echo "exit $status after $(( $(date +%s) - start ))s log $log"
tail -60 "$log"
exit "$status"
