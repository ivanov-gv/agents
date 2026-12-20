#!/bin/sh
# Linux only. hard-stop.sh <worktree> <HH:MM deadline>: wait for a new commit, the developer's exit, or the deadline.
set -u

sleep_pid=
stop_hard_stop() {
  if [ -n "$sleep_pid" ]; then
    kill -TERM "$sleep_pid" 2>/dev/null || :
    wait "$sleep_pid" 2>/dev/null || :
  fi
  exit 0
}
trap 'stop_hard_stop' HUP INT TERM

wait_interval() {
  sleep "$1" &
  sleep_pid=$!
  wait "$sleep_pid"
  sleep_status=$?
  sleep_pid=
  return "$sleep_status"
}

usage() {
  printf 'Usage: %s <worktree> <HH:MM deadline> | --stop-now <worktree>\n' "$0" >&2
}

stop_now=false
if [ "${1:-}" = --stop-now ]; then
  if [ "$#" -ne 2 ]; then usage; exit 2; fi
  stop_now=true
  worktree=$2
else
  if [ "$#" -ne 2 ]; then usage; exit 2; fi
  worktree=$1
  deadline_text=$2
fi
runner_started=false
if [ "${AGENTS_RUNNER_HARD_STOP:-}" = 1 ]; then runner_started=true; fi

if ! command -v pgrep >/dev/null 2>&1; then
  printf 'hard-stop: pgrep missing\n' >&2
  exit 2
fi
if [ ! -d /proc ]; then
  printf 'hard-stop: /proc missing\n' >&2
  exit 2
fi
if ! ps -o pid= --ppid "$$" >/dev/null 2>&1; then
  printf 'hard-stop: GNU ps --ppid missing\n' >&2
  exit 2
fi
if [ "$stop_now" != true ]; then
  if ! date -d now +%s >/dev/null 2>&1; then
    printf 'hard-stop: GNU date -d missing\n' >&2
    exit 2
  fi
  if ! deadline=$(date -d "$deadline_text" +%s); then
    printf 'hard-stop: invalid deadline: %s\n' "$2" >&2
    exit 2
  fi
  if [ "$deadline" -lt "$(date +%s)" ]; then deadline=$(date -d "$deadline_text tomorrow" +%s); fi
fi
worktree_argument=$worktree
if ! worktree=$(cd "$worktree_argument" 2>/dev/null && pwd -P); then
  printf 'hard-stop: not a worktree directory: %s\n' "$worktree_argument" >&2
  exit 1
fi

developer_pattern='^([^ ]*/)?junie-app/bin/junie --skip-update-check|^([^ ]*/)?opencode run|^([^ ]*/)?agy --print|^([^ ]*/)?claude -p'

protected_pids() {
  current_pid=$$
  while [ -n "$current_pid" ] && [ "$current_pid" -gt 1 ]; do
    printf '%s\n' "$current_pid"
    current_pid=$(ps -o ppid= -p "$current_pid" | tr -d ' ')
  done
}

developer_pids() {
  protected=$(protected_pids | tr '\n' ' ')
  if candidate_pids=$(pgrep -f "$developer_pattern" 2>/dev/null); then
    :
  else
    pgrep_status=$?
    if [ "$pgrep_status" -eq 1 ]; then return 0; fi
    printf 'hard-stop: pgrep failed (exit %s)\n' "$pgrep_status" >&2
    return 2
  fi
  for candidate_pid in $candidate_pids; do
    case " $protected " in *" $candidate_pid "*) continue;; esac
    process_worktree=$(readlink "/proc/$candidate_pid/cwd" 2>/dev/null) || continue
    if [ "$process_worktree" = "$worktree" ]; then printf '%s\n' "$candidate_pid"; fi
  done
}

worktree_process_pids() {
  protected=$(protected_pids | tr '\n' ' ')
  process_pids=$(developer_pids) || return $?
  pending_pids=$process_pids
  while [ -n "$pending_pids" ]; do
    next_pending_pids=
    for parent_pid in $pending_pids; do
      for child_pid in $(ps -o pid= --ppid "$parent_pid"); do
        case " $protected " in *" $child_pid "*) continue;; esac
        case " $process_pids " in *" $child_pid "*) continue;; esac
        process_pids="$process_pids $child_pid"
        next_pending_pids="$next_pending_pids $child_pid"
      done
    done
    pending_pids=$next_pending_pids
  done
  printf '%s\n' $process_pids
}

process_is_alive() {
  process_state=$(ps -o stat= -p "$1" 2>/dev/null) || return 1
  case "$process_state" in ''|Z*) return 1;; esac
}

process_is_alive_in_worktree() {
  process_is_alive "$1" || return 1
  process_worktree=$(readlink "/proc/$1/cwd" 2>/dev/null) || return 1
  [ "$process_worktree" = "$worktree" ]
}

pids_alive_in_worktree() {
  for process_pid in $1; do
    if process_is_alive_in_worktree "$process_pid"; then printf '%s\n' "$process_pid"; fi
  done
}

stop_worktree_processes() {
  process_pids=$(worktree_process_pids) || return $?
  for process_pid in $process_pids; do kill -TERM "$process_pid" 2>/dev/null || :; done
  remaining_pids=$process_pids
  attempt=0
  while [ "$attempt" -lt 50 ]; do
    remaining_pids=$(pids_alive_in_worktree "$process_pids")
    [ -n "$remaining_pids" ] || break
    sleep 0.1
    attempt=$((attempt + 1))
  done
  remaining_pids=$(pids_alive_in_worktree "$process_pids")
  for process_pid in $remaining_pids; do kill -KILL "$process_pid" 2>/dev/null || :; done
  attempt=0
  while [ "$attempt" -lt 10 ]; do
    remaining_pids=$(pids_alive_in_worktree "$process_pids")
    [ -n "$remaining_pids" ] || break
    sleep 0.1
    attempt=$((attempt + 1))
  done
  stopped_process_count=0
  for process_pid in $process_pids; do
    if ! process_is_alive "$process_pid"; then stopped_process_count=$((stopped_process_count + 1)); fi
  done
  printf '%s' "$stopped_process_count"
}

if [ "$stop_now" = true ]; then
  if ! stopped_process_count=$(stop_worktree_processes); then exit 2; fi
  printf 'hard stop now; stopped %s processes\n' "$stopped_process_count"
  exit 0
fi

cd "$worktree" || exit 1
base=$(git rev-parse HEAD) || exit 1
wait_interval 30 || exit $?
developer_has_exited=false
while :; do
  if [ "$(date +%s)" -ge "$deadline" ]; then break; fi
  if [ "$runner_started" != true ] && [ "$(git rev-parse HEAD)" != "$base" ]; then break; fi
  if ! current_developer_pids=$(developer_pids); then exit 2; fi
  if [ -z "$current_developer_pids" ]; then developer_has_exited=true; break; fi
  wait_interval 15 || exit $?
done
head_changed=false
if [ "$(git rev-parse HEAD)" != "$base" ]; then head_changed=true; fi
if [ "$head_changed" = true ] && { [ "$runner_started" != true ] || [ "$developer_has_exited" = true ]; }; then
  echo "committed: $(git log --oneline -1)"
elif [ "$developer_has_exited" = true ]; then
  echo 'developer exited without commit'
else
  if ! stopped_process_count=$(stop_worktree_processes); then exit 2; fi
  echo "hard stop at $(date +%T); stopped $stopped_process_count processes; $(git status --short | wc -l) changed files"
fi