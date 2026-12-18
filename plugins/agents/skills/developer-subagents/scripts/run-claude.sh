#!/bin/sh
# Runs Claude Code non-interactively as the developer subagent. See ../SKILL.md.
# Usage: run-claude.sh [--resume] <worktree> <log name> <task text>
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
worktree=$1
name=$2
task=$3
script_dir=$(dirname "$0")
plugin_manifest="$script_dir/../../../.claude-plugin/plugin.json"
log_dir=${AGENTS_LOG_DIR:-$HOME/.agents/logs}
model=${MODEL:-claude-sonnet-5-5}

have_jq=true
command -v jq >/dev/null 2>&1 || have_jq=false
if [ "$resume" = true ] && [ "$have_jq" = false ]; then
  echo "jq is required for --resume to read the session ID" >&2
  exit 1
fi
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
# The install.sh fallback copies skills without the manifest, so the version is optional.
plugin_version=unknown
if [ "$have_jq" = true ] && [ -f "$plugin_manifest" ]; then
  plugin_version=$(jq -r '.version // "unknown"' "$plugin_manifest" 2>/dev/null) || plugin_version=unknown
fi
cd "$worktree" || exit 1

if [ "$resume" = true ]; then
  if [ ! -f "$log" ]; then
    echo "Cannot resume: log not found: $log" >&2
    exit 1
  fi
  if [ ! -r "$log" ]; then
    echo "Cannot resume: log is not readable: $log" >&2
    exit 1
  fi
  session_id=$(jq -Rr -n 'first(inputs | fromjson? | select(.type == "system" and .subtype == "init")) | .session_id // empty' "$log" 2>/dev/null) || session_id=
  if [ -z "$session_id" ]; then
    echo "Cannot resume: no session ID in the init event of log: $log" >&2
    exit 1
  fi
  set -- --resume "$session_id"
  printf 'model: %s\nplugin version: %s\n' "$model" "$plugin_version" >> "$log" || exit 1
else
  set --
  printf 'model: %s\nplugin version: %s\n' "$model" "$plugin_version" > "$log" || exit 1
fi
run_start_line=$(wc -l < "$log") || exit 1

start=$(date +%s)
# The rules reach a Claude agent only through its prompt.
# Agent, git push and agent CLIs are denied. The user's deny rules still apply, Bash is otherwise
# unrestricted, and the worktree is not a sandbox.
# stream-json makes the log grow during the run so a watchdog can see progress.
# Pass rules by file to avoid expanding the prompt into an argument.
claude -p --model "$model" "$@" --append-system-prompt-file "$rules_file" --permission-mode acceptEdits \
  --allowedTools "Read,Edit,Write,Glob,Grep,Bash" --disallowedTools "Agent" "Bash(git push:*)" "Bash(claude:*)" "Bash(junie:*)" \
  "Bash(agy:*)" "Bash(opencode:*)" "Bash(codex:*)" --output-format stream-json --verbose -- "$task" >>"$log" 2>&1
status=$?
echo "exit $status after $(( $(date +%s) - start ))s log $log"
result=
if [ "$have_jq" = true ]; then
  result=$(
    tail -n +"$((run_start_line + 1))" "$log" |
      jq -R 'fromjson? | select(.type == "result") | .result // empty' |
      tail -n 1 |
      jq -r .
  )
fi
if [ -n "$result" ]; then
  printf '%s\n' "$result"
else
  tail -20 "$log"
fi
exit "$status"
