#!/usr/bin/env bash

scriptDirectory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
if ! . "$scriptDirectory/gh-app.sh"; then
  exit 1
fi

requiredCheck=${WATCH_CHECK:-CI gate}
watchInterval=${WATCH_INTERVAL:-60}
pullRequests=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --check)
      if [[ $# -lt 2 || -z "$2" ]]; then
        printf '%s\n' 'usage: watch-prs.sh [--check <name>] <pr>...' >&2
        exit 2
      fi
      requiredCheck=$2
      shift 2
      ;;
    --)
      shift
      while [[ $# -gt 0 ]]; do
        if [[ ! "$1" =~ ^[1-9][0-9]*$ ]]; then
          printf '%s\n' "PR number must be a positive integer: $1" >&2
          exit 2
        fi
        pullRequests+=("$1")
        shift
      done
      break
      ;;
    -*)
      printf '%s\n' "unknown option: $1" >&2
      exit 2
      ;;
    *)
      if [[ ! "$1" =~ ^[1-9][0-9]*$ ]]; then
        printf '%s\n' "PR number must be a positive integer: $1" >&2
        exit 2
      fi
      pullRequests+=("$1")
      shift
      ;;
  esac
done
if [[ ${#pullRequests[@]} -eq 0 ]]; then
  printf '%s\n' 'usage: watch-prs.sh [--check <name>] <pr>...' >&2
  exit 2
fi
if [[ ! "$watchInterval" =~ ^[0-9]+$ ]]; then
  printf '%s\n' 'WATCH_INTERVAL must be a non-negative integer' >&2
  exit 2
fi
watchInterval=$((10#$watchInterval))
export WATCH_CHECK=$requiredCheck

declare -A lastSummaryForPr=()
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
while true; do
  allClosed=true
  allEventsSucceeded=true
  roundEvents=
  roundEnd=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  for pullRequest in "${pullRequests[@]}"; do
    if ! pullRequestInfo=$(gh pr view "$pullRequest" --repo "$REPO" \
      --json state,headRefOid,reviewDecision,mergeStateStatus \
      --jq '"\(.state)\t\((.headRefOid // "none")[0:8])\t\(.reviewDecision // "none")\t\(.mergeStateStatus // "none")"' 2>/dev/null); then
      allClosed=false
    else
      IFS=$'\t' read -r state headSha reviewDecision mergeState <<< "$pullRequestInfo"
      case "$state" in
        OPEN) allClosed=false ;;
        CLOSED|MERGED) ;;
        *) allClosed=false ;;
      esac

      checkInfo=$(gh pr checks "$pullRequest" --repo "$REPO" \
        --json name,bucket \
        --jq '([.[] | select(.name == env.WATCH_CHECK)] | first | .bucket // "none") as $required | [.[] | select(.bucket == "fail") | .name] | "\($required)\t\(join(", "))"' 2>/dev/null)
      checkCommandStatus=$?
      if [[ -z "$state" || ( "$checkCommandStatus" -ne 0 && -z "$checkInfo" ) ]]; then
        allClosed=false
      else
        IFS=$'\t' read -r checkStatus failedJobs <<< "$checkInfo"
        if [[ -z "$checkStatus" ]]; then
          allClosed=false
        else
          summary="PR #$pullRequest state=$state head=${headSha:-none} review=${reviewDecision:-none} merge=${mergeState:-none} check=$checkStatus"
          if [[ -n "$failedJobs" ]]; then
            summary+=" failed=[$failedJobs]"
          fi
          if [[ "${lastSummaryForPr[$pullRequest]:-}" != "$summary" ]]; then
            printf '%s\n' "$summary"
            lastSummaryForPr[$pullRequest]=$summary
          fi
        fi
      fi
    fi

    if comments=$(WATCH_PR="$pullRequest" WATCH_SINCE="$since" gh api --paginate "repos/$REPO/issues/$pullRequest/comments?since=$since" \
      --jq '.[] | select(.created_at != null and .created_at > env.WATCH_SINCE) | "PR #\(env.WATCH_PR) comment by \(.user.login // "unknown"): \((.body // "" | split("\n")[0] | gsub("[\r\t]"; " ")))"' 2>/dev/null); then
      if [[ -n "$comments" ]]; then
        roundEvents+="$comments"$'\n'
      fi
    else
      allEventsSucceeded=false
    fi
    if reviews=$(WATCH_PR="$pullRequest" WATCH_SINCE="$since" gh api --paginate "repos/$REPO/pulls/$pullRequest/reviews" \
      --jq '.[] | select(.submitted_at != null and .submitted_at > env.WATCH_SINCE) | "PR #\(env.WATCH_PR) review \(.state) by \(.user.login // "unknown"): \((.body // "" | split("\n")[0] | gsub("[\r\t]"; " ")))"' 2>/dev/null); then
      if [[ -n "$reviews" ]]; then
        roundEvents+="$reviews"$'\n'
      fi
    else
      allEventsSucceeded=false
    fi
  done

  if [[ "$allEventsSucceeded" == true ]]; then
    if [[ -n "$roundEvents" ]]; then
      printf '%s' "$roundEvents"
    fi
    since=$roundEnd
  else
    allClosed=false
  fi
  if [[ "$allClosed" == true ]]; then
    exit 0
  fi
  if (( watchInterval > 0 )); then
    sleep "$watchInterval" || :
  fi
done
