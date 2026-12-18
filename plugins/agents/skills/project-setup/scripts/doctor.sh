#!/bin/sh

failures=0
expected_version=
if [ "$#" -gt 0 ]; then
  if [ "$#" -eq 2 ] && [ "$1" = "--expect" ] && [ -n "$2" ]; then
    expected_version=$2
  else
    printf 'fail arguments: usage: %s [--expect <version>]\n' "$0"
    exit 1
  fi
fi

fail_check() {
  printf 'fail %s: %s\n' "$1" "$2"
  failures=1
}

record_version() {
  printf 'ok plugin %s: %s\n' "$1" "$2"
  versions="${versions}${versions:+, }$1=$2"
  if [ -z "$version_reference" ]; then
    version_reference=$2
  elif [ "$version_reference" != "$2" ]; then
    versions_differ=1
  fi
  if [ -n "$expected_version" ] && [ "$expected_version" != "$2" ]; then
    expectation_mismatch=1
  fi
}

read_json_version() {
  node -e '
    const fs = require("fs");
    try {
      const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      if (process.argv[2] === "claude") {
        const entries = data && data.plugins && data.plugins["agents@ivanov-gv"];
        if (entries === undefined || (Array.isArray(entries) && entries.length === 0)) {
          process.exitCode = 3;
        } else {
          const entry = Array.isArray(entries) ? entries[0] : entries;
          if (!entry || typeof entry.version !== "string" || !entry.version) process.exitCode = 1;
          else process.stdout.write(entry.version);
        }
      } else {
        const version = data && data.version;
        if (typeof version !== "string" || !version) process.exitCode = 1;
        else process.stdout.write(version);
      }
    } catch {
      process.exitCode = 1;
    }
  ' "$1" "$2" 2>/dev/null
}

git_path=$(command -v git 2>/dev/null) || git_path=
node_path=$(command -v node 2>/dev/null) || node_path=
if [ -z "$git_path" ]; then
  fail_check 'tool git' 'not found'
else
  printf 'ok tool git: %s\n' "$git_path"
fi
if [ -z "$node_path" ]; then
  fail_check 'tool node' 'not found'
else
  printf 'ok tool node: %s\n' "$node_path"
fi

versions=
version_reference=
versions_differ=0
expectation_mismatch=0

claude_plugins="$HOME/.claude/plugins/installed_plugins.json"
if [ ! -f "$claude_plugins" ]; then
  printf 'skip plugin claude: not installed\n'
elif [ -z "$node_path" ]; then
  fail_check 'plugin claude' 'node is required to read installed_plugins.json'
else
  claude_version=$(read_json_version "$claude_plugins" claude)
  read_status=$?
  case "$read_status" in
    0) record_version claude "$claude_version" ;;
    3) printf 'skip plugin claude: agents@ivanov-gv not installed\n' ;;
    *) fail_check 'plugin claude' 'cannot read agents@ivanov-gv version from installed_plugins.json' ;;
  esac
fi

codex_cache="$HOME/.codex/plugins/cache/ivanov-gv/agents"
if [ ! -d "$codex_cache" ]; then
  printf 'skip plugin codex: not installed\n'
else
  codex_version=$(
    for version_directory in "$codex_cache"/*; do
      [ -d "$version_directory" ] || continue
      printf '%s\n' "${version_directory##*/}"
    done | sort -V | tail -n 1
  )
  if [ -n "$codex_version" ]; then
    record_version codex "$codex_version"
  else
    printf 'skip plugin codex: no cached plugin versions\n'
  fi
fi

junie_plugin="$HOME/.junie/extensions/github-ivanov-gv-agents/agents/.claude-plugin/plugin.json"
if [ ! -f "$junie_plugin" ]; then
  printf 'skip plugin junie: not installed\n'
elif [ -z "$node_path" ]; then
  fail_check 'plugin junie' 'node is required to read plugin.json'
else
  junie_version=$(read_json_version "$junie_plugin" junie)
  if [ "$?" -eq 0 ]; then
    record_version junie "$junie_version"
  else
    fail_check 'plugin junie' 'cannot read version from plugin.json'
  fi
fi

if ! command -v agy >/dev/null 2>&1; then
  printf 'skip plugin antigravity: agy not found\n'
else
  agy_output=$(agy plugin list 2>/dev/null)
  agy_status=$?
  if [ "$agy_status" -ne 0 ]; then
    fail_check 'plugin antigravity' 'agy plugin list failed'
  else
    antigravity_version=
    antigravity_entry_found=0
    while IFS= read -r agy_line; do
      case "$agy_line" in
        "- agents (enabled, "*")")
          antigravity_version=${agy_line#- agents (enabled, }
          antigravity_version=${antigravity_version%)}
          antigravity_entry_found=1
          break
          ;;
      esac
    done <<EOF
$agy_output
EOF
    if [ "$antigravity_entry_found" -eq 1 ] && [ -n "$antigravity_version" ]; then
      record_version antigravity "$antigravity_version"
    elif [ "$antigravity_entry_found" -eq 1 ]; then
      fail_check 'plugin antigravity' 'enabled agents plugin has no version'
    else
      printf 'skip plugin antigravity: agents plugin not enabled\n'
    fi
  fi
fi

developer_cli_found=0
for developer_cli in junie agy opencode claude; do
  developer_cli_path=$(command -v "$developer_cli" 2>/dev/null) || developer_cli_path=
  if [ -z "$developer_cli_path" ] && [ "$developer_cli" = opencode ]; then
    opencode_path=${OPENCODE:-$HOME/.opencode/bin/opencode}
    if [ -x "$opencode_path" ]; then
      developer_cli_path=$opencode_path
    fi
  fi
  if [ -n "$developer_cli_path" ]; then
    printf 'ok tool %s: %s\n' "$developer_cli" "$developer_cli_path"
    developer_cli_found=1
  else
    printf 'skip tool %s: not found\n' "$developer_cli"
  fi
done
if [ "$developer_cli_found" -eq 0 ]; then
  fail_check 'developer CLIs' 'none found'
fi

if [ "$versions_differ" -ne 0 ] || [ "$expectation_mismatch" -ne 0 ]; then
  version_detail=$versions
  if [ -n "$expected_version" ]; then
    version_detail="$version_detail (expected $expected_version)"
  fi
  fail_check versions "$version_detail"
elif [ -n "$versions" ]; then
  printf 'ok versions: %s\n' "$versions"
else
  printf 'ok versions: no installed harnesses to compare\n'
fi

exit "$failures"