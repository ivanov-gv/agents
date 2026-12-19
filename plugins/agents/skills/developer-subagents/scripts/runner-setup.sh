#!/bin/sh

# Contract: callers set script_dir and task; these functions set selected_skills and plugin_version.
# The author file should set only GIT_* variables; all variables it sets are exported to the developer.

case "${COMMIT_MESSAGE_FILE:-}" in
  ''|/*) ;;
  *) COMMIT_MESSAGE_FILE="$PWD/$COMMIT_MESSAGE_FILE" ;;
esac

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
  stop_hard_stop
  [ -r "${developer_run_marker:-}" ] || return 0
  marker_pid=$(cat "$developer_run_marker") || marker_pid=
  if [ "$marker_pid" = "$$" ]; then
    rm -f "$developer_run_marker"
  fi
}

start_hard_stop() {
  runner_limit_minutes=${RUN_LIMIT_MINUTES:-60}
  case "$runner_limit_minutes" in
    ''|*[!0-9]*) echo "Invalid RUN_LIMIT_MINUTES: $runner_limit_minutes" >&2; return 2 ;;
    *[1-9]*) ;;
    *) return 0 ;;
  esac
  if ! runner_deadline=$(date -d "+$runner_limit_minutes minutes" '+%Y-%m-%d %H:%M:%S'); then
    echo "WARNING: cannot calculate hard-stop deadline for RUN_LIMIT_MINUTES=$runner_limit_minutes; continuing without watchdog" >&2
    return 0
  fi
  AGENTS_RUNNER_HARD_STOP=1 "$script_dir/hard-stop.sh" "$1" "$runner_deadline" >>"$2" 2>&1 &
  runner_hard_stop_pid=$!
}

stop_hard_stop() {
  [ -n "${runner_hard_stop_pid:-}" ] || return 0
  kill -TERM "$runner_hard_stop_pid" 2>/dev/null || :
  wait "$runner_hard_stop_pid" 2>/dev/null || :
  runner_hard_stop_pid=
}

record_commit_base() {
  runner_base_commit=
  [ -n "${COMMIT_MESSAGE_FILE:-}" ] || return 0
  if [ ! -r "$COMMIT_MESSAGE_FILE" ]; then
    echo "COMMIT_MESSAGE_FILE is not readable: $COMMIT_MESSAGE_FILE" >&2
    return 1
  fi
  if ! runner_base_commit=$(git rev-parse --verify HEAD 2>/dev/null); then
    echo 'Cannot record HEAD before developer run' >&2
    return 1
  fi
}

check_commit_messages() {
  [ -n "${COMMIT_MESSAGE_FILE:-}" ] || return 0
  base_commit=$1
  expected_message=$(cat "$COMMIT_MESSAGE_FILE") || return 1
  expected_subject=$(printf '%s\n' "$expected_message" | sed -n '1p') || return 1
  expected_body=
  if [ "$expected_message" != "$expected_subject" ]; then
    expected_body=${expected_message#"$expected_subject"}
    expected_body=${expected_body#?}
  fi
  expected_body=$(printf '%s\n' "$expected_body" | git stripspace) || return 1
  new_commit_count=$(git rev-list --count "$base_commit..HEAD") || return 1
  new_commit_messages=$(git log --reverse --format='%H%x1f%B%x1e' "$base_commit..HEAD") || return 1
  record_separator=$(printf '\036')
  field_separator=$(printf '\037')
  while [ -n "$new_commit_messages" ]; do
    new_commit_record=${new_commit_messages%%"$record_separator"*}
    new_commit_messages=${new_commit_messages#*"$record_separator"}
    new_commit_messages=${new_commit_messages#?}
    new_commit=${new_commit_record%%"$field_separator"*}
    actual_message=${new_commit_record#*"$field_separator"}
    actual_subject=$(printf '%s\n' "$actual_message" | sed -n '1p') || return 1
    actual_body=
    if [ "$actual_message" != "$actual_subject" ]; then
      actual_body=${actual_message#"$actual_subject"}
      actual_body=${actual_body#?}
    fi
    actual_body=$(printf '%s\n' "$actual_body" | git stripspace) || return 1
    difference=
    if [ "$actual_subject" != "$expected_subject" ]; then difference='subject differs'; fi
    if [ "$actual_body" != "$expected_body" ]; then
      if [ -n "$difference" ]; then difference="$difference; body differs"; else difference='body differs'; fi
    fi
    [ -n "$difference" ] || continue
    can_amend=false
    if [ "${FIX_COMMIT_MESSAGE:-}" = 1 ] && [ "$new_commit_count" -eq 1 ]; then
      if git diff --cached --quiet "$new_commit" --; then
        can_amend=true
      else
        difference="$difference; staged changes prevent amendment"
      fi
    fi
    printf 'COMMIT-MESSAGE: %s: %s\n' "$new_commit" "$difference"
    if [ "$can_amend" = true ]; then
      if ! git commit --allow-empty --amend --file "$COMMIT_MESSAGE_FILE"; then
        echo "Failed to amend commit message for $new_commit" >&2
        return 1
      fi
    elif [ "${FIX_COMMIT_MESSAGE:-}" = 1 ] && [ "$new_commit_count" -eq 1 ]; then
      return 1
    fi
  done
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