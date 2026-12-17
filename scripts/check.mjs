#!/usr/bin/env node
// Repository checks: node scripts/check.mjs (run before committing).
// - every skill has name (= directory) and a non-empty one-line description
// - guidelines.json (path scopes for install.sh --claude-rules) references existing skills with bounded sizes
// - Claude and Codex manifests agree on name/version/description; both marketplaces point at the plugin
// - AGENTS.md/README.md mention every skill, so docs cannot silently go stale
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const plugin = path.join(root, 'plugins/agents');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const json = f => JSON.parse(read(f));
const problems = [];
const fail = msg => problems.push(msg);

const skills = fs.readdirSync(path.join(plugin, 'skills'), {withFileTypes: true}).filter(e => e.isDirectory()).map(e => e.name).sort();
for (const skill of skills) {
  const file = `plugins/agents/skills/${skill}/SKILL.md`;
  const fm = read(file).match(/^---\n([\s\S]*?)\n---\n/);
  if (!fm) { fail(`${file}: missing YAML frontmatter`); continue; }
  const fields = Object.fromEntries(fm[1].split('\n').map(l => l.match(/^(\w[\w-]*):\s*(.*)$/)).filter(Boolean).map(m => [m[1], m[2]]));
  if (fields.name !== skill) fail(`${file}: name must be "${skill}"`);
  const desc = (fields.description || '').replace(/^"|"$/g, '');
  if (!desc) fail(`${file}: description is required; agents choose skills by it`);
  if (desc.length > 1024) fail(`${file}: description over 1024 characters`);
  if (/: /.test(fields.description || '') && !/^".*"$/.test(fields.description)) fail(`${file}: quote descriptions containing ": "`);
  for (const key of Object.keys(fields)) if (!['name', 'description'].includes(key)) fail(`${file}: unsupported frontmatter field "${key}"`);
}

const config = json('plugins/agents/guidelines.json');
const seen = new Set();
for (const g of config.guidelines) {
  if (!skills.includes(g.skill)) fail(`guidelines.json: unknown skill ${g.skill}`);
  if (seen.has(g.skill)) fail(`guidelines.json: duplicate skill ${g.skill}`);
  seen.add(g.skill);
  if (!g.paths?.length) fail(`guidelines.json: ${g.skill} has no paths`);
  for (const key of Object.keys(g)) if (!['skill', 'paths', 'requires'].includes(key)) fail(`guidelines.json: ${g.skill} has unsupported field "${key}"`);
  const size = skills.includes(g.skill) ? fs.statSync(path.join(plugin, 'skills', g.skill, 'SKILL.md')).size : 0;
  if (size > config.limits.guidelineMaxBytes) fail(`skills/${g.skill}: ${size} bytes exceeds ${config.limits.guidelineMaxBytes}; .claude/rules load it whole, so split or trim it`);
}

const claude = json('plugins/agents/.claude-plugin/plugin.json');
const codex = json('plugins/agents/.codex-plugin/plugin.json');
for (const key of ['name', 'version', 'description']) if (claude[key] !== codex[key]) fail(`plugin.json ${key} differs between .claude-plugin and .codex-plugin`);
if (codex.skills !== './skills/') fail('.codex-plugin/plugin.json: skills must be "./skills/" (directory discovery, no hand-maintained list)');
const claudeMarket = json('.claude-plugin/marketplace.json');
const codexMarket = json('.agents/plugins/marketplace.json');
if (claudeMarket.plugins[0]?.source !== './plugins/agents') fail('.claude-plugin/marketplace.json: source must be ./plugins/agents');
if (codexMarket.plugins[0]?.source?.path !== './plugins/agents') fail('.agents/plugins/marketplace.json: source.path must be ./plugins/agents');
if (claudeMarket.name !== codexMarket.name) fail('marketplace names differ between Claude and Codex');

const hooksFile = 'plugins/agents/hooks/hooks.json';
let hooks = {};
if (!fs.existsSync(path.join(root, hooksFile))) {
  fail(`${hooksFile}: missing`);
} else {
  try {
    hooks = json(hooksFile);
  } catch {
    fail(`${hooksFile}: invalid JSON`);
  }
}
const hookPaths = JSON.stringify(hooks).matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^"\\\s]+)/g);
for (const [, script] of hookPaths) {
  if (!fs.existsSync(path.join(plugin, script))) fail(`${hooksFile}: missing hook script ${script}`);
}

