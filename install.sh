#!/usr/bin/env bash
# install.sh — copies skills for agents without plugin support (OpenCode, raw setups), developer harness plugins,
# path-scoped Claude rules for one project, and the Codex compliance reviewer (Codex plugins cannot ship agents).
#
# Usage: ./install.sh [--target DIR] [--claude-rules] [--junie] [--antigravity] [--developers] [--codex-agents]
#   --target DIR     project to install into (default: current directory)
#   --claude-rules   also write .claude/rules/<skill>.md with `paths` frontmatter from
#                    plugins/agents/guidelines.json, so Claude Code loads them by path
#   --junie          replace this plugin's copy in ${JUNIE_HOME:-~/.junie}/extensions/github-ivanov-gv-agents/agents
#   --antigravity    install plugins/agents from HEAD with `agy plugin install` (requires agy)
#   --developers     install Junie, Antigravity and the Codex compliance reviewer
#   --codex-agents   install the Codex compliance_reviewer agent into ${CODEX_HOME:-~/.codex}/agents
#                    (personal, every project); when used alone, skips everything else
#
# Copies skills and their references to DIR/.agents/skills/, plus the docs index to DIR/.agents/docs/. Safe to re-run; overwrites only files it owns.

set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLUGIN_DIR="${REPO_DIR}/plugins/agents"
TARGET_DIR="${PWD}"
CLAUDE_RULES=0
CODEX_AGENTS=0
JUNIE=0
ANTIGRAVITY=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target) TARGET_DIR="$2"; shift 2 ;;
    --claude-rules) CLAUDE_RULES=1; shift ;;
    --codex-agents) CODEX_AGENTS=1; shift ;;
    --junie) JUNIE=1; shift ;;
    --antigravity) ANTIGRAVITY=1; shift ;;
    --developers) JUNIE=1; ANTIGRAVITY=1; CODEX_AGENTS=1; shift ;;
    -h|--help) sed -n '2,13p' "$0"; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

