#!/usr/bin/env bash

scriptDirectory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
timeoutMinutes=30
registry=
arguments=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --timeout|--registry)
      if [[ $# -lt 2 || -z "$2" ]]; then
        printf '%s\n' "missing value for $1" >&2
        exit 2
      fi
      option=$1
      value=$2
      shift 2
      case "$option" in
        --timeout) timeoutMinutes=$value ;;
        --registry) registry=$value ;;
      esac
      ;;
    *)
      arguments+=("$1")
      shift
      ;;
  esac
done
if [[ ! "$timeoutMinutes" =~ ^[0-9]{1,9}$ ]]; then
  printf '%s\n' '--timeout must be a whole number of minutes' >&2
  exit 2
fi
timeoutMinutes=$((10#$timeoutMinutes))
timeoutSeconds=$((timeoutMinutes * 60))
startTime=$SECONDS

timeoutIfExpired() {
  local elapsedSeconds
  elapsedSeconds=$((SECONDS - startTime))
  if (( elapsedSeconds >= timeoutSeconds )); then
    printf 'timed out after %s minute(s)\n' "$timeoutMinutes"
    exit 2
  fi
}

pauseOrTimeout() {
  local elapsedSeconds remainingSeconds sleepSeconds
  timeoutIfExpired
  elapsedSeconds=$((SECONDS - startTime))
  remainingSeconds=$((timeoutSeconds - elapsedSeconds))
  sleepSeconds=60
  if (( remainingSeconds < sleepSeconds )); then
    sleepSeconds=$remainingSeconds
  fi
  sleep "$sleepSeconds" || exit 1
}

if [[ ${#arguments[@]} -eq 3 && "${arguments[0]}" == npm ]]; then
  if [[ -z "${arguments[1]}" || -z "${arguments[2]}" ]]; then
    printf '%s\n' 'usage: wait-for.sh npm <package> <version> [--registry <url>] [--timeout <minutes>]' >&2
    exit 2
  fi
  if [[ -n "$registry" ]]; then
    npmArguments=("${arguments[1]}@${arguments[2]}" version --registry "$registry")
  else
    npmArguments=("${arguments[1]}@${arguments[2]}" version)
  fi
  while true; do
    timeoutIfExpired
    if npm view "${npmArguments[@]}" >/dev/null 2>&1; then
      timeoutIfExpired
      exit 0
    fi
    timeoutIfExpired
    pauseOrTimeout
  done
elif [[ ${#arguments[@]} -eq 3 && "${arguments[0]}" == run ]]; then
  if [[ -n "$registry" || -z "${arguments[1]}" || ! "${arguments[2]}" =~ ^[[:xdigit:]]{7,64}$ ]]; then
    printf '%s\n' 'usage: wait-for.sh run <workflow file or name> <commit sha> [--timeout <minutes>]' >&2
    exit 2
  fi
  if ! . "$scriptDirectory/gh-app.sh"; then
    exit 1
  fi
  while true; do
    timeoutIfExpired
    if runInfo=$(gh run list --workflow "${arguments[1]}" --commit "${arguments[2]}" --repo "$REPO" \
      --json status,conclusion,url --limit 1 \
      --jq '.[0] | select(. != null) | "\(.status)\t\(.conclusion // "")\t\(.url // "")"' 2>/dev/null); then
      timeoutIfExpired
      IFS=$'\t' read -r runStatus conclusion runUrl <<< "$runInfo"
      if [[ "$runStatus" == completed ]]; then
        printf 'workflow conclusion=%s url=%s\n' "${conclusion:-unknown}" "${runUrl:-unknown}"
        if [[ "$conclusion" == success ]]; then
          exit 0
        fi
        exit 1
      fi
    fi
    timeoutIfExpired
    pauseOrTimeout
  done
else
  printf '%s\n' 'usage: wait-for.sh npm <package> <version> [--registry <url>] [--timeout <minutes>] | run <workflow file or name> <commit sha> [--timeout <minutes>]' >&2
  exit 2
fi
