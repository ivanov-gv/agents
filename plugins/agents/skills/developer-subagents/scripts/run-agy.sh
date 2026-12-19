#!/bin/sh
# Runs the Antigravity CLI (agy) non-interactively as the developer subagent. See ../SKILL.md.
# Usage: run-agy.sh <worktree> <log name> <task text>
# A review round continues the same conversation with RESUME=<conversation id>. MODEL picks the model and effort
# (default gemini-4-carbon-medium; see `agy models`). SKILLS selects rule sections via select-rules.mjs. Quota is
# printed before and after for the scoreboard, and the log lives outside the worktree so the agent cannot read it.
set -u
if [ "$#" -ne 3 ]; then
  echo "Usage: $0 <worktree> <log name> <task text>" >&2
  exit 2
fi
worktree=$1
name=$2
task=$3
script_dir=$(cd "$(dirname "$0")" && pwd) || exit 1
. "$script_dir/runner-setup.sh" || exit 1
log_dir=${AGENTS_LOG_DIR:-$HOME/.agents/logs}
model=${MODEL:-gemini-4-carbon-medium}
mkdir -p "$log_dir" || exit 1
log_dir=$(cd "$log_dir" && pwd) || exit 1
log="$log_dir/$name.log"
rules_file="$log_dir/$name.rules.md"
load_commit_identity || exit 1
cd "$worktree" || exit 1

if ! worktree_root=$(git rev-parse --show-toplevel 2>/dev/null); then
  echo "run-agy.sh needs a git worktree: $worktree" >&2
  exit 1
fi
mark_developer_run || exit 1
select_rules "$rules_file" || exit 1
gemini_file="$worktree_root/GEMINI.md"
if [ -e "$gemini_file" ] || [ -L "$gemini_file" ] || git -C "$worktree_root" ls-files --error-unmatch -- GEMINI.md >/dev/null 2>&1; then
  echo "Refusing to overwrite GEMINI.md: already exists or is tracked by git in $worktree_root" >&2
  exit 1
fi

exclude_file=$(git rev-parse --git-path info/exclude) || exit 1
if [ ! -f "$exclude_file" ] || ! grep -qxF '/GEMINI.md' "$exclude_file"; then
  mkdir -p "$(dirname "$exclude_file")" || exit 1
  if [ -s "$exclude_file" ] && [ -n "$(tail -c 1 "$exclude_file")" ]; then
    printf '\n' >> "$exclude_file" || exit 1
  fi
  printf '/GEMINI.md\n' >> "$exclude_file" || exit 1
fi

# Antigravity passes --print only to the main agent, while GEMINI.md loads for both the main agent and subagents.
cleanup() {
  rm -f "$gemini_file"
  unmark_developer_run
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT
trap 'cleanup; exit 143' TERM
trap 'cleanup; exit 129' HUP
cp "$rules_file" "$gemini_file" || exit 1

if [ -n "${RESUME:-}" ]; then
  set -- --conversation "$RESUME"
else
  set --
fi

read_plugin_version
printf 'model: %s\nplugin version: %s\nauthor: %s\n' "$model" "$plugin_version" "${GIT_AUTHOR_NAME:-unset}" > "$log" || exit 1

record_commit_base || exit 1
start_hard_stop "$PWD" "$log" || exit 1
agy usage | grep Gemini | sed "s/^/before: /"
start=$(date +%s)
settings='{"permissions":{"allow":["command(git)","command(regex:node scripts/check\\.mjs)"]}}'
agy --print "$task" --model "$model" --mode auto --sandbox --settings "$settings" \
  --print-timeout 0 --output-format stream-json "$@" >>"$log" 2>&1
status=$?
check_commit_messages "$runner_base_commit" || status=1
seconds=$(( $(date +%s) - start ))
agy usage | grep Gemini | sed "s/^/after: /"
conversation=$(grep -o '"conversation_id":"[^"]*"' "$log" | tail -n 1 | cut -d'"' -f4)
echo "exit $status after ${seconds}s conversation ${conversation:-unknown} log $log"
tail -c 3000 "$log"
exit "$status"
