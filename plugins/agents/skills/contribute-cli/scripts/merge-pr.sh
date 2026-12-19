#!/usr/bin/env bash
set -euo pipefail

scriptDirectory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
. "$scriptDirectory/gh-app.sh"

refuse() {
  printf '%s\n' "$1" >&2
  exit 1
}

if [[ $# -lt 2 ]]; then
  refuse 'usage: merge-pr.sh <pr> <head-sha> [--wait] [--check <name>] [--owner <login>] [--author <login>] [--base-prefix <p>]'
fi
pullRequestNumber=$1
expectedHead=$2
shift 2
if [[ ! "$pullRequestNumber" =~ ^[1-9][0-9]*$ ]]; then
  refuse 'PR number must be a positive integer'
fi
if [[ ! "$expectedHead" =~ ^[[:xdigit:]]{7,64}$ ]]; then
  refuse 'head SHA must contain 7 to 64 hexadecimal characters'
fi

waitForCheck=false
requiredCheck='CI gate'
ownerLogin=${REPO%%/*}
expectedAuthor=
basePrefix=
while [[ $# -gt 0 ]]; do
  case "$1" in
    --wait)
      waitForCheck=true
      shift
      ;;
    --check|--owner|--author|--base-prefix)
      if [[ $# -lt 2 ]]; then
        refuse "missing value for $1"
      fi
      option=$1
      value=$2
      shift 2
      case "$option" in
        --check) requiredCheck=$value ;;
        --owner) ownerLogin=$value ;;
        --author) expectedAuthor=$value ;;
        --base-prefix) basePrefix=$value ;;
      esac
      ;;
    *) refuse "unknown option: $1" ;;
  esac
done
if [[ -z "$ownerLogin" ]]; then
  refuse 'owner login must not be empty'
fi
if [[ -n "$basePrefix" && "$basePrefix" == *[[:space:]]* ]]; then
  refuse 'base prefix must not contain whitespace'
fi

if [[ -z "$expectedAuthor" ]]; then
  if ! expectedAuthor=$(gh api graphql -f query='query { viewer { login } }' --jq .data.viewer.login 2>/dev/null) ||
      [[ -z "$expectedAuthor" ]]; then
    refuse 'cannot determine the app author'
  fi
fi

fetch_pull_request() {
  if ! pullRequest=$(gh pr view "$pullRequestNumber" --repo "$REPO" --json headRefOid,author,reviews,statusCheckRollup,baseRefName 2>/dev/null); then
    return 1
  fi
}

validate_pull_request() {
  local actualAuthor baseBranch reviewState
  if ! currentHead=$(jq -er '.headRefOid | select(type == "string" and length > 0)' <<<"$pullRequest" 2>/dev/null); then
    refuse 'PR head is unavailable'
  fi
  if [[ "$currentHead" != "$expectedHead"* ]]; then
    refuse 'head moved'
  fi

  if ! actualAuthor=$(jq -er '.author.login | select(type == "string" and length > 0)' <<<"$pullRequest" 2>/dev/null); then
    refuse 'PR author is unavailable'
  fi
  if [[ "$actualAuthor" != "$expectedAuthor" ]]; then
    refuse 'PR author does not match app'
  fi

  if ! baseBranch=$(jq -er '.baseRefName | select(type == "string")' <<<"$pullRequest" 2>/dev/null); then
    refuse 'PR base branch is unavailable'
  fi
  if [[ -n "$basePrefix" && "$baseBranch" != "$basePrefix"* ]]; then
    refuse 'base branch does not match prefix'
  fi

  if ! reviewState=$(jq -er --arg owner "$ownerLogin" '
    . as $pullRequest
    | [$pullRequest.reviews[]? | select(.author.login == $owner)] | sort_by(.submittedAt // "") as $ownerReviews
    | ($ownerReviews | last | .state // "") as $latestOwnerState
    | ([$ownerReviews[] | select(.state == "APPROVED") | .submittedAt] | last // "") as $ownerApprovalAt
    | if $latestOwnerState != "APPROVED" then "not-approved"
      elif any($pullRequest.reviews[]?; .state == "CHANGES_REQUESTED" and (.submittedAt // "") > $ownerApprovalAt) then "changes-requested"
      else "approved"
      end
  ' <<<"$pullRequest" 2>/dev/null); then
    refuse 'cannot read PR reviews'
  fi
  case "$reviewState" in
    approved) ;;
    changes-requested) refuse 'changes requested after approval' ;;
    *) refuse 'owner has not approved' ;;
  esac
}

if ! fetch_pull_request; then
  refuse 'cannot read PR'
fi
validate_pull_request

if [[ -n "$requiredCheck" ]]; then
  checkPolls=0
  while true; do
    if ! checkState=$(jq -er --arg check "$requiredCheck" '
      ([.statusCheckRollup[]? | select((.name // .context // "") == $check)] | last) as $status
      | if $status == null then "pending"
        elif ($status.conclusion == "SUCCESS" or $status.state == "SUCCESS") then "passed"
        elif (($status.conclusion // "") != "" or
              (["COMPLETED", "FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STALE", "STARTUP_FAILURE", "NEUTRAL", "SKIPPED"] | index($status.state // $status.status // "")) != null) then "failed"
        else "pending"
        end
    ' <<<"$pullRequest" 2>/dev/null); then
      refuse "cannot read required check $requiredCheck"
    fi
    case "$checkState" in
      passed) break ;;
      failed) refuse "required check $requiredCheck did not pass" ;;
      pending)
        if [[ "$waitForCheck" != true ]]; then
          refuse "required check $requiredCheck is not complete"
        fi
        if (( checkPolls >= 60 )); then
          refuse "timed out waiting for required check $requiredCheck"
        fi
        if ! sleep 60; then
          refuse "could not wait for required check $requiredCheck"
        fi
        checkPolls=$((checkPolls + 1))
        if ! fetch_pull_request; then
          refuse 'cannot read PR while waiting for check'
        fi
        validate_pull_request
        ;;
      *) refuse "unknown state for required check $requiredCheck" ;;
    esac
  done
fi

if ! gh pr merge "$pullRequestNumber" --repo "$REPO" --squash --match-head-commit "$currentHead" 2>/dev/null; then
  refuse 'gh pr merge failed'
fi