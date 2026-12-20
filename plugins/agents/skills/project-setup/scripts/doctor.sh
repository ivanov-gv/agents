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

warn_check() {
  printf 'warn %s: %s\n' "$1" "$2"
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
bash_path=$(command -v bash 2>/dev/null) || bash_path=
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
for required_tool in gh jq; do
  required_tool_path=$(command -v "$required_tool" 2>/dev/null) || required_tool_path=
  if [ -z "$required_tool_path" ]; then
    fail_check "tool $required_tool" 'not found'
  else
    printf 'ok tool %s: %s\n' "$required_tool" "$required_tool_path"
  fi
done

contribute_path=$(command -v contribute 2>/dev/null) || contribute_path=
if [ -z "$contribute_path" ]; then
  fail_check 'tool contribute' 'not found'
  fail_check 'contribute version' 'contribute is not installed'
  fail_check 'contribute token' 'contribute is not installed'
else
  printf 'ok tool contribute: %s\n' "$contribute_path"
  if [ -z "$node_path" ]; then
    fail_check 'contribute version' 'node is required to read the installed version'
  else
    minimum_contribute_version=0.0.7
    contribute_version_result=$(node -e '
      const fs = require("node:fs");
      const contents = fs.readFileSync(process.argv[1]).toString("latin1");
      const version = contents.match(/(?:^|\n)mod\tgithub\.com\/ivanov-gv\/contribute\t([^\t\n]+)\t/)?.[1];
      const parsedVersion = version?.match(/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
      if (!parsedVersion) {
        process.stdout.write("unknown");
      } else {
        const versionParts = parsedVersion.slice(1, 4).map(BigInt);
        const minimumParts = process.argv[2].split(".").map(BigInt);
        let comparison = 0;
        for (let index = 0; index < minimumParts.length; index++) {
          if (versionParts[index] !== minimumParts[index]) {
            comparison = versionParts[index] > minimumParts[index] ? 1 : -1;
            break;
          }
        }
        const isSupported = comparison > 0 || (comparison === 0 && !parsedVersion[4]);
        process.stdout.write(`${isSupported ? "ok" : "old"}:${version}`);
      }
    ' "$contribute_path" "$minimum_contribute_version" 2>/dev/null)
    case "$contribute_version_result" in
      ok:*) printf 'ok contribute version: %s\n' "${contribute_version_result#ok:}" ;;
      old:*) fail_check 'contribute version' "${contribute_version_result#old:} is older than v$minimum_contribute_version" ;;
      *) fail_check 'contribute version' 'cannot determine installed version' ;;
    esac
  fi
  contribute_token=$(contribute token 2>/dev/null)
  contribute_token_status=$?
  case "$contribute_token_status:$contribute_token" in
    0:ghs_?*) printf 'ok contribute token: app token (ghs_ prefix)\n' ;;
    *) fail_check 'contribute token' 'expected an app token with the ghs_ prefix' ;;
  esac
  unset contribute_token
fi

if [ "${AGENTS_AUTHOR_ENV+x}" = x ]; then
  author_env=$AGENTS_AUTHOR_ENV
else
  author_env="$HOME/.agents/author.env"
fi
if [ ! -f "$author_env" ]; then
  fail_check 'commit identity' "missing file $author_env"
elif [ -z "$node_path" ]; then
  fail_check 'commit identity' 'node is required to check author.env variables'
elif [ -z "$bash_path" ]; then
  fail_check 'commit identity' 'bash is required to check author.env variables'
else
  expected_names=$(node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const scriptDirectory = path.dirname(process.argv[1]);
    const examplePath = path.resolve(scriptDirectory, "../../developer-subagents/author.env.example");
    const expectedNames = [...fs.readFileSync(examplePath, "utf8").matchAll(/^\s*export\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/gm)]
      .map(([, name]) => name);
    process.stdout.write(expectedNames.join(" "));
  ' "$0" 2>/dev/null)
  if [ -z "$expected_names" ]; then
    fail_check 'commit identity' 'cannot read required variables from author.env.example'
  elif ! missing_names=$(env -i "$bash_path" -c '
    set -a
    . "$1" >/dev/null 2>&1
    missing_names=
    for required_name in "${@:2}"; do
      if [ -z "${!required_name}" ]; then
        [ -z "$missing_names" ] || missing_names="$missing_names, "
        missing_names="$missing_names$required_name"
      fi
    done
    printf "%s" "$missing_names"
  ' _ "$author_env" $expected_names 2>/dev/null); then
    fail_check 'commit identity' 'could not check author.env variables'
  elif [ -z "$missing_names" ]; then
    printf 'ok commit identity: %s (author.env.example variables set)\n' "$author_env"
  else
    fail_check 'commit identity' "empty or missing $missing_names"
  fi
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
    warn_check "tool $developer_cli" 'missing'
  fi
done
if [ "$developer_cli_found" -eq 0 ]; then
  fail_check 'developer CLIs' 'none found'
fi

docker_path=$(command -v docker 2>/dev/null) || docker_path=
if [ -z "$docker_path" ]; then
  warn_check 'tool docker' 'missing'
else
  printf 'ok tool docker: %s\n' "$docker_path"
fi

npx_path=$(command -v npx 2>/dev/null) || npx_path=
if [ -z "$npx_path" ]; then
  warn_check 'playwright browsers' 'npx is missing'
else
  playwright_output=$(timeout 10 npx --no-install playwright install --list 2>/dev/null)
  playwright_status=$?
  if [ "$playwright_status" -ne 0 ]; then
    warn_check 'playwright browsers' 'npx playwright could not list installed browsers'
  else
    playwright_browsers=$(printf '%s\n' "$playwright_output" | node -e '
      const output = require("node:fs").readFileSync(0, "utf8");
      const browsers = new Set();
      for (const line of output.split(/\r?\n/)) {
        const browser = line.trim().match(/(?:^|\/)(chromium|firefox|webkit)(?:[-_][^\/\s]*)?$/)?.[1];
        if (browser) browsers.add(browser);
      }
      process.stdout.write([...browsers].join(", "));
    ' 2>/dev/null)
    playwright_parse_status=$?
    if [ "$playwright_parse_status" -ne 0 ]; then
      warn_check 'playwright browsers' 'cannot parse installed browser list'
    elif [ -z "$playwright_browsers" ]; then
      warn_check 'playwright browsers' 'none installed'
    else
      printf 'ok playwright browsers: %s\n' "$playwright_browsers"
    fi
  fi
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