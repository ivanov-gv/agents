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
log_dir=${AGENTS_LOG_DIR:-$HOME/.agents/logs}
model=junie-lite
plugin_manifest="$script_dir/../../../.claude-plugin/plugin.json"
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
plugin_version=unknown
if [ -f "$plugin_manifest" ]; then
  plugin_version=$(node -e 'const fs = require("node:fs"); const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); process.stdout.write(manifest.version ?? "unknown");' "$plugin_manifest" 2>/dev/null) || plugin_version=unknown
  [ -n "$plugin_version" ] || plugin_version=unknown
fi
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
# Use the guidelines file: it merges with project rules and avoids Junie's long-prompt crash.
junie --skip-update-check --model "$model" --ide-guidelines "$rules_file" \
  --project "$PWD" "$@" --task "$task" >>"$log" 2>&1
status=$?
echo "exit $status after $(( $(date +%s) - start ))s log $log"
tail -60 "$log"
exit "$status"
