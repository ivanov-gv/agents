#!/usr/bin/env bash
set -euo pipefail

# This runs on every Bash call; missing jq must not make every call an error.
command -v jq >/dev/null || exit 0
command=$(jq -r '.tool_input.command // ""')

# shortcut: line-based and not quote-aware, so heredoc/message lines starting with a runner path also fire; acceptable because this only adds context.
separator='(^|[;&|])[[:space:]]*'
assignment="[[:alpha:]_][[:alnum:]_]*=('[^']*'|\"[^\"]*\"|[^[:space:];&|]*)"
launcher='(env|nohup|time|exec|bash|sh)([[:space:]]+-[^n[:space:]][^[:space:]]*)*'
runner_path="[\"']?([^[:space:];&|\"']*/)?run-(junie|opencode|agy|claude)\.sh[\"']?"
runner_command_prefix="${separator}((${launcher}|${assignment})[[:space:]]+)*${runner_path}"
runner_start_pattern="(${runner_command_prefix})([[:space:];&|]|\$)"
runner_background_pattern='^[^;&|]*&([[:space:]]|$|\)|;)'
runner_detected=false
while IFS= read -r command_line; do
  if [[ ! "$command_line" =~ $runner_start_pattern ]]; then continue; fi
  runner_detected=true
  runner_command=${BASH_REMATCH[1]}
  runner_arguments=${command_line#*"$runner_command"}
  normalized_arguments=$(printf '%s\n' "$runner_arguments" | sed -E \
    -e "s/'[^']*'|\"[^\"]*\"//g" \
    -e 's/&&|[[:digit:]]+>&[[:digit:]]+|>&[[:digit:]]+|&>//g')
  if grep -Eq "$runner_background_pattern" <<<"$normalized_arguments"; then
    printf 'Do not background a developer runner with &: use the harness background mode for exit notification.\n' >&2
    exit 2
  fi
done <<<"$command"
[ "$runner_detected" = true ] || exit 0

sections=$(bash "$(dirname "$0")/step-limits.sh")
context="Developer run starting: check the brief against these rules; if it breaks one, stop the run and fix the brief.
$sections"
jq -n --arg context "$context" '{hookSpecificOutput: {hookEventName: "PreToolUse", additionalContext: $context}}'
