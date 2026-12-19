#!/usr/bin/env bash

if ! GH_TOKEN=$(contribute token 2>/dev/null); then
  printf '%s\n' 'contribute token failed' >&2
  return 1
fi
case "$GH_TOKEN" in
  ghs_*) ;;
  *) printf '%s\n' 'contribute token is not an app token (expected ghs_)' >&2; return 1 ;;
esac
export GH_TOKEN

if [ -z "${REPO:-}" ]; then
  if ! originUrl=$(git remote get-url origin 2>/dev/null); then
    printf '%s\n' 'cannot determine REPO: origin remote is unavailable' >&2
    return 1
  fi
  case "$originUrl" in
    https://github.com/*) REPO=${originUrl#https://github.com/} ;;
    git@github.com:*) REPO=${originUrl#git@github.com:} ;;
    ssh://git@github.com/*) REPO=${originUrl#ssh://git@github.com/} ;;
    *) printf '%s\n' 'cannot determine REPO: origin must point to github.com' >&2; return 1 ;;
  esac
  REPO=${REPO%.git}
  unset originUrl
fi

if [[ ! "$REPO" =~ ^[^/]+/[^/]+$ || "$REPO" == *[[:space:]]* ]]; then
  printf '%s\n' 'REPO must be owner/name' >&2
  return 1
fi
export REPO