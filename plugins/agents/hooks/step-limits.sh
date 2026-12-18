#!/usr/bin/env bash
set -euo pipefail

skill="$(dirname "$0")/../skills/developer-subagents/SKILL.md"
sed -n '/^## Size the step$/,/^## Review by evidence$/{ /^## Review by evidence$/d; p; }' "$skill"