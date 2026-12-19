#!/usr/bin/env bash

_issueToolsDirectory=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
if ! . "$_issueToolsDirectory/gh-app.sh"; then
  unset _issueToolsDirectory
  return 1
fi
unset _issueToolsDirectory

set_parent() (
  set -euo pipefail
  if [[ $# -ne 2 || ! "${1:-}" =~ ^[1-9][0-9]*$ || ! "${2:-}" =~ ^[1-9][0-9]*$ ]]; then
    printf '%s\n' 'usage: set_parent <parent-number> <child-number>' >&2
    exit 1
  fi
  parentNumber=$1
  childNumber=$2
  if [[ "$parentNumber" == "$childNumber" ]]; then
    printf '%s\n' 'an issue cannot be its own parent' >&2
    exit 1
  fi

  repositoryOwner=${REPO%%/*}
  repositoryName=${REPO#*/}
  parentQuery='query($owner:String!,$name:String!,$parentNumber:Int!,$childNumber:Int!){repository(owner:$owner,name:$name){parent:issue(number:$parentNumber){databaseId} child:issue(number:$childNumber){databaseId parent{number}}}}'
  if ! issueData=$(gh api graphql -f query="$parentQuery" -f owner="$repositoryOwner" -f name="$repositoryName" -F parentNumber="$parentNumber" -F childNumber="$childNumber" 2>/dev/null); then
    printf '%s\n' 'cannot read parent and child issues' >&2
    exit 1
  fi
  if ! parentId=$(jq -er '.data.repository.parent.databaseId | select(type == "number" and . > 0)' <<<"$issueData") ||
      ! childId=$(jq -er '.data.repository.child.databaseId | select(type == "number" and . > 0)' <<<"$issueData"); then
    printf '%s\n' 'parent or child issue does not exist' >&2
    exit 1
  fi
  oldParent=$(jq -r '.data.repository.child.parent.number // empty' <<<"$issueData")
  if [[ "$oldParent" == "$parentNumber" ]]; then
    exit 0
  fi
  if [[ -n "$oldParent" && "$oldParent" != "$parentNumber" ]]; then
    if [[ ! "$oldParent" =~ ^[1-9][0-9]*$ ]]; then
      printf '%s\n' 'child issue has an invalid existing parent ID' >&2
      exit 1
    fi
    gh api -X DELETE "repos/$REPO/issues/$oldParent/sub_issue" -F sub_issue_id="$childId" >/dev/null
  fi
  gh api "repos/$REPO/issues/$parentNumber/sub_issues" -F sub_issue_id="$childId" >/dev/null
)

set_type() (
  set -euo pipefail
  if [[ $# -ne 2 || ! "${1:-}" =~ ^[1-9][0-9]*$ || -z "${2:-}" ]]; then
    printf '%s\n' 'usage: set_type <issue-number> <type-name>' >&2
    exit 1
  fi
  issueNumber=$1
  typeName=$2
  repositoryOwner=${REPO%%/*}
  repositoryName=${REPO#*/}
  issueTypesQuery='query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){issue(number:$number){id} issueTypes(first:100){nodes{id name}}}}'
  if ! issueData=$(gh api graphql -f query="$issueTypesQuery" -f owner="$repositoryOwner" -f name="$repositoryName" -F number="$issueNumber" 2>/dev/null); then
    printf '%s\n' 'cannot read issue or issue types' >&2
    exit 1
  fi
  if ! issueNodeId=$(jq -er '.data.repository.issue.id | select(type == "string" and length > 0)' <<<"$issueData"); then
    printf '%s\n' 'issue does not exist' >&2
    exit 1
  fi
  if ! issueTypeId=$(jq -er --arg type "$typeName" '.data.repository.issueTypes.nodes[]? | select(.name == $type) | .id' <<<"$issueData"); then
    printf '%s\n' "issue type not found: $typeName" >&2
    exit 1
  fi
  mutation='mutation($issueId:ID!,$issueTypeId:ID!){updateIssueIssueType(input:{issueId:$issueId,issueTypeId:$issueTypeId}){issue{number}}}'
  gh api graphql -f query="$mutation" -f issueId="$issueNodeId" -f issueTypeId="$issueTypeId" >/dev/null
)

new_issue() (
  set -euo pipefail
  if [[ $# -ne 5 ]]; then
    printf '%s\n' 'usage: new_issue <parent|-> <type-name> <label> <title> <body-file>' >&2
    exit 1
  fi
  parentNumber=$1
  typeName=$2
  label=$3
  title=$4
  bodyFile=$5
  if [[ "$parentNumber" != - && ! "$parentNumber" =~ ^[1-9][0-9]*$ ]]; then
    printf '%s\n' 'parent must be a positive issue number or -' >&2
    exit 1
  fi
  if [[ -z "$typeName" || -z "$label" || -z "$title" || ! -r "$bodyFile" ]]; then
    printf '%s\n' 'type, label, title and a readable body file are required' >&2
    exit 1
  fi
  if [[ "$parentNumber" != - ]]; then
    if ! verifiedParent=$(gh api "repos/$REPO/issues/$parentNumber" --jq .number 2>/dev/null) ||
        [[ "$verifiedParent" != "$parentNumber" ]]; then
      printf '%s\n' "parent issue does not exist: $parentNumber" >&2
      exit 1
    fi
  fi
  if ! issueUrl=$(gh issue create --repo "$REPO" --title "$title" --label "$label" --body-file "$bodyFile" 2>/dev/null); then
    printf '%s\n' 'gh issue create failed' >&2
    exit 1
  fi
  if [[ ! "$issueUrl" =~ /issues/([1-9][0-9]*)$ ]]; then
    printf '%s\n' 'gh issue create did not return an issue URL' >&2
    exit 1
  fi
  newIssueNumber=${BASH_REMATCH[1]}
  set_type "$newIssueNumber" "$typeName"
  if [[ "$parentNumber" != - ]]; then
    set_parent "$parentNumber" "$newIssueNumber"
  fi
  printf '%s\n' "$newIssueNumber"
)