// Compliance reviewer: a Claude plugin agent and a Codex agent file (Codex plugins cannot ship agents), both read-only wrappers of the skill.
const reviewerMd = read('plugins/agents/agents/compliance-reviewer.md');
const agentFm = reviewerMd.match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
if (!/^name: compliance-reviewer$/m.test(agentFm) || !/^description: \S/m.test(agentFm)) fail('agents/compliance-reviewer.md: needs name and description');
const agentTools = agentFm.match(/^tools: (.+)$/m)?.[1].split(',').map(t => t.trim()) ?? [];
if (!agentTools.includes('Skill') || agentTools.some(t => ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(t))) fail('agents/compliance-reviewer.md: tools must include Skill and no editing tools');
if (!reviewerMd.includes('agents:compliance-review')) fail('agents/compliance-reviewer.md: must load the agents:compliance-review skill');
const reviewerToml = read('plugins/agents/codex/agents/compliance-reviewer.toml');
for (const key of ['name', 'description', 'developer_instructions']) if (!new RegExp(`^${key} = `, 'm').test(reviewerToml)) fail(`codex/agents/compliance-reviewer.toml: missing ${key}`);
if (!reviewerToml.includes('compliance-review skill')) fail('codex/agents/compliance-reviewer.toml: must use the compliance-review skill');
if (!skills.includes('compliance-review')) fail('skills/compliance-review is missing');

