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
script_dir=$(cd "$(dirname "$0")" && pwd) || exit 1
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
if [ "${AGENTS_AUTHOR_ENV+x}" = x ]; then
  author_env=$AGENTS_AUTHOR_ENV
  if [ ! -f "$author_env" ]; then
    echo "AGENTS_AUTHOR_ENV not found: $author_env" >&2
    exit 1
  fi
elif [ -f "$HOME/.agents/author.env" ]; then
  author_env="$HOME/.agents/author.env"
else
  author_env=
fi
if [ -n "$author_env" ]; then
  set -a
  if ! . "$author_env"; then
    set +a
    echo "Cannot source AGENTS_AUTHOR_ENV: $author_env" >&2
    exit 1
  fi
  set +a
fi
# Split SKILLS into names without allowing pathname expansion.
set -f
cd "$worktree" || exit 1
if ! selection_output=$(node "$script_dir/select-rules.mjs" --paths ${RULE_PATHS:-} -- ${SKILLS:-} 2>&1 > "$rules_file"); then
  printf '%s\n' "$selection_output" >&2
  exit 1
fi
set +f
case "$selection_output" in
  "select-rules: "*) selected_skills=${selection_output#select-rules: } ;;
  *) echo "Could not read selected skills from select-rules output" >&2; exit 1 ;;
esac
if [ -n "$selected_skills" ]; then
  task="$task
Skills for this step: $selected_skills."
fi
# The install.sh fallback copies skills without the manifest, so the version is optional.
plugin_version=unknown
if [ -f "$plugin_manifest" ]; then
  plugin_version=$(node -e 'const fs = require("node:fs"); const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); process.stdout.write(manifest.version ?? "unknown");' "$plugin_manifest" 2>/dev/null) || plugin_version=unknown
  [ -n "$plugin_version" ] || plugin_version=unknown
fi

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
  printf 'model: %s\nplugin version: %s\nauthor: %s\n' "$model" "$plugin_version" "${GIT_AUTHOR_NAME:-unset}" >> "$log" || exit 1
else
  set --
  printf 'model: %s\nplugin version: %s\nauthor: %s\n' "$model" "$plugin_version" "${GIT_AUTHOR_NAME:-unset}" > "$log" || exit 1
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
