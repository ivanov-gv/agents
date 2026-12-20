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
  case "$1" in
    claude) installed_claude_version=$2 ;;
    codex) installed_codex_version=$2 ;;
    junie) installed_junie_version=$2 ;;
    antigravity) installed_antigravity_version=$2 ;;
  esac
  if [ -z "$version_reference" ]; then
    version_reference=$2
  elif [ "$version_reference" != "$2" ]; then
    versions_differ=1
  fi
  if [ -n "$expected_version" ] && [ "$expected_version" != "$2" ]; then
    expectation_mismatch=1
  fi
}

print_install_fix() {
  case "$1" in
    claude) printf 'fix claude: /plugin marketplace update ivanov-gv\n' ;;
    codex) printf 'fix codex: codex plugin marketplace upgrade, then ./install.sh --codex-agents if the reviewer changed\n' ;;
    junie) printf 'fix junie: ./install.sh --junie\n' ;;
    antigravity) printf 'fix antigravity: ./install.sh --antigravity\n' ;;
  esac
}

print_version_fixes() {
  fix_target_version=${expected_version:-$version_reference}
  for harness in claude codex junie antigravity; do
    case "$harness" in
      claude) harness_version=$installed_claude_version ;;
      codex) harness_version=$installed_codex_version ;;
      junie) harness_version=$installed_junie_version ;;
      antigravity) harness_version=$installed_antigravity_version ;;
    esac
    if [ -n "$harness_version" ] && [ "$harness_version" != "$fix_target_version" ]; then
      print_install_fix "$harness"
    fi
  done
}

read_json_version() {
  node -e '
    const fs = require("fs");
    try {
      const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const version = data && data.version;
      if (typeof version !== "string" || !version) process.exitCode = 1;
      else process.stdout.write(version);
    } catch {
      process.exitCode = 1;
    }
  ' "$1" "$2" 2>/dev/null
}

read_claude_versions() {
  node -e '
    const fs = require("fs");
    try {
      const data = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const entries = data && data.plugins && data.plugins["agents@ivanov-gv"];
      if (entries === undefined || (Array.isArray(entries) && entries.length === 0)) {
        process.exitCode = 3;
      } else {
        const installedEntries = Array.isArray(entries) ? entries : [entries];
        const versions = installedEntries.map(entry => entry && entry.version);
        if (versions.some(version => typeof version !== "string" || !version)) {
          process.exitCode = 1;
        } else if (new Set(versions).size > 1) {
          process.stdout.write(`different:${JSON.stringify(versions)}`);
        } else {
          process.stdout.write(`same:${versions[0]}`);
        }
      }
    } catch {
      process.exitCode = 1;
    }
  ' "$1" 2>/dev/null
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

version_reference=
versions_differ=0
expectation_mismatch=0
installed_claude_version=
installed_codex_version=
installed_junie_version=
installed_antigravity_version=

claude_plugins="$HOME/.claude/plugins/installed_plugins.json"
if [ ! -f "$claude_plugins" ]; then
  printf 'skip plugin claude: not installed\n'
elif [ -z "$node_path" ]; then
  fail_check 'plugin claude' 'node is required to read installed_plugins.json'
else
  claude_version=$(read_claude_versions "$claude_plugins")
  read_status=$?
  case "$read_status" in
    0)
      case "$claude_version" in
        same:*) record_version claude "${claude_version#same:}" ;;
        different:*) fail_check 'plugin claude' "agents@ivanov-gv entries have differing versions: ${claude_version#different:}" ;;
        *) fail_check 'plugin claude' 'cannot read agents@ivanov-gv version from installed_plugins.json' ;;
      esac
      ;;
    3) printf 'skip plugin claude: agents@ivanov-gv not installed\n' ;;
    *) fail_check 'plugin claude' 'cannot read agents@ivanov-gv version from installed_plugins.json' ;;
  esac
fi

codex_cache="$HOME/.codex/plugins/cache/ivanov-gv/agents"
if [ ! -d "$codex_cache" ]; then
  printf 'skip plugin codex: not installed\n'
