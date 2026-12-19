#!/usr/bin/env bash

_issueToolsRelativeDirectory=$(dirname -- "${BASH_SOURCE[0]}")
_issueToolsDirectory=$(cd -- "$_issueToolsRelativeDirectory" && pwd)
if ! . "$_issueToolsDirectory/gh-app.sh"; then
  unset _issueToolsRelativeDirectory _issueToolsDirectory
  return 1
fi
unset _issueToolsRelativeDirectory _issueToolsDirectory

# Prints the one-line reason, then gh's own stderr saved in the file named by $2 (never the token).
issue_tools_refuse() {
  printf '%s\n' "$1" >&2
  if [[ -s "${2:-}" ]]; then
    cat "$2" >&2
  fi
  exit 1
}

set_parent() (
  set -euo pipefail
  if [[ $# -ne 2 || ! "${1:-}" =~ ^[1-9][0-9]*$ || ! "${2:-}" =~ ^[1-9][0-9]*$ ]]; then
    issue_tools_refuse 'usage: set_parent <parent-number> <child-number>'
  fi
  parentNumber=$1
  childNumber=$2
  if [[ "$parentNumber" == "$childNumber" ]]; then
    issue_tools_refuse 'an issue cannot be its own parent'
  fi
  ghErrorFile=$(mktemp)
  trap 'rm -f "$ghErrorFile"' EXIT

  repositoryOwner=${REPO%%/*}
  repositoryName=${REPO#*/}
  parentQuery='query($owner:String!,$name:String!,$parentNumber:Int!,$childNumber:Int!){repository(owner:$owner,name:$name){parent:issue(number:$parentNumber){databaseId} child:issue(number:$childNumber){databaseId parent{number}}}}'
  if ! issueData=$(gh api graphql -f query="$parentQuery" -f owner="$repositoryOwner" -f name="$repositoryName" -F parentNumber="$parentNumber" -F childNumber="$childNumber" 2>"$ghErrorFile"); then
    issue_tools_refuse 'cannot read parent and child issues' "$ghErrorFile"
  fi
  # One jq run: parent ID, child ID and the child's current parent number (empty when none), one per line.
  if ! issueFieldLines=$(jq -r '[.data.repository.parent.databaseId, .data.repository.child.databaseId, .data.repository.child.parent.number] | map(. // "") | .[]' <<<"$issueData"); then
    issue_tools_refuse 'cannot read parent and child issues'
  fi
  mapfile -t issueFields <<<"$issueFieldLines"
  parentId=${issueFields[0]}
  childId=${issueFields[1]}
  oldParent=${issueFields[2]}
  if [[ ! "$parentId" =~ ^[1-9][0-9]*$ || ! "$childId" =~ ^[1-9][0-9]*$ ]]; then
    issue_tools_refuse 'parent or child issue does not exist'
  fi
  if [[ "$oldParent" == "$parentNumber" ]]; then
    exit 0
  fi
  if [[ -n "$oldParent" ]]; then
    if [[ ! "$oldParent" =~ ^[1-9][0-9]*$ ]]; then
      issue_tools_refuse 'child issue has an invalid existing parent ID'
    fi
    gh api -X DELETE "repos/$REPO/issues/$oldParent/sub_issue" -F sub_issue_id="$childId" >/dev/null
  fi
  gh api "repos/$REPO/issues/$parentNumber/sub_issues" -F sub_issue_id="$childId" >/dev/null
)

set_type() (
  set -euo pipefail
  if [[ $# -ne 2 || ! "${1:-}" =~ ^[1-9][0-9]*$ || -z "${2:-}" ]]; then
    issue_tools_refuse 'usage: set_type <issue-number> <type-name>'
  fi
  issueNumber=$1
  typeName=$2
  ghErrorFile=$(mktemp)
  trap 'rm -f "$ghErrorFile"' EXIT
  repositoryOwner=${REPO%%/*}
  repositoryName=${REPO#*/}
  issueTypesQuery='query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){issue(number:$number){id} issueTypes(first:100){nodes{id name}}}}'
  if ! issueData=$(gh api graphql -f query="$issueTypesQuery" -f owner="$repositoryOwner" -f name="$repositoryName" -F number="$issueNumber" 2>"$ghErrorFile"); then
    issue_tools_refuse 'cannot read issue or issue types' "$ghErrorFile"
  fi
  # One jq run: issue node ID and the ID of the type named $type (each empty when missing), one per line.
  if ! issueFieldLines=$(jq -r --arg type "$typeName" '[.data.repository.issue.id, ([.data.repository.issueTypes.nodes[]? | select(.name == $type) | .id] | first)] | map(. // "") | .[]' <<<"$issueData"); then
    issue_tools_refuse 'cannot read issue or issue types'
  fi
  mapfile -t issueFields <<<"$issueFieldLines"
  issueNodeId=${issueFields[0]}
  issueTypeId=${issueFields[1]}
  if [[ -z "$issueNodeId" ]]; then
    issue_tools_refuse 'issue does not exist'
  fi
  if [[ -z "$issueTypeId" ]]; then
    issue_tools_refuse "issue type not found: $typeName"
  fi
  mutation='mutation($issueId:ID!,$issueTypeId:ID!){updateIssueIssueType(input:{issueId:$issueId,issueTypeId:$issueTypeId}){issue{number}}}'
  gh api graphql -f query="$mutation" -f issueId="$issueNodeId" -f issueTypeId="$issueTypeId" >/dev/null
)

new_issue() (
  set -euo pipefail
  if [[ $# -ne 5 ]]; then
    issue_tools_refuse 'usage: new_issue <parent|-> <type-name> <label> <title> <body-file>'
  fi
  parentNumber=$1
  typeName=$2
  label=$3
  title=$4
  bodyFile=$5
  if [[ "$parentNumber" != - && ! "$parentNumber" =~ ^[1-9][0-9]*$ ]]; then
    issue_tools_refuse 'parent must be a positive issue number or -'
  fi
  if [[ -z "$typeName" || -z "$label" || -z "$title" || ! -r "$bodyFile" ]]; then
    issue_tools_refuse 'type, label, title and a readable body file are required'
  fi
  ghErrorFile=$(mktemp)
  trap 'rm -f "$ghErrorFile"' EXIT
  if [[ "$parentNumber" != - ]]; then
    if ! verifiedParent=$(gh api "repos/$REPO/issues/$parentNumber" --jq .number 2>"$ghErrorFile") ||
        [[ "$verifiedParent" != "$parentNumber" ]]; then
      issue_tools_refuse "parent issue does not exist: $parentNumber" "$ghErrorFile"
    fi
  fi
  if ! issueUrl=$(gh issue create --repo "$REPO" --title "$title" --label "$label" --body-file "$bodyFile" 2>"$ghErrorFile"); then
    issue_tools_refuse 'gh issue create failed' "$ghErrorFile"
  fi
  if [[ ! "$issueUrl" =~ /issues/([1-9][0-9]*)$ ]]; then
    issue_tools_refuse 'gh issue create did not return an issue URL'
  fi
  newIssueNumber=${BASH_REMATCH[1]}
  set_type "$newIssueNumber" "$typeName"
  if [[ "$parentNumber" != - ]]; then
    set_parent "$parentNumber" "$newIssueNumber"
  fi
  printf '%s\n' "$newIssueNumber"
)