install_codex_agents() {
  local agents_dir="${CODEX_HOME:-${HOME}/.codex}/agents"
  mkdir -p "${agents_dir}"
  cp "${PLUGIN_DIR}"/codex/agents/*.toml "${agents_dir}/"
  echo "  [codex agent] compliance_reviewer -> ${agents_dir}/compliance-reviewer.toml"
  echo "Done. It uses the compliance-review skill, so keep the agents plugin installed in Codex."
}

if [[ "${CODEX_AGENTS}" == 1 && "${JUNIE}" == 0 && "${ANTIGRAVITY}" == 0 ]]; then
  install_codex_agents
  exit 0
fi

if [[ "${ANTIGRAVITY}" == 1 ]] && ! command -v agy >/dev/null 2>&1; then
  echo "agy not found; install the Antigravity CLI before using --antigravity" >&2
  exit 1
fi

if [[ "${JUNIE}" == 1 ]]; then
  junie_extension_dir="${JUNIE_HOME:-${HOME}/.junie}/extensions/github-ivanov-gv-agents"
  junie_plugin_dir="${junie_extension_dir}/agents"
  mkdir -p "${junie_extension_dir}"
  junie_staging_dir="$(mktemp -d "${junie_extension_dir}/.agents.XXXXXXXX")"
  trap 'rm -rf -- "${junie_staging_dir}"' EXIT
  cp -R "${PLUGIN_DIR}/." "${junie_staging_dir}/"
  junie_previous_dir="${junie_extension_dir}/.agents.previous"
  rm -rf -- "${junie_previous_dir}"
  [[ -e "${junie_plugin_dir}" ]] && mv "${junie_plugin_dir}" "${junie_previous_dir}"
  if ! mv "${junie_staging_dir}" "${junie_plugin_dir}"; then
    [[ -e "${junie_previous_dir}" ]] && mv "${junie_previous_dir}" "${junie_plugin_dir}"
    exit 1
  fi
  rm -rf -- "${junie_previous_dir}"
  trap - EXIT
  echo "  [junie] ${junie_plugin_dir}"
fi

if [[ "${ANTIGRAVITY}" == 1 ]]; then
  antigravity_archive_dir="$(mktemp -d)"
  trap 'rm -rf -- "${antigravity_archive_dir}"' EXIT
  git -C "${REPO_DIR}" archive HEAD plugins/agents | tar -x -C "${antigravity_archive_dir}"
  agy plugin install "${antigravity_archive_dir}/plugins/agents"
  rm -rf -- "${antigravity_archive_dir}"
  trap - EXIT
  echo "  [antigravity] installed plugins/agents from HEAD"
fi

if [[ "${CODEX_AGENTS}" == 1 ]]; then
  install_codex_agents
fi

if [[ "${JUNIE}" == 1 || "${ANTIGRAVITY}" == 1 ]]; then
  echo "Done."
  exit 0
fi

echo "Installing ivanov-gv/agents skills into: ${TARGET_DIR}"

for skill_dir in "${PLUGIN_DIR}"/skills/*/; do
  name="$(basename "${skill_dir}")"
  dest="${TARGET_DIR}/.agents/skills/${name}"
  mkdir -p "${dest}"
  cp -R "${skill_dir}." "${dest}/"
  echo "  [skill] ${name} -> ${dest}/SKILL.md"
done

# Reference files are copied with each skill above; copy the docs index.
mkdir -p "${TARGET_DIR}/.agents/docs"
cp -R "${PLUGIN_DIR}/docs/." "${TARGET_DIR}/.agents/docs/"
echo "  [docs]  -> ${TARGET_DIR}/.agents/docs"
# compliance-review links ../../guidelines.json for the skills' path scopes.
cp "${PLUGIN_DIR}/guidelines.json" "${TARGET_DIR}/.agents/guidelines.json"

if [[ "${CLAUDE_RULES}" == 1 ]]; then
  node - "${PLUGIN_DIR}" "${TARGET_DIR}/.claude/rules" <<'EOF'
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');
const [plugin, out] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(path.join(plugin, 'guidelines.json'), 'utf8'));
const target = path.resolve(out, '../..');
const gitProject = spawnSync('git', ['-C', target, 'rev-parse', '--is-inside-work-tree'], {stdio: 'ignore'});
const trackedFileBasenames = gitProject.status === 0
  ? new Set(execFileSync('git', ['-C', target, 'ls-files', '-z'], {encoding: 'utf8'})
    .split('\0').filter(Boolean).map(trackedPath => path.posix.basename(trackedPath)))
  : null;
fs.mkdirSync(out, {recursive: true});
for (const g of config.guidelines) {
  if (!g.paths?.length) continue;
  if ((g.requires ?? []).some(requiredFile => trackedFileBasenames
    ? !trackedFileBasenames.has(path.posix.basename(requiredFile))
    : !fs.existsSync(path.join(target, requiredFile)))) continue;
  const body = fs.readFileSync(path.join(plugin, 'skills', g.skill, 'SKILL.md'), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '')
    .replace(/\]\(references\/([^\s)]+)\)/g, (_, reference) => `](../../.agents/skills/${g.skill}/references/${reference})`)
    .replace(/\]\(\.\.\/([a-z0-9-]+)\/references\/([^\s)]+)\)/g, (_, skill, reference) => `](../../.agents/skills/${skill}/references/${reference})`); // rules live in .claude/rules/
  const rule = ['---', 'paths:', ...g.paths.map(p => `  - "${p}"`), '---',
    `<!-- Installed from ivanov-gv/agents skills/${g.skill}. Re-run install.sh --claude-rules to update. -->`, body.trimStart()].join('\n');
  const file = path.join(out, `agents-${g.skill}.md`);
  fs.writeFileSync(file, rule);
  console.log(`  [rule]  ${g.skill} -> ${file}`);
}
EOF
fi

echo
echo "Done. Point your agent at .agents/skills if it does not discover it automatically."