else
  codex_version=$(node -e '
    const fs = require("fs");
    const path = require("path");
    try {
      const versions = fs.readdirSync(process.argv[1])
        .filter(name => /^[0-9]+(\.[0-9]+)*$/.test(name))
        .filter(name => fs.statSync(path.join(process.argv[1], name)).isDirectory());
      versions.sort((leftVersion, rightVersion) => {
        const leftParts = leftVersion.split(".").map(BigInt);
        const rightParts = rightVersion.split(".").map(BigInt);
        for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index++) {
          const leftPart = leftParts[index] ?? 0n;
          const rightPart = rightParts[index] ?? 0n;
          if (leftPart !== rightPart) return leftPart < rightPart ? -1 : 1;
        }
        return leftVersion.localeCompare(rightVersion);
      });
      if (versions.length) process.stdout.write(versions[versions.length - 1]);
    } catch {
      process.exitCode = 1;
    }
  ' "$codex_cache" 2>/dev/null)
  codex_status=$?
  if [ "$codex_status" -ne 0 ]; then
    fail_check 'plugin codex' 'cannot read cached plugin versions'
  elif [ -n "$codex_version" ]; then
    record_version codex "$codex_version"
  else
    fail_check 'plugin codex' 'cache contains no version directories'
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
  fail_check 'plugin antigravity' 'agy not found'
else
  agy_output=$(timeout 20 agy plugin list 2>/dev/null)
  agy_status=$?
  if [ "$agy_status" -ne 0 ]; then
    fail_check 'plugin antigravity' 'agy plugin list failed'
  else
    antigravity_version=
    antigravity_entry_found=0
    antigravity_entry_invalid=0
    antigravity_plugin_disabled=0
    while IFS= read -r agy_line; do
      case "$agy_line" in
        *agents*)
          if [ "$antigravity_entry_found" -eq 1 ]; then
            antigravity_entry_invalid=1
            continue
          fi
          antigravity_entry_found=1
          case "$agy_line" in
            "- agents (enabled, "*")")
              antigravity_version=${agy_line#- agents (enabled, }
              antigravity_version=${antigravity_version%)}
              ;;
            "- agents (disabled, "*")") antigravity_plugin_disabled=1 ;;
            *) antigravity_entry_invalid=1 ;;
          esac
          ;;
      esac
    done <<EOF
$agy_output
EOF
    if [ "$antigravity_entry_found" -eq 0 ]; then
      printf 'skip plugin antigravity: not installed\n'
    elif [ "$antigravity_plugin_disabled" -eq 1 ]; then
      fail_check 'plugin antigravity' 'agents plugin is disabled'
    elif [ "$antigravity_entry_invalid" -eq 1 ]; then
      fail_check 'plugin antigravity' 'cannot parse agents plugin entry'
    elif [ -n "$antigravity_version" ]; then
      record_version antigravity "$antigravity_version"
    else
      fail_check 'plugin antigravity' 'enabled agents plugin has no version'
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

versions=
for harness in claude codex junie antigravity; do
  case "$harness" in
    claude) harness_version=$installed_claude_version ;;
    codex) harness_version=$installed_codex_version ;;
    junie) harness_version=$installed_junie_version ;;
    antigravity) harness_version=$installed_antigravity_version ;;
  esac
  [ -n "$harness_version" ] && versions="${versions}${versions:+, }${harness}=${harness_version}"
done

if [ "$versions_differ" -ne 0 ] || [ "$expectation_mismatch" -ne 0 ] ||
    { [ -n "$expected_version" ] && [ -z "$versions" ]; }; then
  version_detail=$versions
  if [ -n "$expected_version" ]; then
    if [ -z "$version_detail" ]; then
      version_detail="no installed harnesses (expected $expected_version)"
    else
      version_detail="$version_detail (expected $expected_version)"
    fi
  fi
  fail_check versions "$version_detail"
  if [ -n "$versions" ]; then
    print_version_fixes
  fi
elif [ -n "$versions" ]; then
  printf 'ok versions: %s\n' "$versions"
else
  printf 'ok versions: no installed harnesses to compare\n'
fi

exit "$failures"