// Docs: every doc is indexed, names its rules skill, and every relative link in skills/docs resolves.
const walk = dir => fs.readdirSync(dir, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
const docsDir = path.join(plugin, 'docs');
const docs = walk(docsDir).filter(f => f.endsWith('.md') && path.basename(f) !== 'README.md').map(f => path.relative(docsDir, f));
const docsIndex = fs.readFileSync(path.join(docsDir, 'README.md'), 'utf8');
for (const doc of docs) {
  if (!docsIndex.includes(`](${doc})`)) fail(`docs/README.md: does not index ${doc}`);
  const fm = fs.readFileSync(path.join(docsDir, doc), 'utf8').match(/^---\n([\s\S]*?)\n---\n/);
  if (!fm || !/^summary: \S/m.test(fm[1]) || !/^rules: \S/m.test(fm[1]) || !/^updated: \d{4}-\d{2}-\d{2}$/m.test(fm[1])) fail(`docs/${doc}: frontmatter needs summary, rules and updated`);
  const rules = fm?.[1].match(/^rules: (.+)$/m)?.[1];
  if (rules && !fs.existsSync(path.resolve(docsDir, path.dirname(doc), rules))) fail(`docs/${doc}: rules points to missing ${rules}`);
}
const slug = h => h.toLowerCase().trim().replace(/[^\w\- ]/g, '').replace(/ /g, '-');
for (const file of [...walk(path.join(plugin, 'skills')), ...walk(docsDir)].filter(f => f.endsWith('.md'))) {
  const text = fs.readFileSync(file, 'utf8').replace(/```[\s\S]*?```/g, '');
  for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^[a-z]+:/i.test(m[1])) continue;
    const [target, anchor] = m[1].split('#');
    const abs = target ? path.resolve(path.dirname(file), target) : file;
    const rel = path.relative(root, file);
    if (!fs.existsSync(abs)) { fail(`${rel}: broken link ${m[1]}`); continue; }
    if (anchor && !fs.readFileSync(abs, 'utf8').split('\n').some(l => /^#+ /.test(l) && slug(l.replace(/^#+ /, '')) === anchor)) fail(`${rel}: missing anchor #${anchor} in ${target}`);
  }
}
const linkedDocs = new Set(walk(path.join(plugin, 'skills')).flatMap(f => [...fs.readFileSync(f, 'utf8').matchAll(/\]\(\.\.\/\.\.\/docs\/([^)#]+)/g)].map(m => m[1])));
for (const doc of docs) if (!linkedDocs.has(doc) && !docs.some(d => fs.readFileSync(path.join(docsDir, d), 'utf8').includes(path.basename(doc)) && d !== doc)) fail(`docs/${doc}: not linked from any skill or doc`);

for (const doc of ['AGENTS.md', 'README.md']) {
  const text = read(doc);
  for (const skill of skills) if (!text.includes(`\`${skill}\``)) fail(`${doc}: does not mention skill \`${skill}\``);
}

const shellScripts = [path.join(root, 'install.sh'), ...walk(path.join(plugin, 'skills')).filter(f => f.endsWith('.sh'))];
shellScripts.push(...walk(path.join(plugin, 'hooks')).filter(f => f.endsWith('.sh')));
for (const script of shellScripts) {
  const sh = spawnSync('bash', ['-n', script], {stdio: 'inherit'});
  if (sh.status !== 0) fail(`${path.relative(root, script)}: shell syntax check failed`);
}

const checklistScript = path.join(plugin, 'hooks/brief-checklist.sh');
const longCommand = ['/p/run-junie.sh wt log "t"', 'x'.repeat(100 * 1024)].join('\n');
const checklistFixtures = [
  [longCommand, true],
  ['"$HOME/x/run-junie.sh" wt log t', true],
  ["'/p/run-junie.sh' wt log t", true],
  ['env /p/run-junie.sh wt log t', true],
  ['nohup /p/run-junie.sh wt log t', true],
  ['time /p/run-junie.sh wt log t', true],
  ['exec /p/run-junie.sh wt log t', true],
  ['bash -x /p/run-junie.sh wt log t', true],
  ['sh -x /p/run-junie.sh wt log t', true],
  ["exec env nohup time bash -x '/p/run-junie.sh' wt log t", true],
  ['AGENTS_LOG_DIR="/tmp/a b" /p/run-junie.sh wt log t', true],
  ['~/x/scripts/run-junie.sh wt log "task"', true],
  ['MODEL=a bash /p/run-agy.sh wt log "t"', true],
  ['MODEL=x nohup /p/run-agy.sh wt log t', true],
  ['bash -x -e /p/run-junie.sh wt log t', true],
  ['cd wt && /p/run-opencode.sh wt m log "t"', true],
  ['echo start\n/p/run-junie.sh wt log "task"', true],
  ['bash -n scripts/run-junie.sh', false],
  ['sh -n scripts/run-junie.sh', false],
  ['git show origin/main:plugins/x/scripts/run-junie.sh', false],
  ['grep -n run-agy.sh notes.md', false],
  ['echo "see run-junie.sh later"', false],
];
const fixtureLabel = command => command.length > 200 ? `${command.slice(0, 200)}…` : command;
for (const [command, shouldFire] of checklistFixtures) {
  const label = JSON.stringify(fixtureLabel(command));
  const result = spawnSync('bash', [checklistScript], {
    input: JSON.stringify({tool_input: {command}}),
    encoding: 'utf8',
  });
  if (result.error || result.status !== 0) {
    fail(`hooks/brief-checklist.sh: fixture failed to run for ${label}: ${result.error ?? `exit ${result.status}`}`);
    continue;
  }
  const fired = result.stdout.includes('Size the step');
  if (fired !== shouldFire) fail(`hooks/brief-checklist.sh: ${label} should ${shouldFire ? 'fire' : 'stay silent'}`);
  if (shouldFire) {
    let output;
    try {
      output = JSON.parse(result.stdout);
    } catch {
      fail(`hooks/brief-checklist.sh: ${label} must return valid JSON`);
      continue;
    }
    const hookOutput = output.hookSpecificOutput;
    if (hookOutput?.hookEventName !== 'PreToolUse') fail(`hooks/brief-checklist.sh: ${label} must identify PreToolUse`);
    const context = hookOutput?.additionalContext;
    if (typeof context !== 'string' || !context.includes('## Size the step')) fail(`hooks/brief-checklist.sh: ${label} must include "## Size the step"`);
    if (typeof context !== 'string' || !context.includes('## Write the task')) fail(`hooks/brief-checklist.sh: ${label} must include "## Write the task"`);
    if (typeof context === 'string' && context.includes('## Review by evidence')) fail(`hooks/brief-checklist.sh: ${label} must not include "## Review by evidence"`);
  }
  if (!shouldFire && result.stdout !== '') fail(`hooks/brief-checklist.sh: ${label} should produce no output`);
}

if (problems.length) {
  console.error(problems.map(p => `check: ${p}`).join('\n'));
  process.exit(1);
}
console.log(`check: OK (${skills.length} skills, ${config.guidelines.length} path-scoped)`);
