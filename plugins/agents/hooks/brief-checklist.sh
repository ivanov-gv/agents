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
runner_start_pattern="${separator}((${launcher}|${assignment})[[:space:]]+)*${runner_path}([[:space:];&|]|\$)"
if ! grep -Eq "$runner_start_pattern" <<<"$command"; then
  exit 0
fi

skill="$(dirname "$0")/../skills/developer-subagents/SKILL.md"
sections=$(sed -n '/^## Size the step$/,/^## Review by evidence$/{ /^## Review by evidence$/d; p; }' "$skill")
context="Developer run starting: check the brief against these rules; if it breaks one, stop the run and fix the brief.
$sections"
jq -n --arg context "$context" '{hookSpecificOutput: {hookEventName: "PreToolUse", additionalContext: $context}}'
