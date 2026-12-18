#!/bin/sh
# hard-stop.sh <worktree> <HH:MM deadline>: wait for a new commit, the developer's exit, or the deadline.
set -u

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
  if ! deadline=$(date -d "$2" +%s); then
    printf 'hard-stop: invalid deadline: %s\n' "$2" >&2
    exit 2
  fi
  if [ "$deadline" -lt "$(date +%s)" ]; then deadline=$(date -d "$2 tomorrow" +%s); fi
fi
if ! worktree=$(cd "$worktree" && pwd -P); then
  printf 'hard-stop: not a worktree directory: %s\n' "$worktree" >&2
  exit 1
fi

developer_pattern='junie-app/bin/junie --skip-update-check|opencode run|^([^ ]*/)?agy --print|claude -p'

protected_pids() {
  current_pid=$$
  while [ -n "$current_pid" ] && [ "$current_pid" -gt 1 ]; do
    printf '%s\n' "$current_pid"
    current_pid=$(ps -o ppid= -p "$current_pid" | tr -d ' ')
  done
}

developer_pids() {
  protected=$(protected_pids | tr '\n' ' ')
  for candidate_pid in $(pgrep -f "$developer_pattern" 2>/dev/null || true); do
    case " $protected " in *" $candidate_pid "*) continue;; esac
    process_worktree=$(readlink "/proc/$candidate_pid/cwd" 2>/dev/null) || continue
    if [ "$process_worktree" = "$worktree" ]; then printf '%s\n' "$candidate_pid"; fi
  done
}

worktree_process_pids() {
  protected=$(protected_pids | tr '\n' ' ')
  process_pids=$(developer_pids)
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

stop_worktree_processes() {
  process_pids=$(worktree_process_pids)
  for process_pid in $process_pids; do kill "$process_pid" 2>/dev/null || :; done
  set -- $process_pids
  printf '%s' "$#"
}

if [ "$stop_now" = true ]; then
  stopped_process_count=$(stop_worktree_processes)
  printf 'hard stop now; stopped %s processes\n' "$stopped_process_count"
  exit 0
fi

cd "$worktree" || exit 1
base=$(git rev-parse HEAD) || exit 1
sleep 30  # the developer may still be starting
until [ "$(date +%s)" -ge "$deadline" ] || [ "$(git rev-parse HEAD)" != "$base" ] || [ -z "$(developer_pids)" ]; do sleep 15; done
if [ "$(git rev-parse HEAD)" != "$base" ]; then
  echo "committed: $(git log --oneline -1)"
elif [ -z "$(developer_pids)" ]; then
  echo 'developer exited without commit'
else
  stopped_process_count=$(stop_worktree_processes)
  echo "hard stop at $(date +%T); stopped $stopped_process_count processes; $(git status --short | wc -l) changed files"
fi