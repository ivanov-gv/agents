#!/usr/bin/env bash
set -euo pipefail

if [[ -n "${AGENTS_PUSH_PATH:-}" ]]; then
  PATH="$AGENTS_PUSH_PATH:$PATH"
  export PATH
fi

scriptRelativeDirectory=$(dirname -- "${BASH_SOURCE[0]}")
scriptDirectory=$(cd -- "$scriptRelativeDirectory" && pwd)
. "$scriptDirectory/gh-app.sh"

refuse() {
  printf '%s\n' "$1" >&2
  exit 1
}

if [[ $# -eq 2 ]]; then
  worktree=$1
  operation=branch
  refName=$2
elif [[ $# -eq 3 && "${2:-}" == --tag ]]; then
  worktree=$1
  operation=tag
  refName=$3
elif [[ $# -eq 3 && "${2:-}" == --delete ]]; then
  worktree=$1
  operation=delete
  refName=$3
else
  refuse 'usage: push.sh <worktree> <branch> | <worktree> --tag <tag> | <worktree> --delete <branch>'
fi

if [[ ! -d "$worktree" ]]; then
  refuse "worktree does not exist: $worktree"
fi
if [[ -z "$refName" || "$refName" == --* || "$refName" == *--no-verify* || "$refName" == *[[:space:]]* ]]; then
  refuse 'invalid ref name (and --no-verify is never allowed)'
fi

case "$operation" in
  tag) destinationRef="refs/tags/$refName" ;;
  *) destinationRef="refs/heads/$refName" ;;
esac
if ! git -C "$worktree" check-ref-format "$destinationRef"; then
  refuse "invalid Git ref: $refName"
fi

if ! originUrl=$(git -C "$worktree" remote get-url origin 2>/dev/null); then
  refuse 'worktree has no origin remote'
fi
case "$originUrl" in
  https://github.com/*) repositoryPath=${originUrl#https://github.com/} ;;
  git@github.com:*) repositoryPath=${originUrl#git@github.com:} ;;
  ssh://git@github.com/*) repositoryPath=${originUrl#ssh://git@github.com/} ;;
  *) refuse 'origin must point to github.com' ;;
esac
if [[ ! "$repositoryPath" =~ ^[[:alnum:]_.-]+/[[:alnum:]_.-]+$ ]]; then
  refuse 'origin must contain a GitHub owner and repository'
fi
remoteUrl="https://github.com/$repositoryPath"

temporaryDirectory=${TMPDIR:-/tmp}
if [[ ! -d "$temporaryDirectory" ]]; then
  refuse "temporary directory does not exist: $temporaryDirectory"
fi
exec 9>>"$temporaryDirectory/agents-push.lock"
flock 9

authorization=$(printf 'x-access-token:%s' "$GH_TOKEN" | base64 | tr -d '\n')
extraHeader="AUTHORIZATION: basic $authorization"
case "$operation" in
  branch) refspec="HEAD:refs/heads/$refName" ;;
  tag) refspec="refs/tags/$refName" ;;
  delete) refspec=":refs/heads/$refName" ;;
esac
# The header goes through the environment, not argv, so it never shows in the process list.
GIT_CONFIG_COUNT=2 \
  GIT_CONFIG_KEY_0=credential.helper GIT_CONFIG_VALUE_0= \
  GIT_CONFIG_KEY_1=http.https://github.com/.extraheader GIT_CONFIG_VALUE_1="$extraHeader" \
  git -C "$worktree" push "$remoteUrl" "$refspec"
