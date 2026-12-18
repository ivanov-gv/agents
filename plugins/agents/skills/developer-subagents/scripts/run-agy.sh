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
log_dir=${AGENTS_LOG_DIR:-$HOME/.agents/logs}
model=${MODEL:-gemini-4-carbon-medium}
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

if ! worktree_root=$(git rev-parse --show-toplevel 2>/dev/null); then
  echo "run-agy.sh needs a git worktree: $worktree" >&2
  exit 1
fi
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

plugin_version=unknown
if [ -f "$plugin_manifest" ]; then
  plugin_version=$(node -e 'const fs = require("node:fs"); const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); process.stdout.write(manifest.version ?? "unknown");' "$plugin_manifest" 2>/dev/null) || plugin_version=unknown
  [ -n "$plugin_version" ] || plugin_version=unknown
fi
printf 'model: %s\nplugin version: %s\nauthor: %s\n' "$model" "$plugin_version" "${GIT_AUTHOR_NAME:-unset}" > "$log" || exit 1

agy usage | grep Gemini | sed "s/^/before: /"
start=$(date +%s)
agy --print "$task" --model "$model" --mode auto --sandbox \
  --print-timeout 0 --output-format stream-json "$@" >>"$log" 2>&1
status=$?
seconds=$(( $(date +%s) - start ))
agy usage | grep Gemini | sed "s/^/after: /"
conversation=$(grep -o '"conversation_id":"[^"]*"' "$log" | tail -n 1 | cut -d'"' -f4)
echo "exit $status after ${seconds}s conversation ${conversation:-unknown} log $log"
tail -c 3000 "$log"
exit "$status"
