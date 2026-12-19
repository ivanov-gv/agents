#!/usr/bin/env bash

scriptDirectory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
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
if (( ${#pullRequests[@]} > 30 )); then
  printf '%s\n' 'watch-prs: at most 30 PRs may be watched' >&2
  exit 2
fi
if [[ ! "$watchInterval" =~ ^[0-9]+$ ]]; then
  printf '%s\n' 'WATCH_INTERVAL must be a non-negative integer' >&2
  exit 2
fi
watchInterval=$((10#$watchInterval))
if ! . "$scriptDirectory/gh-app.sh"; then
  exit 1
fi
ghStderrFile=$(mktemp) || exit 1
trap 'rm -f -- "$ghStderrFile"' EXIT
export WATCH_CHECK=$requiredCheck

declare -A lastSummaryForPr=()
declare -A commentsSeededForPr=()
declare -A reviewsSeededForPr=()
declare -A seenCommentIdsForPr=()
declare -A seenReviewIdsForPr=()
# shortcut: stop at 10,000 remembered event IDs per run; raise the cap for busier long-lived watches.
maxRememberedEventIds=10000
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
ghBotLogin=
consecutiveFailedRounds=0
failureSince=
firstFailureMessage=
failureReported=false

recordGhFailure() {
  local errorLine=
  roundGhSucceeded=false
  allClosed=false
  IFS= read -r errorLine < "$ghStderrFile" || :
  if [[ -n "$errorLine" && -z "$roundFirstGhError" ]]; then
    if [[ -n "${GH_TOKEN:-}" ]]; then
      errorLine=${errorLine//"$GH_TOKEN"/[REDACTED]}
    fi
    roundFirstGhError=$errorLine
  fi
}

rememberEventId() {
  local eventIdsName=$1 eventKey=$2
  local -n eventIds=$eventIdsName
  if [[ -n "${eventIds[$eventKey]:-}" ]]; then
    return 1
  fi
  if (( ${#seenCommentIdsForPr[@]} + ${#seenReviewIdsForPr[@]} >= maxRememberedEventIds )); then
    printf '%s\n' 'watch-prs: remembered event ID limit reached' >&2
    exit 2
  fi
  eventIds[$eventKey]=1
}

rememberCommentIds() {
  local pullRequest=$1 eventLines=$2 eventId eventLine eventKey
  while IFS=$'\t' read -r eventId eventLine; do
    [[ -n "$eventId" && -n "$eventLine" ]] || continue
    eventKey="$pullRequest:$eventId"
    if [[ -z "${commentsSeededForPr[$pullRequest]:-}" ]]; then
      rememberEventId seenCommentIdsForPr "$eventKey" || :
    elif rememberEventId seenCommentIdsForPr "$eventKey"; then
      roundEvents+="$eventLine"$'\n'
    fi
  done <<< "$eventLines"
  commentsSeededForPr[$pullRequest]=1
}

rememberReviewIds() {
  local pullRequest=$1 eventLines=$2 eventId eventLine eventKey
  while IFS=$'\t' read -r eventId eventLine; do
    [[ -n "$eventId" && -n "$eventLine" ]] || continue
    eventKey="$pullRequest:$eventId"
    if [[ -z "${reviewsSeededForPr[$pullRequest]:-}" ]]; then
      rememberEventId seenReviewIdsForPr "$eventKey" || :
    elif rememberEventId seenReviewIdsForPr "$eventKey"; then
      roundEvents+="$eventLine"$'\n'
    fi
  done <<< "$eventLines"
  reviewsSeededForPr[$pullRequest]=1
}

while true; do
  allClosed=true
  roundGhSucceeded=true
  roundFirstGhError=
  roundEvents=
  roundEnd=$(date -u +%Y-%m-%dT%H:%M:%SZ)
  if [[ -z "$ghBotLogin" ]]; then
    if ghBotLogin=$(gh api graphql -f 'query=query { viewer { login } }' --jq '.data.viewer.login' 2>"$ghStderrFile") && [[ -n "$ghBotLogin" ]]; then
      export WATCH_BOT_LOGIN=$ghBotLogin
    else
      recordGhFailure
    fi
  fi

  for pullRequest in "${pullRequests[@]}"; do
    if pullRequestInfo=$(gh pr view "$pullRequest" --repo "$REPO" \
      --json state,headRefOid,reviewDecision,mergeStateStatus \
      --jq '"\(.state)\t\((.headRefOid // "none")[0:8])\t\(.reviewDecision // "none")\t\(.mergeStateStatus // "none")"' 2>"$ghStderrFile"); then
      IFS=$'\t' read -r state headSha reviewDecision mergeState <<< "$pullRequestInfo"
      if [[ -z "$state" ]]; then
        roundFirstGhError='gh pr view returned no PR state'
        recordGhFailure
      else
        case "$state" in
          OPEN) allClosed=false ;;
          CLOSED|MERGED) ;;
          *) allClosed=false ;;
        esac

        checkInfo=$(gh pr checks "$pullRequest" --repo "$REPO" \
          --json name,bucket \
          --jq '([.[] | select(.name == env.WATCH_CHECK)] | first | .bucket // "none") as $required | [.[] | select(.bucket == "fail") | .name] | "\($required)\t\(join(", "))"' 2>"$ghStderrFile")
        checkCommandStatus=$?
        if [[ -z "$checkInfo" ]]; then
          if (( checkCommandStatus != 0 )); then
            IFS= read -r checkError < "$ghStderrFile" || :
            if [[ "${checkError,,}" == *'no checks reported'* ]]; then
              checkInfo=$'none\t'
            else
              recordGhFailure
            fi
          else
            checkInfo=$'none\t'
          fi
        fi
        if [[ -n "$checkInfo" ]]; then
          IFS=$'\t' read -r checkStatus failedJobs <<< "$checkInfo"
          if [[ -z "$checkStatus" ]]; then
            recordGhFailure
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
    else
      recordGhFailure
    fi

    if [[ -n "$ghBotLogin" ]]; then
      if comments=$(WATCH_PR="$pullRequest" WATCH_BOT_LOGIN="$ghBotLogin" gh api --paginate "repos/$REPO/issues/$pullRequest/comments?since=$since" \
        --jq '.[] | select(.id != null and .created_at != null) | select(.user.login != env.WATCH_BOT_LOGIN) | "\(.id)\tPR #\(env.WATCH_PR) comment by \(.user.login // "unknown"): \((.body // "" | split("\n")[0] | gsub("[\r\t]"; " ")))"' 2>"$ghStderrFile"); then
        rememberCommentIds "$pullRequest" "$comments"
      else
        recordGhFailure
      fi
      if reviews=$(WATCH_PR="$pullRequest" WATCH_BOT_LOGIN="$ghBotLogin" gh api "repos/$REPO/pulls/$pullRequest/reviews?per_page=100" \
        --jq '.[] | select(.id != null and .submitted_at != null) | select(.user.login != env.WATCH_BOT_LOGIN) | "\(.id)\tPR #\(env.WATCH_PR) review \(.state) by \(.user.login // "unknown")\(if (.body // "" | split("\n")[0] | gsub("[\r\t]"; " ")) == "" then "" else ": \((.body // "" | split("\n")[0] | gsub("[\r\t]"; " ")))" end)"' 2>"$ghStderrFile"); then
        rememberReviewIds "$pullRequest" "$reviews"
      else
        recordGhFailure
      fi
    fi
  done

  if [[ -n "$roundEvents" ]]; then
    printf '%s' "$roundEvents"
  fi
  if [[ "$roundGhSucceeded" == true ]]; then
    since=$roundEnd
    if [[ "$failureReported" == true ]]; then
      printf '%s\n' 'watch-prs: gh recovered'
    fi
    consecutiveFailedRounds=0
    failureSince=
    firstFailureMessage=
    failureReported=false
  else
    if (( consecutiveFailedRounds == 0 )); then
      failureSince=$(date -u +%Y-%m-%dT%H:%M:%SZ)
      firstFailureMessage=${roundFirstGhError:-gh command failed without stderr}
    fi
    consecutiveFailedRounds=$((consecutiveFailedRounds + 1))
    if (( consecutiveFailedRounds >= 3 )) && [[ "$failureReported" == false ]]; then
      printf 'watch-prs: gh failing since %s: %s\n' "$failureSince" "$firstFailureMessage"
      failureReported=true
    fi
    if ! . "$scriptDirectory/gh-app.sh" >/dev/null 2>&1; then :; fi
  fi
  if [[ "$roundGhSucceeded" == true && "$allClosed" == true ]]; then
    exit 0
  fi
  if (( watchInterval > 0 )); then
    sleep "$watchInterval" || :
  fi
done
