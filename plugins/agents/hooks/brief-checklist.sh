#!/usr/bin/env bash
set -euo pipefail

command=$(jq -r '.tool_input.command // ""')
if ! printf '%s\n' "$command" | grep -Eq '(^|[;&|])[[:space:]]*([[:alpha:]_][[:alnum:]_]*=[^[:space:];&|]*[[:space:]]+)*(bash[[:space:]]+|sh[[:space:]]+)?([^[:space:];&|]*/)?run-(junie|opencode|agy)\.sh([[:space:];&|]|$)'; then
  exit 0
fi

skill="$(dirname "$0")/../skills/developer-subagents/SKILL.md"
sections=$(sed -n '/^## Size the step$/,/^## Review by evidence$/{ /^## Review by evidence$/d; p; }' "$skill")
context="Developer run starting: check the brief against these rules; if it breaks one, stop the run and fix the brief.
$sections"
jq -n --arg context "$context" '{hookSpecificOutput: {hookEventName: "PreToolUse", additionalContext: $context}}'
