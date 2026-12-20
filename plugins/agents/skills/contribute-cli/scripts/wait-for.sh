#!/usr/bin/env bash

timeoutMinutes=30
registry=
waitInterval=${WAIT_FOR_INTERVAL:-60}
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
if [[ ! "$waitInterval" =~ ^[0-9]+$ ]]; then
  printf '%s\n' 'WAIT_FOR_INTERVAL must be a non-negative integer' >&2
  exit 2
fi
waitInterval=$((10#$waitInterval))
if [[ -n "${WAIT_FOR_TIMEOUT_SECONDS:-}" ]]; then
  if [[ ! "$WAIT_FOR_TIMEOUT_SECONDS" =~ ^[0-9]{1,9}$ ]]; then
    printf '%s\n' 'WAIT_FOR_TIMEOUT_SECONDS must be a non-negative integer' >&2
    exit 2
  fi
  timeoutSeconds=$((10#$WAIT_FOR_TIMEOUT_SECONDS))
else
  timeoutSeconds=$((timeoutMinutes * 60))
fi
failureCount=0
failureSince=
firstFailureMessage=
failureSource=
failureReported=false
stderrFile=$(mktemp) || exit 1
trap 'rm -f -- "$stderrFile"' EXIT

timeoutIfExpired() {
  local elapsedSeconds
  elapsedSeconds=$((SECONDS - startTime))
  if (( elapsedSeconds >= timeoutSeconds )); then
    if [[ -n "${WAIT_FOR_TIMEOUT_SECONDS:-}" ]]; then
      printf 'timed out after %s second(s)\n' "$timeoutSeconds"
    else
      printf 'timed out after %s minute(s)\n' "$timeoutMinutes"
    fi
    exit 2
  fi
}

pauseOrTimeout() {
  local elapsedSeconds remainingSeconds sleepSeconds
  timeoutIfExpired
  elapsedSeconds=$((SECONDS - startTime))
  remainingSeconds=$((timeoutSeconds - elapsedSeconds))
  sleepSeconds=$waitInterval
  if (( remainingSeconds < sleepSeconds )); then
    sleepSeconds=$remainingSeconds
  fi
  if (( sleepSeconds > 0 )); then
    sleep "$sleepSeconds" || exit 1
  fi
}

recordFailure() {
  local source=$1 errorLine=$2
  if [[ -z "$errorLine" ]]; then
    errorLine="$source command failed without stderr"
  fi
  if [[ "$source" == gh && -n "${GH_TOKEN:-}" ]]; then
    errorLine=${errorLine//"$GH_TOKEN"/[REDACTED]}
  fi
  if (( failureCount == 0 )); then
    failureSince=$(date -u +%Y-%m-%dT%H:%M:%SZ)
    firstFailureMessage=$errorLine
    failureSource=$source
  fi
  failureCount=$((failureCount + 1))
  if (( failureCount >= 3 )) && [[ "$failureReported" == false ]]; then
    printf 'wait-for: %s failing since %s: %s\n' "$failureSource" "$failureSince" "$firstFailureMessage"
    failureReported=true
  fi
}

clearFailure() {
  if [[ "$failureReported" == true ]]; then
    printf 'wait-for: %s recovered\n' "$failureSource"
  fi
  failureCount=0
  failureSince=
  firstFailureMessage=
  failureSource=
  failureReported=false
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
  startTime=$SECONDS
  while true; do
    timeoutIfExpired
    if npm view "${npmArguments[@]}" >/dev/null 2>"$stderrFile"; then
      clearFailure
      exit 0
    fi
    IFS= read -r errorLine < "$stderrFile" || :
    recordFailure npm "$errorLine"
    timeoutIfExpired
    pauseOrTimeout
  done
else
  printf '%s\n' 'usage: wait-for.sh npm <package> <version> [--registry <url>] [--timeout <minutes>]' >&2
  exit 2
fi
