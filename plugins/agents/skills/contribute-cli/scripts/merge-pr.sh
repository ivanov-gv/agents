#!/usr/bin/env bash
set -euo pipefail

scriptRelativeDirectory=$(dirname -- "${BASH_SOURCE[0]}")
scriptDirectory=$(cd -- "$scriptRelativeDirectory" && pwd)
. "$scriptDirectory/gh-app.sh"

# gh's stderr goes here and is printed after the one-line refusal reason; it never holds the token.
ghErrorFile=$(mktemp)
trap 'rm -f "$ghErrorFile"' EXIT

refuse() {
  printf '%s\n' "$1" >&2
  if [[ -s "$ghErrorFile" ]]; then
    cat "$ghErrorFile" >&2
  fi
  exit 1
}

if [[ $# -lt 2 ]]; then
  refuse 'usage: merge-pr.sh <pr> <head-sha> [--wait] [--check-only] [--check <name>] [--owner <login>] [--author <login>] [--base-prefix <p>]'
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
checkOnly=false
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
    --check-only)
      checkOnly=true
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
  if ! expectedAuthor=$(gh api graphql -f query='query { viewer { login } }' --jq .data.viewer.login 2>"$ghErrorFile") ||
      [[ -z "$expectedAuthor" ]]; then
    refuse 'cannot determine the app author'
  fi
fi
# GraphQL names the app "<slug>[bot]", `gh pr view` names its PRs' author "app/<slug>"; accept either form.
appSlug=${expectedAuthor#app/}
appSlug=${appSlug%\[bot\]}
if [[ -z "$appSlug" ]]; then
  refuse 'app author must not be empty'
fi
acceptedAuthorSlashForm="app/$appSlug"
acceptedAuthorBotForm="$appSlug[bot]"

if [[ -z "$requiredCheck" ]]; then
  printf '%s\n' 'warning: no required check; merging without CI' >&2
fi

# One jq run turns the fetched PR into one field per line: head, author, base branch, review state, check state.
pullRequestFields='
  . as $pullRequest
  | [$pullRequest.reviews[]? | select(.author.login == $owner and .state != "COMMENTED")] | sort_by(.submittedAt // "") as $ownerReviews
  | ($ownerReviews | last | .state // "") as $latestOwnerState
  | ([$ownerReviews[] | select(.state == "APPROVED") | .submittedAt] | last // "") as $ownerApprovalAt
  | ([$pullRequest.statusCheckRollup[]? | select((.name // .context // "") == $check)] | last) as $status
  | [
      ($pullRequest.headRefOid // ""),
      ($pullRequest.author.login // ""),
      ($pullRequest.baseRefName // ""),
      (if $latestOwnerState != "APPROVED" then "not-approved"
       elif any($pullRequest.reviews[]?; .state == "CHANGES_REQUESTED" and (.submittedAt // "") > $ownerApprovalAt) then "changes-requested"
       else "approved"
       end),
      (if $status == null then "pending"
       elif ($status.conclusion == "SUCCESS" or $status.state == "SUCCESS") then "passed"
       elif (($status.conclusion // "") != "" or
             (["COMPLETED", "FAILURE", "ERROR", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STALE", "STARTUP_FAILURE", "NEUTRAL", "SKIPPED"] | index($status.state // $status.status // "")) != null) then "failed"
       else "pending"
       end)
    ] | .[]
'

fetch_and_validate_pull_request() {
  local pullRequest fieldLines fields actualAuthor baseBranch reviewState
  if ! pullRequest=$(gh pr view "$pullRequestNumber" --repo "$REPO" --json headRefOid,author,reviews,statusCheckRollup,baseRefName 2>"$ghErrorFile"); then
    refuse 'cannot read PR'
  fi
  if ! fieldLines=$(jq -er --arg owner "$ownerLogin" --arg check "$requiredCheck" "$pullRequestFields" <<<"$pullRequest" 2>/dev/null); then
    refuse 'cannot read PR'
  fi
  mapfile -t fields <<<"$fieldLines"
  currentHead=${fields[0]}
  actualAuthor=${fields[1]}
  baseBranch=${fields[2]}
  reviewState=${fields[3]}
  checkState=${fields[4]}

  if [[ -z "$currentHead" ]]; then
    refuse 'PR head is unavailable'
  fi
  if [[ "$currentHead" != "$expectedHead"* ]]; then
    refuse 'head moved'
  fi
  if [[ -z "$actualAuthor" ]]; then
    refuse 'PR author is unavailable'
  fi
  if [[ "$actualAuthor" != "$acceptedAuthorSlashForm" && "$actualAuthor" != "$acceptedAuthorBotForm" ]]; then
    refuse 'PR author does not match app'
  fi
  if [[ -z "$baseBranch" ]]; then
    refuse 'PR base branch is unavailable'
  fi
  if [[ -n "$basePrefix" && "$baseBranch" != "$basePrefix"* ]]; then
    refuse 'base branch does not match prefix'
  fi
  case "$reviewState" in
    approved) ;;
    changes-requested) refuse 'changes requested after approval' ;;
    *) refuse 'owner has not approved' ;;
  esac
}

fetch_and_validate_pull_request

if [[ -n "$requiredCheck" ]]; then
  checkPolls=0
  while true; do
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
        fetch_and_validate_pull_request
        ;;
      *) refuse "unknown state for required check $requiredCheck" ;;
    esac
  done
fi

if [[ "$checkOnly" == true ]]; then
  exit 0
fi

if ! stackState=$(gh api -H 'X-GitHub-Api-Version: 2026-03-10' "repos/$REPO/pulls/$pullRequestNumber" --jq '.stack // empty' 2>"$ghErrorFile"); then
  refuse 'cannot read PR stack state'
fi
if [[ -n "$stackState" ]]; then
  refuse 'stacked PR: merge the stack with gh stack merge after this check passes'
fi

if ! gh pr merge "$pullRequestNumber" --repo "$REPO" --squash --match-head-commit "$currentHead" 2>"$ghErrorFile"; then
  refuse 'gh pr merge failed'
fi
