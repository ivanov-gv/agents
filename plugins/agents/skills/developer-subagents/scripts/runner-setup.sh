#!/bin/sh

# Contract: callers set script_dir and task; these functions set selected_skills and plugin_version.
# The author file should set only GIT_* variables; all variables it sets are exported to the developer.

mark_developer_run() {
  if ! AGENTS_DEVELOPER_WORKTREE=$(git rev-parse --show-toplevel 2>/dev/null); then
    echo "Cannot locate developer worktree in $PWD" >&2
    return 1
  fi
  export AGENTS_DEVELOPER_WORKTREE
  if ! developer_run_marker=$(git -C "$AGENTS_DEVELOPER_WORKTREE" rev-parse --path-format=absolute --git-path agents-developer-run 2>/dev/null); then
    echo "Cannot locate developer-run marker in $AGENTS_DEVELOPER_WORKTREE" >&2
    return 1
  fi
  trap 'unmark_developer_run' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
  if ! printf '%s\n' "$$" > "$developer_run_marker"; then
    echo "Cannot write developer-run marker: $developer_run_marker" >&2
    return 1
  fi
}

unmark_developer_run() {
  [ -r "${developer_run_marker:-}" ] || return 0
  marker_pid=$(cat "$developer_run_marker") || marker_pid=
  if [ "$marker_pid" = "$$" ]; then
    rm -f "$developer_run_marker"
  fi
}

load_commit_identity() {
  if [ "${AGENTS_AUTHOR_ENV+x}" = x ]; then
    author_env=$AGENTS_AUTHOR_ENV
    if [ ! -f "$author_env" ]; then
      echo "AGENTS_AUTHOR_ENV not found: $author_env" >&2
      return 1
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
      return 1
    fi
    set +a
  fi
}

select_rules() {
  rules_file=$1
  # Split SKILLS into names without allowing pathname expansion.
  set -f
  if ! selection_output=$(node "$script_dir/select-rules.mjs" --paths ${RULE_PATHS:-} -- ${SKILLS:-} 2>&1 > "$rules_file"); then
    set +f
    printf '%s\n' "$selection_output" >&2
    return 1
  fi
  set +f
  selected_line=$(printf '%s\n' "$selection_output" | awk '/^select-rules: / {selected_line = $0} END {print selected_line}')
  project_guidelines_line=$(printf '%s\n' "$selection_output" | awk '/^project-guidelines:/ {project_guidelines_line = $0} END {print project_guidelines_line}')
  case "$selected_line" in
    "select-rules: "*) selected_skills=${selected_line#select-rules: } ;;
    *) echo "Could not read selected skills from select-rules output" >&2; return 1 ;;
  esac
  case "$project_guidelines_line" in
    "project-guidelines: "*) project_guidelines=${project_guidelines_line#project-guidelines: } ;;
    "") project_guidelines= ;;
    *) echo "Could not read project guidelines from select-rules output" >&2; return 1 ;;
  esac
  if [ -n "$selected_skills" ]; then
    task="$task
Skills for this step: $selected_skills."
  fi
  if [ -n "$project_guidelines" ]; then
    task="$task
Project guidelines for this step: $project_guidelines. Read them before you change code."
  fi
}

read_plugin_version() {
  plugin_manifest="$script_dir/../../../.claude-plugin/plugin.json"
  plugin_version=unknown
  if [ -f "$plugin_manifest" ]; then
    plugin_version=$(node -e 'const fs = require("node:fs"); const manifest = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); process.stdout.write(manifest.version ?? "unknown");' "$plugin_manifest" 2>/dev/null) || plugin_version=unknown
    [ -n "$plugin_version" ] || plugin_version=unknown
  fi
}