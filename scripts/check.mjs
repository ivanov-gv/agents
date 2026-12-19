#!/usr/bin/env node
// Repository checks: node scripts/check.mjs (run before committing).
// - every skill has name (= directory) and a non-empty one-line description
// - guidelines.json references existing skills; every SKILL.md stays within skillMaxBytes
// - Rules sections use unique IDs, and Markdown cites only defined IDs
// - Claude and Codex manifests agree on name/version/description; both marketplaces point at the plugin
// - AGENTS.md/README.md mention every skill, so docs cannot silently go stale
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const plugin = path.join(root, 'plugins/agents');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const json = f => JSON.parse(read(f));
const config = json('plugins/agents/guidelines.json');
const problems = [];
const fail = msg => problems.push(msg);
const makeJuniePatchPayload = (projectPath, patch) => ({
  cwd: os.homedir(),
  project_path: projectPath,
  tool_name: 'apply_patch',
  tool_input: {patch},
});

function collectRuleIds(skillTexts) {
  const ruleProblems = [];
  const ruleIds = new Map();
  const prefixSkills = new Map();
  let ruleCount = 0;

  for (const [skill, text] of Object.entries(skillTexts)) {
    const file = `plugins/agents/skills/${skill}/SKILL.md`;
    const lines = text.split('\n');
    let skillPrefix;
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      if (!/^## Rules\s*$/.test(lines[lineIndex])) continue;
      for (let sectionIndex = lineIndex + 1; sectionIndex < lines.length && !/^#{1,2} /.test(lines[sectionIndex]); sectionIndex++) {
        const line = lines[sectionIndex];
        if (!line.trim() || line.startsWith('  ')) continue;
        const rule = line.match(/^- \*\*([A-Z]+(?:-[A-Z]+)*)-([1-9]\d*)\*\* \S/);
        if (!rule) {
          ruleProblems.push(`${file}:${sectionIndex + 1}: invalid Rules line: ${JSON.stringify(line)}`);
          continue;
        }

        const [, prefix, number] = rule;
        const id = `${prefix}-${number}`;
        ruleCount++;
        if (skillPrefix && skillPrefix !== prefix) ruleProblems.push(`${file}:${sectionIndex + 1}: skill uses multiple rule prefixes "${skillPrefix}" and "${prefix}"`);
        skillPrefix ??= prefix;
        const prefixOwner = prefixSkills.get(prefix);
        if (prefixOwner && prefixOwner !== skill) ruleProblems.push(`${file}:${sectionIndex + 1}: rule prefix "${prefix}" is shared by skills "${prefixOwner}" and "${skill}"`);
        else prefixSkills.set(prefix, skill);
        if (ruleIds.has(id)) ruleProblems.push(`${file}:${sectionIndex + 1}: rule ID "${id}" is also defined at ${ruleIds.get(id)}`);
        else ruleIds.set(id, `${file}:${sectionIndex + 1}`);
      }
    }
  }

  return {ruleProblems, ruleIds, prefixSkills, ruleCount};
}

function findUndefinedCitations(skillTexts, docTexts, ruleIds, prefixSkills) {
  const ruleProblems = [];
  const citationFiles = [
    ...Object.entries(skillTexts).map(([skill, text]) => [`plugins/agents/skills/${skill}/SKILL.md`, text]),
    ...Object.entries(docTexts),
  ];
  for (const [file, text] of citationFiles) {
    const prose = text.replace(/```[\s\S]*?(?:```|$)/g, match => match.replace(/[^\n]/g, ' '));
    for (const match of prose.matchAll(/\b([A-Z]+(?:-[A-Z]+)*)-([1-9]\d*)\b/g)) {
      const [, prefix, number] = match;
      const id = `${prefix}-${number}`;
      if (prefixSkills.has(prefix) && !ruleIds.has(id)) {
        const line = prose.slice(0, match.index).split('\n').length;
        ruleProblems.push(`${file}:${line}: cites undefined rule ID "${id}"`);
      }
    }
  }

  return ruleProblems;
}

function checkRuleIds(skillTexts, docTexts) {
  const definitions = collectRuleIds(skillTexts);
  const citationProblems = findUndefinedCitations(skillTexts, docTexts, definitions.ruleIds, definitions.prefixSkills);
  return {problems: [...definitions.ruleProblems, ...citationProblems], ruleCount: definitions.ruleCount};
}

const skills = fs.readdirSync(path.join(plugin, 'skills'), {withFileTypes: true}).filter(e => e.isDirectory()).map(e => e.name).sort();
for (const skill of skills) {
  const file = `plugins/agents/skills/${skill}/SKILL.md`;
  const skillText = read(file);
  const size = Buffer.byteLength(skillText, 'utf8');
  if (size > config.limits.skillMaxBytes) fail(`skills/${skill}: ${size} bytes exceeds ${config.limits.skillMaxBytes}; split it or move examples to docs`);
  const fm = skillText.match(/^---\n([\s\S]*?)\n---\n/);
  if (!fm) { fail(`${file}: missing YAML frontmatter`); continue; }
  const fields = Object.fromEntries(fm[1].split('\n').map(l => l.match(/^(\w[\w-]*):\s*(.*)$/)).filter(Boolean).map(m => [m[1], m[2]]));
  if (fields.name !== skill) fail(`${file}: name must be "${skill}"`);
  const desc = (fields.description || '').replace(/^"|"$/g, '');
  if (!desc) fail(`${file}: description is required; agents choose skills by it`);
  if (desc.length > 1024) fail(`${file}: description over 1024 characters`);
  if (/: /.test(fields.description || '') && !/^".*"$/.test(fields.description)) fail(`${file}: quote descriptions containing ": "`);
  for (const key of Object.keys(fields)) if (!['name', 'description'].includes(key)) fail(`${file}: unsupported frontmatter field "${key}"`);
}

const seen = new Set();
for (const g of config.guidelines) {
  if (!skills.includes(g.skill)) fail(`guidelines.json: unknown skill ${g.skill}`);
  if (seen.has(g.skill)) fail(`guidelines.json: duplicate skill ${g.skill}`);
  seen.add(g.skill);
  if (!g.paths?.length) fail(`guidelines.json: ${g.skill} has no paths`);
  for (const key of Object.keys(g)) if (!['skill', 'paths', 'requires'].includes(key)) fail(`guidelines.json: ${g.skill} has unsupported field "${key}"`);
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
const preToolUseHooks = hooks.hooks?.PreToolUse ?? [];
if (!preToolUseHooks.some(entry => entry.hooks?.some(hook => hook.command?.includes('/hooks/brief-checklist.sh')))) {
  fail(`${hooksFile}: must keep the brief-checklist hook`);
}
const writeMatcher = 'Write|Edit|MultiEdit|NotebookEdit|apply_patch';
for (const matcher of ['Bash', writeMatcher]) {
  const guardHook = preToolUseHooks.find(entry => entry.matcher === matcher &&
    entry.hooks?.some(hook => hook.command === 'node "${CLAUDE_PLUGIN_ROOT}/hooks/developer-guard.mjs"'));
  if (!guardHook) fail(`${hooksFile}: must run developer-guard.mjs for ${matcher}`);
}
for (const [matcher, script] of [
  ['Bash', 'destructive-gate.mjs'],
  [writeMatcher, 'config-protection.mjs'],
]) {
  const registeredHook = preToolUseHooks.find(entry => entry.matcher === matcher &&
    entry.hooks?.some(hook => hook.command === `node "\${CLAUDE_PLUGIN_ROOT}/hooks/${script}"`));
  if (!registeredHook) fail(`${hooksFile}: must run ${script} for ${matcher}`);
}
const sessionStartHooks = hooks.hooks?.SessionStart ?? [];
if (!sessionStartHooks.some(entry => entry.matcher === 'compact' &&
    entry.hooks?.some(hook => hook.command === 'node "${CLAUDE_PLUGIN_ROOT}/hooks/session-limits.mjs"'))) {
  fail(`${hooksFile}: must run session-limits.mjs for compact SessionStart`);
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

// Docs and skill references: every file is indexed, names its rules skill, and every relative link resolves.
const walk = dir => fs.readdirSync(dir, {withFileTypes: true}).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
const docsDir = path.join(plugin, 'docs');
const skillsDir = path.join(plugin, 'skills');
const docs = walk(docsDir).filter(f => f.endsWith('.md') && path.basename(f) !== 'README.md');
const references = skills.flatMap(skill => {
  const referenceDir = path.join(skillsDir, skill, 'references');
  return fs.existsSync(referenceDir) ? walk(referenceDir).filter(f => f.endsWith('.md')) : [];
});
const documentationFiles = [...docs, ...references];
const markdownDocs = walk(docsDir).filter(f => f.endsWith('.md')).map(f => path.relative(docsDir, f));
const skillDocs = walk(skillsDir).filter(f => f.endsWith('.md') && path.basename(f) !== 'SKILL.md').map(f => path.relative(plugin, f));
const skillTexts = Object.fromEntries(skills.map(skill => [skill, read(`plugins/agents/skills/${skill}/SKILL.md`)]));
const docTexts = Object.fromEntries([
  ...markdownDocs.map(doc => [`plugins/agents/docs/${doc}`, fs.readFileSync(path.join(docsDir, doc), 'utf8')]),
  ...skillDocs.map(doc => [`plugins/agents/${doc}`, fs.readFileSync(path.join(plugin, doc), 'utf8')]),
  ['AGENTS.md', read('AGENTS.md')],
  ['README.md', read('README.md')],
  ['plugins/agents/agents/compliance-reviewer.md', reviewerMd],
  ['plugins/agents/codex/agents/compliance-reviewer.toml', reviewerToml],
]);
const ruleCheck = checkRuleIds(skillTexts, docTexts);
for (const problem of ruleCheck.problems) fail(problem);

const ruleFixtures = [
  {
    name: 'bullet without ID',
    skills: {fixture: '## Rules\n- A rule without an ID\n'},
    docs: {},
    expected: 'invalid Rules line: "- A rule without an ID"',
  },
  {
    name: 'leading-zero ID',
    skills: {fixture: '## Rules\n- **GO-ERR-01** Invalid ID\n'},
    docs: {},
    expected: 'invalid Rules line: "- **GO-ERR-01** Invalid ID"',
  },
  {
    name: 'lowercase ID',
    skills: {fixture: '## Rules\n- **go-err-1** Invalid ID\n'},
    docs: {},
    expected: 'invalid Rules line: "- **go-err-1** Invalid ID"',
  },
  {
    name: 'two prefixes in one skill',
    skills: {fixture: '## Rules\n- **GO-ERR-1** First\n- **GO-HTTP-1** Second\n'},
    docs: {},
    expected: 'skill uses multiple rule prefixes',
  },
  {
    name: 'one prefix in two skills',
    skills: {
      first: '## Rules\n- **GO-ERR-1** First\n',
      second: '## Rules\n- **GO-ERR-2** Second\n',
    },
    docs: {},
    expected: 'rule prefix "GO-ERR" is shared by skills',
  },
  {
    name: 'duplicate ID',
    skills: {fixture: '## Rules\n- **GO-ERR-1** First\n- **GO-ERR-1** Duplicate\n'},
    docs: {},
    expected: 'rule ID "GO-ERR-1" is also defined',
  },
  {
    name: 'prose inside Rules',
    skills: {fixture: '## Rules\nThis is not a rule\n'},
    docs: {},
    expected: 'invalid Rules line: "This is not a rule"',
  },
  {
    name: 'cited unknown ID',
    skills: {fixture: '## Rules\n- **GO-ERR-1** Defined\n'},
    docs: {'docs/reference': 'See GO-ERR-99.\n'},
    expected: 'cites undefined rule ID "GO-ERR-99"',
  },
  {
    name: 'valid section and document citations',
    skills: {fixture: '## Rules\n- **GO-ERR-1** Defined\n  Continuation.\n'},
    docs: {'docs/reference': '## GO-ERR-1: x\nUTF-8\n```\nGO-ERR-99\n```\n'},
    expected: '',
  },
];
for (const fixture of ruleFixtures) {
  const result = checkRuleIds(fixture.skills, fixture.docs);
  if (fixture.expected && (result.problems.length !== 1 || !result.problems[0].includes(fixture.expected))) {
    fail(`checkRuleIds fixture "${fixture.name}" did not fail as expected: ${result.problems.join('; ') || 'no findings'}`);
  } else if (!fixture.expected && result.problems.length) {
    fail(`checkRuleIds fixture "${fixture.name}" unexpectedly failed: ${result.problems.join('; ')}`);
  }
}

const selectRulesScript = path.join(plugin, 'skills/developer-subagents/scripts/select-rules.mjs');
const developerRules = read('plugins/agents/skills/developer-subagents/developer-rules.md');
const selectRulesFixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-select-rules-fixtures-'));
const projectWithoutGoModule = path.join(selectRulesFixtureDirectory, 'without-go-module');
const projectWithGoModule = path.join(selectRulesFixtureDirectory, 'with-go-module');
const projectWithNestedGoModule = path.join(selectRulesFixtureDirectory, 'with-nested-go-module');
const projectWithOtherGoModule = path.join(selectRulesFixtureDirectory, 'with-other-go-module');
const projectWithGuidelines = path.join(selectRulesFixtureDirectory, 'with-guidelines');
const invalidGuidelineProjects = [];
const invalidGuidelineSourceProjects = [];
const invalidGuidelineManifestLinkProjects = [];
const specialGoPath = 'dir with space/Zürich.go';
const nulPathsFile = path.join(selectRulesFixtureDirectory, 'nul-paths.txt');
const newlinePathsFile = path.join(selectRulesFixtureDirectory, 'newline-paths.txt');
fs.mkdirSync(projectWithoutGoModule);
fs.mkdirSync(projectWithGoModule);
fs.writeFileSync(path.join(projectWithGoModule, 'go.mod'), 'module fixture\n');
const projectGuidelineDirectory = path.join(projectWithGuidelines, '.agents');
fs.mkdirSync(projectGuidelineDirectory, {recursive: true});
fs.mkdirSync(path.join(projectWithGuidelines, 'a'));
fs.mkdirSync(path.join(projectWithGuidelines, 'docs'));
fs.writeFileSync(path.join(projectWithGuidelines, 'a/go.mod'), 'module fixture\n');
fs.writeFileSync(path.join(projectWithGuidelines, 'docs/go.md'), 'Go project rules\n');
fs.writeFileSync(path.join(projectWithGuidelines, 'docs/py.md'), 'Python project rules\n');
fs.writeFileSync(path.join(projectGuidelineDirectory, 'guidelines-data.json'), JSON.stringify({guidelines: [
  {source: 'docs/go.md', paths: ['**/*.go'], requires: ['go.mod']},
  {source: 'docs/py.md', paths: ['**/*.py']},
]}));
fs.symlinkSync('guidelines-data.json', path.join(projectGuidelineDirectory, 'guidelines.json'));
for (const [name, manifestContents, sourceExists] of [
  ['bad-json', '{', false],
  ['missing-source', JSON.stringify({guidelines: [{paths: ['**/*.go']}] }), false],
  ['missing-paths', JSON.stringify({guidelines: [{source: 'docs/go.md'}] }), true],
  ['source-not-found', JSON.stringify({guidelines: [{source: 'docs/missing.md', paths: ['**/*.go']}] }), false],
]) {
  const projectDirectory = path.join(selectRulesFixtureDirectory, name);
  const agentsDirectory = path.join(projectDirectory, '.agents');
  fs.mkdirSync(agentsDirectory, {recursive: true});
  if (sourceExists) {
    fs.mkdirSync(path.join(projectDirectory, 'docs'));
    fs.writeFileSync(path.join(projectDirectory, 'docs/go.md'), 'Project Go rules\n');
  }
  fs.writeFileSync(path.join(agentsDirectory, 'guidelines.json'), manifestContents);
  invalidGuidelineProjects.push({name, projectDirectory});
}
fs.writeFileSync(path.join(selectRulesFixtureDirectory, 'x.md'), 'Outside project source\n');
const invalidSourceFixtures = [
  ['source-parent-traversal', '../x.md', false],
  ['source-absolute', '/etc/hostname', false],
  ['source-directory', 'docs/rules', true],
  ['source-whitespace', 'docs/a b.md', true],
  ['source-newline', 'docs/rules\n.md', true],
];
for (const [name, source, createSource] of invalidSourceFixtures) {
  const projectDirectory = path.join(selectRulesFixtureDirectory, name);
  const agentsDirectory = path.join(projectDirectory, '.agents');
  fs.mkdirSync(agentsDirectory, {recursive: true});
  if (createSource) {
    const sourcePath = path.join(projectDirectory, source);
    fs.mkdirSync(path.dirname(sourcePath), {recursive: true});
    if (name === 'source-directory') fs.mkdirSync(sourcePath);
    else fs.writeFileSync(sourcePath, 'Invalid source fixture\n');
  }
  fs.writeFileSync(path.join(agentsDirectory, 'guidelines.json'), JSON.stringify({guidelines: [
    {source, paths: ['**/*.go']},
  ]}));
  invalidGuidelineSourceProjects.push({name, projectDirectory});
}
const outsideGuidelinesPath = path.join(selectRulesFixtureDirectory, 'outside-guidelines.json');
fs.writeFileSync(outsideGuidelinesPath, JSON.stringify({guidelines: []}));
for (const [name, target] of [
  ['dangling-manifest-link', 'missing-guidelines.json'],
  ['outside-manifest-link', outsideGuidelinesPath],
]) {
  const projectDirectory = path.join(selectRulesFixtureDirectory, name);
  const agentsDirectory = path.join(projectDirectory, '.agents');
  fs.mkdirSync(agentsDirectory, {recursive: true});
  fs.symlinkSync(target, path.join(agentsDirectory, 'guidelines.json'));
  invalidGuidelineManifestLinkProjects.push({name, projectDirectory});
}
fs.writeFileSync(nulPathsFile, `${specialGoPath}\0`);
fs.writeFileSync(newlinePathsFile, `${specialGoPath}\n`);
const nestedGoModuleDirectory = path.join(projectWithNestedGoModule, 'services/backend');
const unrelatedGoModuleDirectory = path.join(projectWithOtherGoModule, 'other');
fs.mkdirSync(nestedGoModuleDirectory, {recursive: true});
fs.mkdirSync(unrelatedGoModuleDirectory, {recursive: true});
fs.writeFileSync(path.join(nestedGoModuleDirectory, 'go.mod'), 'module fixture\n');
fs.writeFileSync(path.join(unrelatedGoModuleDirectory, 'go.mod'), 'module fixture\n');
const wildcardPluginDirectory = path.join(selectRulesFixtureDirectory, 'wildcard-plugin');
const wildcardSkillsDirectory = path.join(wildcardPluginDirectory, 'skills');
const wildcardScriptDirectory = path.join(wildcardSkillsDirectory, 'developer-subagents', 'scripts');
const wildcardCodeSkillDirectory = path.join(wildcardSkillsDirectory, 'code-general');
fs.mkdirSync(wildcardScriptDirectory, {recursive: true});
fs.mkdirSync(wildcardCodeSkillDirectory, {recursive: true});
fs.copyFileSync(selectRulesScript, path.join(wildcardScriptDirectory, 'select-rules.mjs'));
fs.copyFileSync(path.join(plugin, 'skills/developer-subagents/developer-rules.md'), path.join(wildcardSkillsDirectory, 'developer-subagents/developer-rules.md'));
fs.copyFileSync(path.join(plugin, 'skills/code-general/SKILL.md'), path.join(wildcardCodeSkillDirectory, 'SKILL.md'));
fs.writeFileSync(path.join(wildcardPluginDirectory, 'guidelines.json'), JSON.stringify({guidelines: [{skill: 'code-general', paths: ['src/main?.js']}]}));
const wildcardSelectorScript = path.join(wildcardScriptDirectory, 'select-rules.mjs');
const selectRulesFixtures = [
  {
    name: 'selected skills',
    args: ['code-general', 'code-golang-errors'],
    status: 0,
    check: result => {
      const generalPosition = result.stdout.indexOf('# Rules from code-general');
      const errorsPosition = result.stdout.indexOf('# Rules from code-golang-errors');
      const generalRules = result.stdout.split('# Rules from code-general\n')[1]?.split('\n# Rules from ')[0] ?? '';
      if (!result.stdout.startsWith(developerRules.split('\n')[0])) return 'output must start with developer-rules.md';
      if (!result.stdout.includes('**GEN-1**') || !result.stdout.includes('**GO-ERR-1**')) return 'output must include each skill\'s rules';
      if (!generalRules.includes('**GEN-15**')) return 'output must include the final code-general rule';
      if (generalRules.includes('### GEN-1, GEN-2: names carry the meaning')) return 'output must omit text after code-general Rules';
      if (result.stdout.includes('## Rules')) return 'output must omit Rules headings';
      if (generalPosition < 0 || errorsPosition < 0 || generalPosition > errorsPosition) return 'output must preserve skill order';
      return '';
    },
  },
  {
    name: 'duplicate skill',
    args: ['code-general', 'code-general'],
    status: 0,
    check: result => (result.stdout.match(/^# Rules from code-general$/gm) ?? []).length === 1 ? '' : 'skill rules must appear once',
  },
  {
    name: 'skill without Rules section',
    args: ['cicd-general'],
    status: 0,
    check: result => result.stdout.includes('# CI/CD pipeline rules') ? '' : 'output must include the skill body after frontmatter',
  },
  {
    name: 'unknown skill',
    args: ['no-such-skill'],
    status: 1,
    check: result => result.stdout === '' && result.stderr.includes(`Known skills: ${skills.join(', ')}`) ? '' : 'must list known skills to stderr and print nothing to stdout',
  },
  {
    name: '--paths after a named skill',
    args: ['code-general', '--paths', 'README.md'],
    status: 2,
    check: result => result.stdout === '' && result.stderr === 'usage: select-rules.mjs [--rules-only] [--paths <path>... -- | --paths-from <file> [-- <skill>...]] [<skill>...]\n'
      ? '' : 'must print usage to stderr and exit 2',
  },
  {
    name: 'arguments before -- without --paths',
    args: ['code-general', '--', 'cicd-github'],
    status: 2,
    check: result => result.stdout === '' && result.stderr === 'usage: select-rules.mjs [--rules-only] [--paths <path>... -- | --paths-from <file> [-- <skill>...]] [<skill>...]\n'
      ? '' : 'must print usage to stderr and exit 2',
  },
  {
    name: 'no skills',
    args: [],
    status: 0,
    check: result => result.stdout === developerRules ? '' : 'must print only developer-rules.md',
  },
  {
    name: 'rules only',
    args: ['--rules-only', 'code-general'],
    status: 0,
    check: result => result.stderr === 'select-rules: code-general\n' &&
      result.stdout.startsWith('- **GEN-1**') && result.stdout.includes('**GEN-15**') &&
      !result.stdout.includes(developerRules.trim()) && !result.stdout.includes('# Rules from')
      ? '' : 'must print only the requested skill rules without developer rules or headings',
  },
  {
    name: 'Go source path selects scoped skills in guideline order',
    args: ['--paths', 'internal/stops/service.go'],
    cwd: projectWithGoModule,
    status: 0,
    check: result => {
      const expectedSkills = 'code-general code-golang-conventions code-golang-errors code-golang-structure';
      if (result.stderr !== `select-rules: ${expectedSkills}\n`) return `stderr must report ${expectedSkills}`;
      if (!result.stdout.includes('**GO-STR-1**')) return 'output must include code-golang-structure rules';
      return '';
    },
  },
  {
    name: 'NUL-separated --paths-from selects the same skills as --paths for a spaced Unicode path',
    args: ['--paths-from', nulPathsFile],
    cwd: projectWithGoModule,
    status: 0,
    check: result => {
      const pathResult = spawnSync(process.execPath, [selectRulesScript, '--paths', specialGoPath], {
        encoding: 'utf8',
        cwd: projectWithGoModule,
      });
      if (pathResult.error || pathResult.status !== result.status || pathResult.stdout !== result.stdout || pathResult.stderr !== result.stderr) {
        return `must match --paths output: ${pathResult.error ?? pathResult.stderr}`;
      }
      return result.stderr === 'select-rules: code-general code-golang-conventions code-golang-errors code-golang-structure\n'
        ? '' : 'must select Go skills for the spaced Unicode path';
    },
  },
  {
    name: 'newline-separated --paths-from selects the same skills as --paths',
    args: ['--paths-from', newlinePathsFile],
    cwd: projectWithGoModule,
    status: 0,
    check: result => {
      const pathResult = spawnSync(process.execPath, [selectRulesScript, '--paths', specialGoPath], {
        encoding: 'utf8',
        cwd: projectWithGoModule,
      });
      return !pathResult.error && pathResult.status === result.status &&
        pathResult.stdout === result.stdout && pathResult.stderr === result.stderr
        ? '' : `must match --paths output: ${pathResult.error ?? pathResult.stderr}`;
    },
  },
  {
    name: 'Go test path does not select gated skills without go.mod',
    args: ['--paths', 'internal/stops/service_test.go'],
    cwd: projectWithoutGoModule,
    status: 0,
    check: result => result.stderr === 'select-rules: code-general code-general-testing code-golang-conventions code-golang-errors code-golang-structure\n'
      ? '' : 'must omit code-golang-testing when go.mod is absent',
  },
  {
    name: 'Go test path selects gated skills with go.mod',
    args: ['--paths', 'internal/stops/service_test.go'],
    cwd: projectWithGoModule,
    status: 0,
    check: result => result.stderr === 'select-rules: code-general code-general-testing code-golang-conventions code-golang-errors code-golang-structure code-golang-testing\n'
      ? '' : 'must select code-golang-testing when go.mod exists',
  },
  {
    name: 'Go test path selects gated skills with go.mod in an ancestor folder',
    args: ['--paths', 'services/backend/internal/x_test.go'],
    cwd: projectWithNestedGoModule,
    status: 0,
    check: result => result.stderr === 'select-rules: code-general code-general-testing code-golang-conventions code-golang-errors code-golang-structure code-golang-testing\n'
      ? '' : 'must select code-golang-testing when go.mod exists in an ancestor folder',
  },
  {
    name: 'Go test path does not select gated skills with go.mod in an unrelated folder',
    args: ['--paths', 'services/backend/internal/x_test.go'],
    cwd: projectWithOtherGoModule,
    status: 0,
    check: result => result.stderr === 'select-rules: code-general code-general-testing code-golang-conventions code-golang-errors code-golang-structure\n'
      ? '' : 'must omit code-golang-testing when go.mod exists only in an unrelated folder',
  },
  {
    name: 'root README path precedes explicitly named skill',
    args: ['--paths', 'README.md', '--', 'code-general'],
    cwd: projectWithoutGoModule,
    status: 0,
    check: result => result.stderr === 'select-rules: code-general-documentation code-general\n'
      ? '' : 'must select matching guidelines before explicitly named skills',
  },
  {
    name: 'leading ./ workflow path selects scoped skills',
    args: ['--paths', './.github/workflows/x.yml'],
    cwd: projectWithoutGoModule,
    status: 0,
    check: result => result.stderr === 'select-rules: cicd-github cicd-general\n'
      ? '' : 'must strip leading ./ before matching guideline paths',
  },
  {
    name: 'unmatched path with no skills prints only developer rules',
    args: ['--paths', 'internal/stops/unknown.txt'],
    cwd: projectWithoutGoModule,
    status: 0,
    check: result => result.stdout === developerRules && result.stderr === 'select-rules: \n'
      ? '' : 'must print only developer rules and report an empty selection',
  },
  {
    name: 'project guideline manifest selects the matching Go file and ancestor requirement',
    args: ['--paths', 'a/b.go', '--'],
    cwd: projectWithGuidelines,
    status: 0,
    check: result => {
      const noManifestResult = spawnSync(process.execPath, [selectRulesScript, '--paths', 'a/b.go', '--'], {
        encoding: 'utf8',
        cwd: projectWithGoModule,
      });
      if (noManifestResult.error || result.stdout !== noManifestResult.stdout) return 'must leave stdout unchanged';
      return result.stderr === `${noManifestResult.stderr}project-guidelines: docs/go.md\n`
        ? '' : `must select docs/go.md for a Go path when its ancestor requirement exists; got ${JSON.stringify(result.stderr)}`;
    },
  },
  {
    name: 'project guideline manifest selects the matching Python file',
    args: ['--paths', 'a/b.py', '--'],
    cwd: projectWithGuidelines,
    status: 0,
    check: result => result.stderr === 'select-rules: code-general\nproject-guidelines: docs/py.md\n'
      ? '' : `must select docs/py.md for a Python path; got ${JSON.stringify(result.stderr)}`,
  },
  {
    name: 'project guideline manifest reports an empty selection',
    args: ['--paths', 'a/c.txt'],
    cwd: projectWithGuidelines,
    status: 0,
    check: result => result.stdout === developerRules && result.stderr === 'select-rules: \nproject-guidelines: \n'
      ? '' : `must report an empty project-guideline list when the manifest exists but no path matches; got ${JSON.stringify(result.stderr)}`,
  },
  {
    name: 'question wildcard matches one character',
    script: wildcardSelectorScript,
    args: ['--paths', 'src/main1.js'],
    cwd: projectWithoutGoModule,
    status: 0,
    check: result => result.stderr === 'select-rules: code-general\n' && result.stdout.includes('**GEN-1**')
      ? '' : 'must match exactly one character with ?',
  },
  {
    name: 'question wildcard does not match multiple characters',
    script: wildcardSelectorScript,
    args: ['--paths', 'src/main10.js'],
    cwd: projectWithoutGoModule,
    status: 0,
    check: result => result.stdout === developerRules && result.stderr === 'select-rules: \n'
      ? '' : '? must match exactly one character',
  },
];
try {
  for (const fixture of selectRulesFixtures) {
    const fixtureScript = fixture.script ?? selectRulesScript;
    const result = spawnSync(process.execPath, [fixtureScript, ...fixture.args], {encoding: 'utf8', cwd: fixture.cwd});
    if (result.error || result.status !== fixture.status) {
      fail(`select-rules fixture "${fixture.name}" failed: ${result.error ?? `exit ${result.status}, expected ${fixture.status}`}`);
      continue;
    }
    const problem = fixture.check(result);
    if (problem) fail(`select-rules fixture "${fixture.name}" ${problem}`);
  }
  for (const {name, projectDirectory} of invalidGuidelineProjects) {
    const result = spawnSync(process.execPath, [selectRulesScript, '--paths', 'a/b.go'], {
      encoding: 'utf8',
      cwd: projectDirectory,
    });
    const manifestPath = path.join(projectDirectory, '.agents/guidelines.json');
    if (result.error || result.status !== 2 || !result.stderr.includes(manifestPath)) {
      fail(`select-rules fixture "${name}" must name ${manifestPath} and exit 2: ${result.error ?? `exit ${result.status}: ${result.stderr.trim()}`}`);
    }
  }
  for (const {name, projectDirectory} of [...invalidGuidelineSourceProjects, ...invalidGuidelineManifestLinkProjects]) {
    const result = spawnSync(process.execPath, [selectRulesScript, '--paths', 'a/b.go'], {
      encoding: 'utf8',
      cwd: projectDirectory,
    });
    const manifestPath = path.join(projectDirectory, '.agents/guidelines.json');
    if (result.error || result.status !== 2 || result.stdout !== '' || !result.stderr.includes(manifestPath)) {
      fail(`select-rules fixture "${name}" must print no stdout, name ${manifestPath}, and exit 2: ${result.error ?? `exit ${result.status}: ${result.stdout.trim()} ${result.stderr.trim()}`}`);
    }
  }

  const warningScriptDirectory = path.join(selectRulesFixtureDirectory, 'warning-script');
  fs.mkdirSync(warningScriptDirectory);
  fs.writeFileSync(path.join(warningScriptDirectory, 'select-rules.mjs'), [
    "process.stderr.write('Warning: before selection\\n');",
    "process.stderr.write('select-rules: code-general\\n');",
    "process.stderr.write('project-guidelines: docs/go.md\\n');",
    "process.stderr.write('Warning: after selection\\n');",
    "process.stdout.write('fixture rules\\n');",
  ].join('\n'));
  const warningRulesFile = path.join(selectRulesFixtureDirectory, 'warning-rules.md');
  const runnerSetupScript = path.join(plugin, 'skills/developer-subagents/scripts/runner-setup.sh');
  const warningRun = spawnSync('dash', [
    '-c', '. "$1"; script_dir=$2; task=$3; select_rules "$4" || exit; printf "%s\\n" "$task"',
    'fixture', runnerSetupScript, warningScriptDirectory, 'fixture task', warningRulesFile,
  ], {encoding: 'utf8', env: {...process.env, RULE_PATHS: '', SKILLS: ''}});
  if (warningRun.error || warningRun.status !== 0 || warningRun.stderr !== '' ||
      warningRun.stdout !== 'fixture task\nSkills for this step: code-general.\nProject guidelines for this step: docs/go.md. Read them before you change code.\n' ||
      fs.readFileSync(warningRulesFile, 'utf8') !== 'fixture rules\n') {
    fail(`runner-setup fixture must pass project guidelines through and ignore selector warnings: ${warningRun.error ?? warningRun.stderr.trim()}`);
  }
} finally {
  fs.rmSync(selectRulesFixtureDirectory, {recursive: true, force: true});
}

const runnerFixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-runner-fixtures-'));
try {
  const worktree = path.join(runnerFixtureDirectory, 'worktree');
  const outsideGit = path.join(runnerFixtureDirectory, 'outside-git');
  const binDirectory = path.join(runnerFixtureDirectory, 'bin');
  const dateStubDirectory = path.join(runnerFixtureDirectory, 'date-stub-bin');
  const homeDirectory = path.join(runnerFixtureDirectory, 'home');
  fs.mkdirSync(worktree);
  fs.mkdirSync(outsideGit);
  fs.mkdirSync(binDirectory);
  fs.mkdirSync(dateStubDirectory);
  fs.mkdirSync(homeDirectory);
  const gitInit = spawnSync('git', ['init', '--quiet', worktree], {encoding: 'utf8'});
  if (gitInit.error || gitInit.status !== 0) {
    fail(`runner fixtures could not initialize a scratch git worktree: ${gitInit.error ?? gitInit.stderr}`);
  } else {
    const markerPathResult = spawnSync('git', ['-C', worktree, 'rev-parse', '--path-format=absolute', '--git-path', 'agents-developer-run'], {encoding: 'utf8'});
    const developerRunMarkerPath = markerPathResult.status === 0 ? markerPathResult.stdout.trim() : '';
    const stub = `#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const executable = path.basename(process.argv[1]);
const args = process.argv.slice(2);
let task = '';
if (executable === 'junie') task = args[args.indexOf('--task') + 1] ?? '';
if (executable === 'claude' || executable === 'opencode') task = args[args.length - 1] ?? '';
if (executable === 'agy') task = args[1] ?? '';
if (executable === 'agy' && args[0] === 'usage') {
  process.stdout.write('Gemini usage: fixture\\nAdditional usage pool: fixture\\n');
  process.exit(0);
}

let rules = '';
let geminiExists = false;
let gitStatus = '';
let gitStatusExit;
const markerPathResult = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-path', 'agents-developer-run'], {encoding: 'utf8'});
const markerPath = markerPathResult.status === 0 ? markerPathResult.stdout.trim() : '';
const developerRunMarker = markerPath && fs.existsSync(markerPath) ? fs.readFileSync(markerPath, 'utf8').trim() : '';
const runnerChildren = spawnSync('ps', ['-o', 'pid=,args=', '--ppid', String(process.ppid)], {encoding: 'utf8'});
const hardStopLine = (runnerChildren.stdout ?? '').split(String.fromCharCode(10)).find(line => line.includes('/hard-stop.sh '));
const hardStopPid = hardStopLine ? Number(hardStopLine.trim().split(' ')[0]) : undefined;
let hardStopAlive = false;
if (hardStopPid) {
  try { process.kill(hardStopPid, 0); hardStopAlive = true; } catch {}
}
const hardStopChildResult = hardStopPid ? spawnSync('ps', ['-o', 'pid=', '--ppid', String(hardStopPid)], {encoding: 'utf8'}) : undefined;
const hardStopChildLines = (hardStopChildResult?.stdout ?? '').split(String.fromCharCode(10));
const hardStopChildren = hardStopChildLines.map(line => Number(line.trim())).filter(pid => Number.isInteger(pid) && pid > 0);
const settingsIndex = args.indexOf('--settings');
const rulesOption = executable === 'junie' ? '--ide-guidelines' : '--append-system-prompt-file';
if (executable === 'junie' || executable === 'claude') {
  const rulesIndex = args.indexOf(rulesOption);
  if (rulesIndex >= 0 && args[rulesIndex + 1]) rules = fs.readFileSync(args[rulesIndex + 1], 'utf8');
} else if (executable === 'opencode') {
  rules = args[args.length - 1] ?? '';
} else if (executable === 'agy') {
  const geminiFile = path.join(process.cwd(), 'GEMINI.md');
  geminiExists = fs.existsSync(geminiFile);
  if (geminiExists) rules = fs.readFileSync(geminiFile, 'utf8');
  const git = spawnSync('git', ['status', '--short'], {encoding: 'utf8'});
  gitStatus = git.stdout;
  gitStatusExit = git.status;
}

fs.writeFileSync(process.env.RUNNER_CAPTURE, JSON.stringify({args, task, rules, authorName: process.env.GIT_AUTHOR_NAME, geminiExists, gitStatus, gitStatusExit, developerRunMarker, runnerPid: process.ppid, hardStopPid, hardStopAlive, hardStopChildren, settingsOptionPresent: settingsIndex >= 0}));
process.exitCode = Number(process.env.STUB_EXIT_STATUS ?? 0);
`;
    for (const executable of ['junie', 'claude', 'opencode', 'agy']) {
      const stubPath = path.join(binDirectory, executable);
      fs.writeFileSync(stubPath, stub);
      fs.chmodSync(stubPath, 0o755);
    }

    fs.writeFileSync(path.join(worktree, 'go.mod'), 'module fixture\n');
    const addGoModule = spawnSync('git', ['-C', worktree, 'add', 'go.mod'], {encoding: 'utf8'});
    const commitGoModule = spawnSync('git', ['-C', worktree, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'add go.mod'], {encoding: 'utf8'});
    if (addGoModule.error || addGoModule.status !== 0 || commitGoModule.error || commitGoModule.status !== 0) {
      fail(`runner fixtures could not commit go.mod: ${addGoModule.error ?? addGoModule.stderr ?? commitGoModule.error ?? commitGoModule.stderr}`);
    }

    const runnerFixtures = [
      {name: 'junie', script: 'run-junie.sh', model: 'junie-lite'},
      {name: 'claude', script: 'run-claude.sh', model: 'claude-sonnet-5-5'},
      {name: 'opencode', script: 'run-opencode.sh', model: 'fixture-model'},
      {name: 'agy', script: 'run-agy.sh', model: 'gemini-4-carbon-medium'},
    ];
    function runRunner(runner, runName, requestedSkills, requestedWorktree = worktree, stubExitStatus = 0, options = {}) {
      const capturePath = path.join(runnerFixtureDirectory, `${runName}.json`);
      const runnerPath = path.join(plugin, 'skills/developer-subagents/scripts', runner.script);
      const args = runner.name === 'opencode'
        ? [requestedWorktree, 'fixture-model', runName, 'fixture task']
        : [requestedWorktree, runName, 'fixture task'];
      const environment = {
        ...process.env,
        AGENTS_LOG_DIR: 'logs',
        HOME: homeDirectory,
        OPENCODE: path.join(binDirectory, 'opencode'),
        PATH: `${options.dateStub ? `${dateStubDirectory}${path.delimiter}` : ''}${binDirectory}${path.delimiter}${process.env.PATH ?? ''}`,
        RULE_PATHS: options.rulePaths ?? '',
        RUNNER_CAPTURE: capturePath,
        ...(options.runLimitMinutes === undefined ? {} : {RUN_LIMIT_MINUTES: String(options.runLimitMinutes)}),
        SKILLS: requestedSkills,
        STUB_EXIT_STATUS: String(stubExitStatus),
      };
      if (options.authorEnv === undefined) delete environment.AGENTS_AUTHOR_ENV;
      else environment.AGENTS_AUTHOR_ENV = options.authorEnv;
      if (options.runLimitMinutes === undefined) delete environment.RUN_LIMIT_MINUTES;
      if (options.authorEnv === undefined) delete environment.GIT_AUTHOR_NAME;
      const result = spawnSync(runnerPath, args, {
        cwd: runnerFixtureDirectory,
        encoding: 'utf8',
        env: environment,
      });
      let capture;
      if (fs.existsSync(capturePath)) capture = JSON.parse(fs.readFileSync(capturePath, 'utf8'));
      return {result, capture, capturePath, runName};
    }

    const firstDeveloperRule = developerRules.split('\n')[0];
    const expectedPluginVersion = json('plugins/agents/.claude-plugin/plugin.json').version;
    let defaultHardStopStarted = false;
    for (const runner of runnerFixtures) {
      const runName = `selected-${runner.name}`;
      const run = runRunner(runner, runName, 'code-general');
      if (run.result.error || run.result.status !== 0) {
        fail(`runner fixture "${runner.name}" selected rules exited ${run.result.status}: ${run.result.error ?? run.result.stderr.trim()}`);
      }
      if (!run.capture) {
        fail(`runner fixture "${runner.name}" did not invoke its stub`);
      } else {
        if (run.capture.hardStopPid && run.capture.hardStopAlive) defaultHardStopStarted = true;
        if (!run.capture.rules.includes(firstDeveloperRule) || !run.capture.rules.includes('**GEN-1**')) {
          fail(`runner fixture "${runner.name}" did not deliver the selected rules`);
        }
        if (run.capture.developerRunMarker !== String(run.capture.runnerPid)) {
          fail(`runner fixture "${runner.name}" must expose its PID in the developer-run marker while the CLI runs`);
        }
        if (!run.capture.hardStopPid || !run.capture.hardStopAlive) {
          fail(`runner fixture "${runner.name}" must start hard-stop.sh before invoking its CLI (PID ${run.capture.hardStopPid}, alive ${run.capture.hardStopAlive})`);
        } else {
          try {
            process.kill(run.capture.hardStopPid, 0);
            fail(`runner fixture "${runner.name}" must stop and reap hard-stop.sh after its CLI exits`);
          } catch (error) {
            if (error.code !== 'ESRCH') fail(`runner fixture "${runner.name}" could not verify hard-stop.sh stopped: ${error.message}`);
          }
          for (const childPid of run.capture.hardStopChildren) {
            try {
              process.kill(childPid, 0);
              fail(`runner fixture "${runner.name}" must stop watchdog child process ${childPid} after its CLI exits`);
            } catch (error) {
              if (error.code !== 'ESRCH') fail(`runner fixture "${runner.name}" could not verify watchdog child ${childPid} stopped: ${error.message}`);
            }
          }
        }
        const log = fs.readFileSync(path.join(runnerFixtureDirectory, 'logs', `${runName}.log`), 'utf8');
        if (!log.startsWith(`model: ${runner.model}\nplugin version: ${expectedPluginVersion}\nauthor: unset\n`)) {
          fail(`runner fixture "${runner.name}" log header must include its model, plugin version and unset author`);
        }
        if (runner.name === 'agy' && (!run.capture.geminiExists || run.capture.gitStatusExit !== 0 || run.capture.gitStatus !== '')) {
          fail('runner fixture "agy" must expose GEMINI.md while git status is clean');
        }
        if (runner.name === 'agy' && (run.capture.settingsOptionPresent ||
            !run.result.stdout.includes('before: Additional usage pool: fixture') ||
            !run.result.stdout.includes('after: Additional usage pool: fixture'))) {
          fail('runner fixture "agy" must not add headless command permissions and must print every usage line before and after');
        }
      }
      if (developerRunMarkerPath && fs.existsSync(developerRunMarkerPath)) {
        fail(`runner fixture "${runner.name}" must remove the developer-run marker after the CLI exits`);
      }
      const logPath = path.join(runnerFixtureDirectory, 'logs', `${runName}.log`);
      if (!fs.existsSync(logPath)) fail(`runner fixture "${runner.name}" did not write its log under relative AGENTS_LOG_DIR`);

      const pathRun = runRunner(runner, `path-selected-${runner.name}`, '', worktree, 0, {rulePaths: 'x.go'});
      const expectedSkills = 'code-general code-golang-conventions code-golang-errors code-golang-structure';
      if (pathRun.result.error || pathRun.result.status !== 0 || !pathRun.capture) {
        fail(`runner fixture "${runner.name}" did not run with path-selected rules`);
      } else if (!pathRun.capture.rules.includes('**GO-ERR-1**') || !pathRun.capture.task.endsWith(`Skills for this step: ${expectedSkills}.`)) {
        fail(`runner fixture "${runner.name}" must deliver Go error rules and append the selected skills to the task`);
      }

      const requiredPathRun = runRunner(runner, `required-path-${runner.name}`, '', worktree, 0, {rulePaths: 'x_test.go'});
      if (requiredPathRun.result.error || requiredPathRun.result.status !== 0 || !requiredPathRun.capture || !requiredPathRun.capture.rules.includes('**GO-TEST-1**')) {
        fail(`runner fixture "${runner.name}" must evaluate required files from the worktree when selecting rules`);
      }

      const authorEnvPath = path.join(runnerFixtureDirectory, 'author.env');
      fs.writeFileSync(authorEnvPath, 'export GIT_AUTHOR_NAME=fixture-bot\n');
      const authorRun = runRunner(runner, `author-env-${runner.name}`, '', worktree, 0, {authorEnv: authorEnvPath});
      if (authorRun.result.error || authorRun.result.status !== 0 || !authorRun.capture || authorRun.capture.authorName !== 'fixture-bot') {
        fail(`runner fixture "${runner.name}" must source AGENTS_AUTHOR_ENV before invoking its stub`);
      } else {
        const authorLog = fs.readFileSync(path.join(runnerFixtureDirectory, 'logs', `author-env-${runner.name}.log`), 'utf8');
        if (!authorLog.includes('\nauthor: fixture-bot\n')) fail(`runner fixture "${runner.name}" must log the sourced author name`);
      }

      const missingAuthorRun = runRunner(runner, `missing-author-env-${runner.name}`, '', worktree, 0, {authorEnv: '/nonexistent'});
      if (missingAuthorRun.result.error || missingAuthorRun.result.status !== 1 || missingAuthorRun.capture) {
        fail(`runner fixture "${runner.name}" must reject a missing AGENTS_AUTHOR_ENV before invoking its stub`);
      }

      const unknownRun = runRunner(runner, `unknown-${runner.name}`, 'no-such-skill');
      if (unknownRun.result.error || unknownRun.result.status !== 1 || unknownRun.capture) {
        fail(`runner fixture "${runner.name}" must reject unknown skills before invoking its stub`);
      }
    }

    const disabledHardStopRun = runRunner(runnerFixtures[0], 'hard-stop-disabled', '', worktree, 0, {runLimitMinutes: 0});
    if (!defaultHardStopStarted || disabledHardStopRun.result.error || disabledHardStopRun.result.status !== 0 ||
        !disabledHardStopRun.capture || disabledHardStopRun.capture.hardStopPid) {
      fail(`runner fixture "RUN_LIMIT_MINUTES=0" must disable hard-stop.sh while the default starts it: ${disabledHardStopRun.result.error ?? `exit ${disabledHardStopRun.result.status}`}`);
    }
    const invalidHardStopRun = runRunner(runnerFixtures[0], 'hard-stop-invalid', '', worktree, 0, {runLimitMinutes: 'invalid'});
    if (invalidHardStopRun.result.error || invalidHardStopRun.result.status === 0 || invalidHardStopRun.capture) {
      fail('runner fixture must reject an invalid RUN_LIMIT_MINUTES before invoking its CLI');
    }

    const dateStubPath = path.join(dateStubDirectory, 'date');
    fs.writeFileSync(dateStubPath, '#!/bin/sh\nif [ "$1" = -d ]; then printf "date -d unsupported\\n" >&2; exit 1; fi\nexec /usr/bin/date "$@"\n');
    fs.chmodSync(dateStubPath, 0o755);
    const dateFailureRun = runRunner(runnerFixtures[0], 'hard-stop-date-unavailable', '', worktree, 0, {dateStub: true});
    const watchdogWarnings = dateFailureRun.result.stderr.split('\n').filter(line => /warning/i.test(line) && /watchdog/i.test(line));
    if (dateFailureRun.result.error || dateFailureRun.result.status !== 0 || !dateFailureRun.capture ||
        dateFailureRun.capture.hardStopPid || watchdogWarnings.length !== 1 || !watchdogWarnings[0].includes('without watchdog')) {
      fail(`runner fixture must warn once and continue without a watchdog when date -d is unavailable: ${dateFailureRun.result.error ?? `exit ${dateFailureRun.result.status}: ${dateFailureRun.result.stderr.trim()}`}`);
    }

    const defaultAuthorEnvPath = path.join(homeDirectory, '.agents/author.env');
    fs.mkdirSync(path.dirname(defaultAuthorEnvPath), {recursive: true});
    fs.writeFileSync(defaultAuthorEnvPath, 'export GIT_AUTHOR_NAME=default-bot\n');
    const claudeRunner = runnerFixtures.find(runner => runner.name === 'claude');
    const defaultAuthorRun = runRunner(claudeRunner, 'default-author-env', '');
    if (defaultAuthorRun.result.error || defaultAuthorRun.result.status !== 0 || !defaultAuthorRun.capture || defaultAuthorRun.capture.authorName !== 'default-bot') {
      fail('runner fixture "default author file" must source $HOME/.agents/author.env when AGENTS_AUTHOR_ENV is unset');
    } else {
      const defaultAuthorLog = fs.readFileSync(path.join(runnerFixtureDirectory, 'logs/default-author-env.log'), 'utf8');
      if (!defaultAuthorLog.includes('\nauthor: default-bot\n')) fail('runner fixture "default author file" must log the sourced author name');
    }
    fs.rmSync(path.dirname(defaultAuthorEnvPath), {recursive: true, force: true});

    const opencodeFailureStatus = 7;
    const failedOpencodeRun = runRunner(runnerFixtures[2], 'opencode-failure-status', 'code-general', worktree, opencodeFailureStatus);
    if (failedOpencodeRun.result.status !== opencodeFailureStatus) {
      fail(`runner fixture "opencode" must return its CLI exit status ${opencodeFailureStatus}`);
    }

    const geminiFile = path.join(worktree, 'GEMINI.md');
    if (fs.existsSync(geminiFile)) fail('runner fixture "agy" left GEMINI.md behind');
    const excludePathResult = spawnSync('git', ['-C', worktree, 'rev-parse', '--git-path', 'info/exclude'], {encoding: 'utf8'});
    const excludePath = path.resolve(worktree, excludePathResult.stdout.trim());
    const excludesGemini = excludePathResult.status === 0 && fs.readFileSync(excludePath, 'utf8').split(/\r?\n/).includes('/GEMINI.md');
    if (!excludesGemini) fail('runner fixture "agy" must add /GEMINI.md to git info/exclude');

    fs.writeFileSync(geminiFile, 'pre-existing rules\n');
    const existingGeminiRun = runRunner(runnerFixtures[3], 'existing-gemini', 'code-general');
    if (existingGeminiRun.result.status !== 1 || existingGeminiRun.capture) {
      fail('runner fixture "agy" must refuse an existing GEMINI.md before invoking its stub');
    }
    fs.unlinkSync(geminiFile);

    const outsideGitRun = runRunner(runnerFixtures[3], 'outside-git', 'code-general', outsideGit);
    if (outsideGitRun.result.status !== 1 || !outsideGitRun.result.stderr.includes(`run-agy.sh needs a git worktree: ${outsideGit}`) || outsideGitRun.capture) {
      fail('runner fixture "agy" must reject a directory outside a git worktree with its path');
    }

    const hardStopScript = path.join(plugin, 'skills/developer-subagents/scripts/hard-stop.sh');
    const hardStopLifecycleCommand = `
set -u
hard_stop_script=$1
worktree=$2
hard_stop_pid=
child_pid=
cleanup() {
  if [ -n "$hard_stop_pid" ]; then
    kill -TERM "$hard_stop_pid" 2>/dev/null || :
    wait "$hard_stop_pid" 2>/dev/null || :
  fi
  if [ -n "$child_pid" ]; then
    kill -TERM "$child_pid" 2>/dev/null || :
    attempt=0
    while [ "$attempt" -lt 100 ]; do
      child_state=$(ps -o stat= -p "$child_pid" 2>/dev/null) || child_state=
      case "$child_state" in ''|Z*) break;; esac
      sleep 0.01
      attempt=$((attempt + 1))
    done
  fi
}
trap cleanup EXIT
deadline=$(date -d "+60 minutes" '+%Y-%m-%d %H:%M:%S') || exit 1
"$hard_stop_script" "$worktree" "$deadline" >/dev/null 2>&1 &
hard_stop_pid=$!
attempt=0
while [ "$attempt" -lt 200 ]; do
  for candidate_pid in $(ps -o pid= --ppid "$hard_stop_pid"); do
    candidate_command=$(ps -o args= -p "$candidate_pid" 2>/dev/null) || continue
    case "$candidate_command" in *'sleep 30'*) child_pid=$candidate_pid; break;; esac
  done
  [ -n "$child_pid" ] && break
  kill -0 "$hard_stop_pid" 2>/dev/null || break
  sleep 0.01
  attempt=$((attempt + 1))
done
if [ -z "$child_pid" ]; then
  echo 'hard-stop.sh did not start its initial sleep' >&2
  exit 1
fi
kill -TERM "$hard_stop_pid" 2>/dev/null || :
wait "$hard_stop_pid" 2>/dev/null || :
hard_stop_pid=
sleep_state=$(ps -o stat= -p "$child_pid" 2>/dev/null) || sleep_state=
case "$sleep_state" in ''|Z*) child_pid=;; *) echo "hard-stop.sh left sleep PID $child_pid after SIGTERM" >&2; exit 1;; esac
`;
    const hardStopLifecycleRun = spawnSync('sh', [
      '-c', hardStopLifecycleCommand, 'hard-stop-lifecycle-fixture', hardStopScript, worktree,
    ], {encoding: 'utf8', timeout: 10000});
    if (hardStopLifecycleRun.error || hardStopLifecycleRun.status !== 0) {
      fail(`hard-stop.sh must stop and reap its sleep process on SIGTERM: ${hardStopLifecycleRun.error ?? hardStopLifecycleRun.stderr.trim()}`);
    }

    const junieDirectory = path.join(worktree, 'junie-app/bin');
    const hardStopFixtureBinDirectory = path.join(runnerFixtureDirectory, 'hard-stop-bin');
    fs.mkdirSync(junieDirectory, {recursive: true});
    fs.mkdirSync(hardStopFixtureBinDirectory);
    const hardStopDatePath = path.join(hardStopFixtureBinDirectory, 'date');
    const hardStopSleepPath = path.join(hardStopFixtureBinDirectory, 'sleep');
    fs.writeFileSync(hardStopDatePath, [
      '#!/bin/sh',
      'case "$1" in',
      '  -d) if [ "$2" = now ]; then printf "0\\n"; else printf "2\\n"; fi ;;',
      '  +%s) if [ -f "$TEST_COMMITTED_FILE" ]; then printf "2\\n"; else printf "0\\n"; fi ;;',
      '  +%T) printf "00:00:02\\n" ;;',
      '  *) exec /usr/bin/date "$@" ;;',
      'esac',
    ].join('\n') + '\n');
    fs.writeFileSync(hardStopSleepPath, '#!/bin/sh\ncase "$1" in 30) : > "$HARD_STOP_READY_FILE"; /bin/sleep 0.1 ;; *) exit 0 ;; esac\n');
    fs.chmodSync(hardStopDatePath, 0o755);
    fs.chmodSync(hardStopSleepPath, 0o755);
    const hardStopRunCommand = `
set -u
hard_stop_script=$1
worktree=$2
mode=$3
start_file=$4
committed_file=$5
output_file=$6
ready_file=$7
hard_stop_pid=
developer_pid=
cleanup() {
  if [ -n "$hard_stop_pid" ]; then kill -TERM "$hard_stop_pid" 2>/dev/null || :; wait "$hard_stop_pid" 2>/dev/null || :; fi
  if [ -n "$developer_pid" ]; then
    developer_state=$(ps -o stat= -p "$developer_pid" 2>/dev/null) || developer_state=
    case "$developer_state" in ''|Z*) ;; *) kill -TERM "$developer_pid" 2>/dev/null || : ;; esac
    wait "$developer_pid" 2>/dev/null || :
  fi
}
trap cleanup EXIT
cd "$worktree" || exit 1
(
  exec -a "$worktree/junie-app/bin/junie --skip-update-check" /bin/bash -c '
    while [ ! -e "$1" ]; do /bin/sleep 0.01; done
    git -c user.name=fixture -c user.email=fixture@example.invalid commit --quiet --allow-empty -m "runner commit"
    : > "$2"
    exec -a "$3" /bin/sleep 1000
  ' hard-stop-developer "$start_file" "$committed_file" "$worktree/junie-app/bin/junie --skip-update-check"
) &
developer_pid=$!
if [ "$mode" = runner ]; then
  AGENTS_RUNNER_HARD_STOP=1 "$hard_stop_script" "$worktree" fixture-deadline > "$output_file" 2>&1 &
else
  "$hard_stop_script" "$worktree" fixture-deadline > "$output_file" 2>&1 &
fi
hard_stop_pid=$!
attempt=0
while [ ! -f "$ready_file" ] && [ "$attempt" -lt 200 ]; do
  kill -0 "$hard_stop_pid" 2>/dev/null || break
  /bin/sleep 0.01
  attempt=$((attempt + 1))
done
if [ ! -f "$ready_file" ]; then
  echo "hard-stop.sh did not start its initial wait: $(cat "$output_file")" >&2
  exit 1
fi
touch "$start_file"
wait "$hard_stop_pid"
hard_stop_status=$?
hard_stop_pid=
developer_state=$(ps -o stat= -p "$developer_pid" 2>/dev/null) || developer_state=
if [ "$mode" = runner ]; then
  case "$developer_state" in ''|Z*) wait "$developer_pid" 2>/dev/null || : ;; *) echo "runner-started hard stop left a live developer process (state $developer_state)" >&2; exit 1 ;; esac
  developer_state=$(ps -o stat= -p "$developer_pid" 2>/dev/null) || developer_state=
  if [ "$hard_stop_status" -ne 0 ] || ! grep -q '^hard stop at ' "$output_file" || [ -n "$developer_state" ]; then
    echo "runner-started hard stop must kill a committed but still-running developer at the deadline (status $hard_stop_status, state $developer_state): $(cat "$output_file")" >&2
    exit 1
  fi
else
  case "$developer_state" in ''|Z*) echo "manual hard stop must leave the developer running after a commit: $(cat "$output_file")" >&2; exit 1;; esac
  if [ "$hard_stop_status" -ne 0 ] || ! grep -q '^committed: ' "$output_file"; then
    echo "manual hard stop must retain its commit behavior: $(cat "$output_file")" >&2
    exit 1
  fi
fi
`;
    const runHardStopFixture = (mode, runName) => {
      const startFile = path.join(runnerFixtureDirectory, `${runName}.start`);
      const committedFile = path.join(runnerFixtureDirectory, `${runName}.committed`);
      const outputFile = path.join(runnerFixtureDirectory, `${runName}.log`);
      const readyFile = path.join(runnerFixtureDirectory, `${runName}.ready`);
      const result = spawnSync('bash', [
        '-c', hardStopRunCommand, 'runner-hard-stop-fixture', hardStopScript, worktree, mode, startFile, committedFile, outputFile, readyFile,
      ], {
        encoding: 'utf8',
        timeout: 10000,
        env: {
          ...process.env,
          PATH: `${hardStopFixtureBinDirectory}${path.delimiter}${process.env.PATH ?? ''}`,
          TEST_COMMITTED_FILE: committedFile,
          HARD_STOP_READY_FILE: readyFile,
        },
      });
      return result;
    };
    const runnerStartedHardStopRun = runHardStopFixture('runner', 'runner-started-hard-stop');
    if (runnerStartedHardStopRun.error || runnerStartedHardStopRun.status !== 0) {
      fail(`hard-stop.sh runner-started fixture must stop a run that commits then hangs at the deadline: ${runnerStartedHardStopRun.error ?? runnerStartedHardStopRun.stderr.trim()}`);
    }
    const manualHardStopRun = runHardStopFixture('manual', 'manual-hard-stop');
    if (manualHardStopRun.error || manualHardStopRun.status !== 0) {
      fail(`hard-stop.sh manual fixture must keep stopping when a commit lands: ${manualHardStopRun.error ?? manualHardStopRun.stderr.trim()}`);
    }
  }
} finally {
  fs.rmSync(runnerFixtureDirectory, {recursive: true, force: true});
}

const commitMessageFixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-commit-message-fixtures-'));
try {
  const worktree = path.join(commitMessageFixtureDirectory, 'worktree');
  const messageFile = path.join(commitMessageFixtureDirectory, 'expected-message.txt');
  const actualMessageFile = path.join(commitMessageFixtureDirectory, 'actual-message.txt');
  const runnerSetupScript = path.join(plugin, 'skills/developer-subagents/scripts/runner-setup.sh');
  fs.mkdirSync(worktree);
  const runGit = args => spawnSync('git', ['-C', worktree, ...args], {encoding: 'utf8'});
  const gitInit = runGit(['init', '--quiet']);
  if (gitInit.error || gitInit.status !== 0) {
    fail(`commit-message fixtures could not initialize a scratch git worktree: ${gitInit.error ?? gitInit.stderr}`);
  } else {
    runGit(['config', 'user.name', 'fixture-bot']);
    runGit(['config', 'user.email', 'fixture@example.invalid']);
    const expectedMessage = `#38: runners check commit messages, start their own hard stop; a hook refuses & on runs; agy headless; 2.21.0

Co-authored-by: Gennadij Ivanov <86804723+ivanov-gv@users.noreply.github.com>

Claude-Session: https://claude.ai/code/session_01KCfboRGBWkC8ZhnrdwkBgL
`;
    fs.writeFileSync(messageFile, expectedMessage);
    const commitMessage = text => {
      fs.writeFileSync(actualMessageFile, text);
      return runGit(['commit', '--allow-empty', '--quiet', '--file', actualMessageFile]);
    };
    const runMessageCheck = (baseCommit, fix = false) => spawnSync('sh', [
      '-c', '. "$1"; shift; check_commit_messages "$@"', 'commit-message-fixture', runnerSetupScript, baseCommit,
    ], {
      cwd: worktree,
      encoding: 'utf8',
      env: {
        ...process.env,
        COMMIT_MESSAGE_FILE: messageFile,
        FIX_COMMIT_MESSAGE: fix ? '1' : '',
      },
    });
    const currentHead = () => runGit(['rev-parse', 'HEAD']).stdout.trim();
    const createBase = runGit(['commit', '--allow-empty', '--quiet', '-m', 'older incorrect message']);
    if (createBase.error || createBase.status !== 0) {
      fail(`commit-message fixtures could not create an old commit: ${createBase.error ?? createBase.stderr}`);
    } else {
      const oldCommit = currentHead();
      const noNewCommit = runMessageCheck(oldCommit);
      if (noNewCommit.error || noNewCommit.status !== 0 || noNewCommit.stdout !== '' || currentHead() !== oldCommit) {
        fail(`commit-message check must not warn about or amend a commit from before the run: ${noNewCommit.error ?? `exit ${noNewCommit.status}: ${noNewCommit.stdout.trim()}`}`);
      }

      const exactBase = currentHead();
      const exactCommit = commitMessage(expectedMessage);
      const exactRun = runMessageCheck(exactBase);
      if (exactCommit.error || exactCommit.status !== 0 || exactRun.error || exactRun.status !== 0 || exactRun.stdout !== '') {
        fail(`commit-message check must stay quiet for an exact message: ${exactCommit.error ?? exactRun.error ?? exactRun.stdout.trim()}`);
      }

      const extraBlankLinesBase = currentHead();
      const extraBlankLinesMessage = expectedMessage.replace('\n\nCo-authored-by:', '\n\n\nCo-authored-by:')
        .replace('\n\nClaude-Session:', '\n\n\nClaude-Session:');
      const extraBlankLinesCommit = commitMessage(extraBlankLinesMessage);
      const extraBlankLinesRun = runMessageCheck(extraBlankLinesBase);
      if (extraBlankLinesCommit.error || extraBlankLinesCommit.status !== 0 || extraBlankLinesRun.error ||
          extraBlankLinesRun.status !== 0 || extraBlankLinesRun.stdout !== '') {
        fail(`commit-message check must normalize blank lines in the body: ${extraBlankLinesCommit.error ?? extraBlankLinesRun.error ?? extraBlankLinesRun.stdout.trim()}`);
      }

      const wrongSubjectBase = currentHead();
      const wrongSubjectCommit = commitMessage(expectedMessage.replace('#38: runners check commit messages, start their own hard stop; a hook refuses & on runs; agy headless; 2.21.0', 'Wrong subject'));
      const wrongSubjectHash = currentHead();
      const wrongSubjectRun = runMessageCheck(wrongSubjectBase);
      if (wrongSubjectCommit.error || wrongSubjectCommit.status !== 0 || wrongSubjectRun.error || wrongSubjectRun.status !== 0 ||
          !wrongSubjectRun.stdout.includes(`COMMIT-MESSAGE: ${wrongSubjectHash}`) || !wrongSubjectRun.stdout.includes('subject differs')) {
        fail(`commit-message check must warn on a wrong subject: ${wrongSubjectCommit.error ?? wrongSubjectRun.error ?? wrongSubjectRun.stdout.trim()}`);
      }
      if (wrongSubjectRun.stdout.trim().split('\n').length !== 1) {
        fail('commit-message check must print one warning line for a wrong subject');
      }

      const wrongTrailerBase = currentHead();
      const wrongTrailerMessage = `${expectedMessage}\nCo-authored-by: Junie <junie@jetbrains.com>\n`;
      const wrongTrailerCommit = commitMessage(wrongTrailerMessage);
      const wrongTrailerHash = currentHead();
      const wrongTrailerRun = runMessageCheck(wrongTrailerBase);
      if (wrongTrailerCommit.error || wrongTrailerCommit.status !== 0 || wrongTrailerRun.error || wrongTrailerRun.status !== 0 ||
          !wrongTrailerRun.stdout.includes(`COMMIT-MESSAGE: ${wrongTrailerHash}`) || !wrongTrailerRun.stdout.includes('body differs')) {
        fail(`commit-message check must warn on an extra Co-authored-by trailer: ${wrongTrailerCommit.error ?? wrongTrailerRun.error ?? wrongTrailerRun.stdout.trim()}`);
      }
      if (wrongTrailerRun.stdout.trim().split('\n').length !== 1) {
        fail('commit-message check must print one warning line for an extra Co-authored-by trailer');
      }

      const changedCoauthorBase = currentHead();
      const changedCoauthorMessage = expectedMessage.replace('Gennadij Ivanov', 'Changed Co-author');
      const changedCoauthorCommit = commitMessage(changedCoauthorMessage);
      const changedCoauthorHash = currentHead();
      const changedCoauthorRun = runMessageCheck(changedCoauthorBase);
      if (changedCoauthorCommit.error || changedCoauthorCommit.status !== 0 || changedCoauthorRun.error ||
          changedCoauthorRun.status !== 0 || !changedCoauthorRun.stdout.includes(`COMMIT-MESSAGE: ${changedCoauthorHash}`) ||
          !changedCoauthorRun.stdout.includes('body differs')) {
        fail(`commit-message check must warn when the Co-authored-by paragraph changes: ${changedCoauthorCommit.error ?? changedCoauthorRun.error ?? changedCoauthorRun.stdout.trim()}`);
      }

      const amendBase = currentHead();
      const wrongMessageCommit = commitMessage('Wrong subject\n');
      const wrongMessageHash = currentHead();
      const wrongMessageIdentity = runGit(['show', '-s', '--format=%an%x09%ae%x09%cn%x09%ce', wrongMessageHash]).stdout.trim();
      const amendRun = runMessageCheck(amendBase, true);
      const amendedHash = currentHead();
      const amendedCommit = runGit(['cat-file', 'commit', amendedHash]);
      const messageStart = amendedCommit.stdout.indexOf('\n\n') + 2;
      const amendedMessage = messageStart > 1 ? amendedCommit.stdout.slice(messageStart) : '';
      const amendedIdentity = runGit(['show', '-s', '--format=%an%x09%ae%x09%cn%x09%ce', amendedHash]).stdout.trim();
      if (wrongMessageCommit.error || wrongMessageCommit.status !== 0 || amendRun.error || amendRun.status !== 0 ||
          !amendRun.stdout.includes(`COMMIT-MESSAGE: ${wrongMessageHash}`) || amendedHash === wrongMessageHash ||
          amendedMessage !== expectedMessage || amendedIdentity !== wrongMessageIdentity) {
        fail(`FIX_COMMIT_MESSAGE=1 must amend the one new commit's message while keeping its identities: ${wrongMessageCommit.error ?? amendRun.error ?? `exit ${amendRun.status}: ${amendRun.stdout.trim()}`}`);
      }

      const multipleCommitBase = currentHead();
      const firstMultipleCommit = commitMessage('Wrong first subject\n');
      const firstMultipleHash = currentHead();
      const secondMultipleCommit = runGit(['commit', '--allow-empty', '--quiet', '-m', 'second new commit']);
      const multipleHead = currentHead();
      const multipleRun = runMessageCheck(multipleCommitBase, true);
      if (firstMultipleCommit.error || firstMultipleCommit.status !== 0 || secondMultipleCommit.error || secondMultipleCommit.status !== 0 ||
          multipleRun.error || multipleRun.status !== 0 || currentHead() !== multipleHead ||
          runGit(['rev-parse', `${firstMultipleHash}^{commit}`]).status !== 0 || !multipleRun.stdout.includes('COMMIT-MESSAGE:')) {
        fail(`FIX_COMMIT_MESSAGE=1 must not amend when the run creates multiple commits: ${firstMultipleCommit.error ?? secondMultipleCommit.error ?? multipleRun.error ?? `exit ${multipleRun.status}: ${multipleRun.stdout.trim()}`}`);
      }

      const stagedBase = currentHead();
      const stagedMessageCommit = commitMessage('Wrong staged subject\n');
      const stagedHash = currentHead();
      fs.writeFileSync(path.join(worktree, 'staged.txt'), 'staged work\n');
      const stagedChanges = runGit(['add', 'staged.txt']);
      const stagedRun = runMessageCheck(stagedBase, true);
      const stagedPaths = runGit(['diff', '--cached', '--name-only']).stdout.trim();
      if (stagedMessageCommit.error || stagedMessageCommit.status !== 0 || stagedChanges.error || stagedChanges.status !== 0 ||
          stagedRun.error || stagedRun.status === 0 || currentHead() !== stagedHash ||
          !stagedRun.stdout.includes('staged changes prevent amendment') || stagedPaths !== 'staged.txt') {
        fail(`FIX_COMMIT_MESSAGE=1 must leave staged work uncommitted rather than amend it: ${stagedMessageCommit.error ?? stagedChanges.error ?? stagedRun.error ?? `exit ${stagedRun.status}: ${stagedRun.stdout.trim()}`}`);
      }
    }
  }
} finally {
  fs.rmSync(commitMessageFixtureDirectory, {recursive: true, force: true});
}

const ruleReviewFixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-rule-review-fixtures-'));
try {
  const worktree = path.join(ruleReviewFixtureDirectory, 'worktree');
  const binDirectory = path.join(ruleReviewFixtureDirectory, 'bin');
  const missingJunieBinDirectory = path.join(ruleReviewFixtureDirectory, 'without-junie-bin');
  const logDirectory = path.join(ruleReviewFixtureDirectory, 'logs');
  const startsFile = path.join(ruleReviewFixtureDirectory, 'reviewers-started.txt');
  const ruleReviewScript = path.join(plugin, 'skills/rule-review/scripts/run-rule-reviews.sh');
  const selectorScript = path.join(plugin, 'skills/developer-subagents/scripts/select-rules.mjs');
  fs.mkdirSync(worktree);
  fs.mkdirSync(binDirectory);
  fs.mkdirSync(missingJunieBinDirectory);
  fs.mkdirSync(logDirectory);
  for (const commandName of ['awk', 'basename', 'cat', 'cksum', 'cmp', 'date', 'diff', 'dirname', 'git', 'mkdir', 'node', 'sed', 'tr']) {
    const commandPath = (process.env.PATH ?? '').split(path.delimiter)
      .map(directory => path.join(directory, commandName))
      .find(candidate => {
        try {
          fs.accessSync(candidate, fs.constants.X_OK);
          return true;
        } catch {
          return false;
        }
      });
    if (commandPath) fs.symlinkSync(commandPath, path.join(missingJunieBinDirectory, commandName));
    else fail(`rule-review fixture could not locate ${commandName} for isolated PATH`);
  }

  const runFixtureGit = args => spawnSync('git', ['-C', worktree, ...args], {encoding: 'utf8'});
  const gitInit = runFixtureGit(['init', '--quiet']);
  if (gitInit.error || gitInit.status !== 0) {
    fail(`rule-review fixtures could not initialize a scratch git worktree: ${gitInit.error ?? gitInit.stderr}`);
  } else {
    const baseGoModule = 'module fixture\n';
    const changedGoModule = 'module fixture.changed\n';
    fs.writeFileSync(path.join(worktree, 'go.mod'), baseGoModule);
    fs.mkdirSync(path.join(worktree, '.agents'), {recursive: true});
    fs.mkdirSync(path.join(worktree, 'docs'), {recursive: true});
    fs.writeFileSync(path.join(worktree, '.agents/guidelines.json'), JSON.stringify({guidelines: [
      {source: 'docs/project-go.md', paths: ['**/*.go']},
    ]}));
    fs.writeFileSync(path.join(worktree, 'docs/project-go.md'), 'Project Go rules\n');
    const addBase = runFixtureGit(['add', 'go.mod', '.agents/guidelines.json', 'docs/project-go.md']);
    const commitBase = addBase.status === 0
      ? runFixtureGit(['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'base'])
      : addBase;
    if (addBase.error || addBase.status !== 0 || commitBase.error || commitBase.status !== 0) {
      fail(`rule-review fixtures could not commit their base: ${addBase.error ?? addBase.stderr ?? commitBase.error ?? commitBase.stderr}`);
    } else {
      const baseRef = runFixtureGit(['rev-parse', 'HEAD']).stdout.trim();
      fs.writeFileSync(path.join(worktree, 'go.mod'), changedGoModule);
      const specialGoPath = 'dir with space/Zürich.go';
      fs.mkdirSync(path.dirname(path.join(worktree, specialGoPath)), {recursive: true});
      fs.writeFileSync(path.join(worktree, specialGoPath), 'package fixture\n');
      const addChange = runFixtureGit(['add', 'go.mod', specialGoPath]);
      const commitChange = addChange.status === 0
        ? runFixtureGit(['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'change'])
        : addChange;
      if (addChange.error || addChange.status !== 0 || commitChange.error || commitChange.status !== 0) {
        fail(`rule-review fixtures could not commit their change: ${addChange.error ?? addChange.stderr ?? commitChange.error ?? commitChange.stderr}`);
      } else {
        const stub = `#!/bin/sh
set -u
rules_file=
while [ "$#" -gt 0 ]; do
  if [ "$1" = --ide-guidelines ]; then
    rules_file=$2
    shift 2
  else
    shift
  fi
done
reviewer=$(basename "$rules_file" .rules.md)
run_directory=$(dirname "$rules_file")
printf '%s\\n' "$reviewer" >> "$RULE_REVIEW_STARTS"
if [ "$reviewer" = "$RULE_REVIEW_MISSING_REVIEWER" ]; then
  :
elif [ "$reviewer" = "$RULE_REVIEW_INVALID_REVIEWER" ]; then
  printf '{invalid json' > "$run_directory/$reviewer.findings.json"
elif [ "$reviewer" = "$RULE_REVIEW_NON_ARRAY_REVIEWER" ]; then
  printf '{"value":"%s"}\\n' "$reviewer" > "$run_directory/$reviewer.findings.json"
else
  printf '[{"value":"%s"}]\\n' "$reviewer" > "$run_directory/$reviewer.findings.json"
fi
if [ "$reviewer" = "$RULE_REVIEW_MODIFY_REVIEWER" ]; then
  printf '\\nmodified by reviewer\\n' >> "$RULE_REVIEW_WORKTREE/go.mod"
fi
if [ "$reviewer" = "$RULE_REVIEW_COMMIT_REVIEWER" ]; then
  printf '\\ncommitted by reviewer\\n' >> "$RULE_REVIEW_WORKTREE/go.mod"
  git -C "$RULE_REVIEW_WORKTREE" -c user.name=fixture -c user.email=fixture@example.invalid add go.mod
  git -C "$RULE_REVIEW_WORKTREE" -c user.name=fixture -c user.email=fixture@example.invalid commit --quiet -m reviewer-change
fi
`;
        const stubPath = path.join(binDirectory, 'junie');
        fs.writeFileSync(stubPath, stub);
        fs.chmodSync(stubPath, 0o755);

        const expectedReviewers = [
          'code-general',
          'code-golang-conventions',
          'code-golang-errors',
          'code-golang-structure',
          'project',
        ];
        const runRuleReview = (base, options = {}) => {
          fs.writeFileSync(startsFile, '');
          const environment = {
            ...process.env,
            AGENTS_LOG_DIR: logDirectory,
            PATH: options.withoutJunie
              ? missingJunieBinDirectory
              : `${binDirectory}${path.delimiter}${process.env.PATH ?? ''}`,
            REVIEWER_LIMIT: options.reviewerLimit ?? '',
            RULE_REVIEW_COMMIT_REVIEWER: options.commitReviewer ?? '',
            RULE_REVIEW_INVALID_REVIEWER: options.invalidReviewer ?? '',
            RULE_REVIEW_MISSING_REVIEWER: options.missingReviewer ?? '',
            RULE_REVIEW_MODIFY_REVIEWER: options.modifyReviewer ?? '',
            RULE_REVIEW_NON_ARRAY_REVIEWER: options.nonArrayReviewer ?? '',
            RULE_REVIEW_STARTS: startsFile,
            RULE_REVIEW_WORKTREE: worktree,
          };
          const result = spawnSync(ruleReviewScript, [worktree, base], {
            cwd: ruleReviewFixtureDirectory,
            encoding: 'utf8',
            env: environment,
          });
          const runNames = fs.readdirSync(logDirectory).filter(name => name.startsWith('rule-review-')).sort();
          const runDirectory = runNames.length ? path.join(logDirectory, runNames[runNames.length - 1]) : '';
          const startedReviewers = fs.readFileSync(startsFile, 'utf8').trim().split(/\r?\n/).filter(Boolean).sort();
          return {result, runDirectory, startedReviewers};
        };

        const headRef = runFixtureGit(['rev-parse', 'HEAD']).stdout.trim();
        const missingJunieRun = runRuleReview('invalid-base', {withoutJunie: true});
        if (missingJunieRun.result.error || missingJunieRun.result.status !== 1 ||
            missingJunieRun.result.stdout !== '' || missingJunieRun.result.stderr !== 'junie not found\n' ||
            missingJunieRun.startedReviewers.length) {
          fail(`rule-review fixture "missing junie" must stop before diff and selection: ${missingJunieRun.result.error ?? missingJunieRun.result.stderr}`);
        }

        const invalidLimitRun = runRuleReview('invalid-base', {reviewerLimit: '0'});
        if (invalidLimitRun.result.error || invalidLimitRun.result.status !== 2 ||
            !invalidLimitRun.result.stderr.includes('REVIEWER_LIMIT must be a positive integer: 0') ||
            invalidLimitRun.startedReviewers.length) {
          fail(`rule-review fixture "invalid reviewer limit" must fail before diff with exit 2: ${invalidLimitRun.result.error ?? invalidLimitRun.result.stderr}`);
        }

        const emptyRun = runRuleReview(headRef);
        if (emptyRun.result.error || emptyRun.result.status !== 0 || !emptyRun.result.stdout.includes('No changed paths')) {
          fail(`rule-review fixture "no changed paths" must print a message and exit 0: ${emptyRun.result.error ?? emptyRun.result.stderr}`);
        }
        if (emptyRun.startedReviewers.length) fail('rule-review fixture "no changed paths" must not start reviewers');

        const normalRun = runRuleReview(baseRef);
        if (normalRun.result.error || normalRun.result.status !== 0) {
          fail(`rule-review fixture "review and merge" must exit 0: ${normalRun.result.error ?? `${normalRun.result.stderr}\n${normalRun.result.stdout}`}`);
        } else {
          if (JSON.stringify(normalRun.startedReviewers) !== JSON.stringify([...expectedReviewers].sort())) {
            fail(`rule-review fixture "reviewer selection" must start only Go skills and project: ${normalRun.startedReviewers.join(', ')}`);
          }
          const changedPaths = fs.readFileSync(path.join(normalRun.runDirectory, 'changed.txt'), 'utf8').split('\0').filter(Boolean);
          if (!changedPaths.includes(specialGoPath) || !changedPaths.includes('go.mod')) {
            fail('rule-review fixture "changed paths" must preserve dir with space/Zürich.go and go.mod');
          }
          const reviewDiff = fs.readFileSync(path.join(normalRun.runDirectory, 'review.diff'), 'utf8');
          if (!reviewDiff.includes('diff --git a/go.mod') || !reviewDiff.includes('package fixture')) {
            fail('rule-review fixture "review diff" must contain the requested base-to-HEAD change');
          }

          const ruleReviewBody = read('plugins/agents/skills/rule-review/SKILL.md')
            .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
          for (const reviewer of expectedReviewers) {
            const rulesFilePath = path.join(normalRun.runDirectory, `${reviewer}.rules.md`);
            if (!fs.existsSync(rulesFilePath)) {
              fail(`rule-review fixture "${reviewer} rules" must create its rule list`);
              continue;
            }
            const rulesFile = fs.readFileSync(rulesFilePath, 'utf8');
            const ruleListMarker = '# Your rule list\n';
            const ruleListIndex = rulesFile.indexOf(ruleListMarker);
            if (rulesFile.slice(0, ruleListIndex).trim() !== ruleReviewBody || ruleListIndex < 0) {
              fail(`rule-review fixture "${reviewer} rules" must contain the rule-review body without frontmatter`);
              continue;
            }
            const ruleList = rulesFile.slice(ruleListIndex + ruleListMarker.length).trim();
            if (reviewer === 'project') {
              const projectGuidelineRuleList = [
                "The project's own rules: AGENTS.md at the root and in each changed path, and the guideline files they link.",
                'Project guideline files: docs/project-go.md',
              ].join('\n');
              if (ruleList !== projectGuidelineRuleList) {
                fail('rule-review fixture "project rules" must direct the reviewer to project guidance');
              }
            } else {
              const selectedRules = spawnSync(process.execPath, [selectorScript, '--rules-only', reviewer], {
                cwd: worktree,
                encoding: 'utf8',
              });
              if (selectedRules.error || selectedRules.status !== 0 || ruleList !== selectedRules.stdout.trim()) {
                fail(`rule-review fixture "${reviewer} rules" must contain only that skill's rules`);
              }
            }
            if (!fs.existsSync(path.join(normalRun.runDirectory, `${reviewer}.log`))) {
              fail(`rule-review fixture "${reviewer} log" must capture Junie's output`);
            }
          }

          const mergedFindings = JSON.parse(fs.readFileSync(path.join(normalRun.runDirectory, 'findings.json'), 'utf8'));
          if (!Array.isArray(mergedFindings) || mergedFindings.length !== expectedReviewers.length ||
              expectedReviewers.some(reviewer => !mergedFindings.some(finding => finding.reviewer === reviewer && finding.value === reviewer))) {
            fail('rule-review fixture "merged findings" must include every finding and its reviewer');
          }
          for (const reviewer of expectedReviewers) {
            if (!normalRun.result.stdout.includes(`${reviewer}: 1 finding`)) {
              fail(`rule-review fixture "summary" must report findings for ${reviewer}`);
            }
          }
          if (!normalRun.result.stdout.includes(path.join(normalRun.runDirectory, 'findings.json'))) {
            fail('rule-review fixture "summary" must print the findings.json path');
          }
        }

        const invalidRun = runRuleReview(baseRef, {invalidReviewer: 'code-golang-errors'});
        if (invalidRun.result.error || invalidRun.result.status !== 1) {
          fail(`rule-review fixture "invalid JSON" must report a reviewer error: ${invalidRun.result.error ?? invalidRun.result.stderr}`);
        } else {
          const invalidFindings = JSON.parse(fs.readFileSync(path.join(invalidRun.runDirectory, 'findings.json'), 'utf8'));
          if (!invalidFindings.some(finding => finding.reviewer === 'code-golang-errors' && finding.error)) {
            fail('rule-review fixture "invalid JSON" must add an error entry for the reviewer');
          }
        }

        const missingRun = runRuleReview(baseRef, {missingReviewer: 'code-golang-errors'});
        if (missingRun.result.error || missingRun.result.status !== 1) {
          fail(`rule-review fixture "missing findings" must report a reviewer error: ${missingRun.result.error ?? missingRun.result.stderr}`);
        } else {
          const missingFindings = JSON.parse(fs.readFileSync(path.join(missingRun.runDirectory, 'findings.json'), 'utf8'));
          if (!missingFindings.some(finding => finding.reviewer === 'code-golang-errors' && finding.error === 'findings file is missing')) {
            fail('rule-review fixture "missing findings" must add a missing-file error entry');
          }
        }

        const nonArrayRun = runRuleReview(baseRef, {nonArrayReviewer: 'code-golang-errors'});
        if (nonArrayRun.result.error || nonArrayRun.result.status !== 1) {
          fail(`rule-review fixture "non-array findings" must report a reviewer error: ${nonArrayRun.result.error ?? nonArrayRun.result.stderr}`);
        } else {
          const nonArrayFindings = JSON.parse(fs.readFileSync(path.join(nonArrayRun.runDirectory, 'findings.json'), 'utf8'));
          if (!nonArrayFindings.some(finding => finding.reviewer === 'code-golang-errors' && finding.error === 'findings file is not a JSON array')) {
            fail('rule-review fixture "non-array findings" must add a type error entry');
          }
        }

        const mutationRun = runRuleReview(baseRef, {modifyReviewer: 'project'});
        if (mutationRun.result.error || mutationRun.result.status !== 3 ||
            !mutationRun.result.stderr.includes('RR-1')) {
          fail(`rule-review fixture "already modified file" must warn and exit 3 when Junie changes its contents: ${mutationRun.result.error ?? mutationRun.result.stderr}`);
        }
        fs.writeFileSync(path.join(worktree, 'go.mod'), changedGoModule);

        fs.writeFileSync(path.join(worktree, 'go.mod'), `${changedGoModule}\npre-existing change\n`);
        const alreadyModifiedRun = runRuleReview(baseRef, {modifyReviewer: 'project'});
        if (alreadyModifiedRun.result.error || alreadyModifiedRun.result.status !== 3 ||
            !alreadyModifiedRun.result.stderr.includes('RR-1')) {
          fail(`rule-review fixture "already modified file" must warn and exit 3 when Junie edits an already-modified file: ${alreadyModifiedRun.result.error ?? alreadyModifiedRun.result.stderr}`);
        }
        fs.writeFileSync(path.join(worktree, 'go.mod'), changedGoModule);

        const commitRun = runRuleReview(baseRef, {commitReviewer: 'project'});
        if (commitRun.result.error || commitRun.result.status !== 3 || !commitRun.result.stderr.includes('RR-1')) {
          fail(`rule-review fixture "reviewer commit" must warn and exit 3 when Junie commits: ${commitRun.result.error ?? commitRun.result.stderr}`);
        }
      }
    }
  }
} finally {
  fs.rmSync(ruleReviewFixtureDirectory, {recursive: true, force: true});
}

const installFixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-install-fixtures-'));
try {
  const installScript = path.join(root, 'install.sh');
  const nestedModuleProject = path.join(installFixtureDirectory, 'nested-module-project');
  const nestedModulePath = path.join(nestedModuleProject, 'services/backend/go.mod');
  fs.mkdirSync(path.dirname(nestedModulePath), {recursive: true});
  fs.writeFileSync(nestedModulePath, 'module fixture\n');
  const nestedProjectGitInit = spawnSync('git', ['init', '--quiet', nestedModuleProject], {encoding: 'utf8'});
  const nestedProjectAdd = nestedProjectGitInit.status === 0
    ? spawnSync('git', ['-C', nestedModuleProject, 'add', 'services/backend/go.mod'], {encoding: 'utf8'})
    : nestedProjectGitInit;
  if (nestedProjectGitInit.error || nestedProjectGitInit.status !== 0 || nestedProjectAdd.error || nestedProjectAdd.status !== 0) {
    fail(`install fixture could not track nested go.mod: ${nestedProjectGitInit.error ?? nestedProjectGitInit.stderr ?? nestedProjectAdd.error ?? nestedProjectAdd.stderr}`);
  } else {
    const nestedInstall = spawnSync('bash', [installScript, '--target', nestedModuleProject, '--claude-rules'], {encoding: 'utf8'});
    const goTestingRule = path.join(nestedModuleProject, '.claude/rules/agents-code-golang-testing.md');
    if (nestedInstall.error || nestedInstall.status !== 0 || !fs.existsSync(goTestingRule)) {
      fail(`install fixture "nested tracked go.mod" must write code-golang-testing: ${nestedInstall.error ?? nestedInstall.stderr}`);
    }
  }

  const projectWithoutModule = path.join(installFixtureDirectory, 'without-module');
  fs.mkdirSync(projectWithoutModule);
  const noModuleGitInit = spawnSync('git', ['init', '--quiet', projectWithoutModule], {encoding: 'utf8'});
  if (noModuleGitInit.error || noModuleGitInit.status !== 0) {
    fail(`install fixture could not initialize project without go.mod: ${noModuleGitInit.error ?? noModuleGitInit.stderr}`);
  } else {
    const noModuleInstall = spawnSync('bash', [installScript, '--target', projectWithoutModule, '--claude-rules'], {encoding: 'utf8'});
    const goTestingRule = path.join(projectWithoutModule, '.claude/rules/agents-code-golang-testing.md');
    if (noModuleInstall.error || noModuleInstall.status !== 0 || fs.existsSync(goTestingRule)) {
      fail(`install fixture "missing go.mod" must omit code-golang-testing: ${noModuleInstall.error ?? noModuleInstall.stderr}`);
    }
  }

  const nonGitProject = path.join(installFixtureDirectory, 'non-git-project');
  fs.mkdirSync(nonGitProject);
  fs.writeFileSync(path.join(nonGitProject, 'go.mod'), 'module fixture\n');
  const nonGitInstall = spawnSync('bash', [installScript, '--target', nonGitProject, '--claude-rules'], {encoding: 'utf8'});
  const nonGitGoTestingRule = path.join(nonGitProject, '.claude/rules/agents-code-golang-testing.md');
  if (nonGitInstall.error || nonGitInstall.status !== 0 || !fs.existsSync(nonGitGoTestingRule)) {
    fail(`install fixture "non-git root go.mod" must write code-golang-testing: ${nonGitInstall.error ?? nonGitInstall.stderr}`);
  }
} finally {
  fs.rmSync(installFixtureDirectory, {recursive: true, force: true});
}

const docsIndex = fs.readFileSync(path.join(docsDir, 'README.md'), 'utf8');
for (const doc of documentationFiles) {
  const docPath = path.relative(plugin, doc);
  const indexPath = path.relative(docsDir, doc);
  if (!docsIndex.includes(`](${indexPath})`)) fail(`docs/README.md: does not index ${docPath}`);
  const fm = fs.readFileSync(doc, 'utf8').match(/^---\n([\s\S]*?)\n---\n/);
  if (!fm || !/^summary: \S/m.test(fm[1]) || !/^rules: \S/m.test(fm[1]) || !/^updated: \d{4}-\d{2}-\d{2}$/m.test(fm[1])) fail(`${docPath}: frontmatter needs summary, rules and updated`);
  const rules = fm?.[1].match(/^rules: (.+)$/m)?.[1];
  if (rules && !fs.existsSync(path.resolve(path.dirname(doc), rules))) fail(`${docPath}: rules points to missing ${rules}`);
}
const slug = h => h.toLowerCase().trim().replace(/[^\w\- ]/g, '').replace(/ /g, '-');
for (const file of [...walk(skillsDir), ...walk(docsDir)].filter(f => f.endsWith('.md'))) {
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
const linkedDocs = new Set(walk(skillsDir).flatMap(file => [...fs.readFileSync(file, 'utf8').matchAll(/\]\(([^)\s]+)\)/g)]
  .filter(match => !/^[a-z]+:/i.test(match[1]))
  .map(match => path.resolve(path.dirname(file), match[1].split('#')[0]))));
for (const doc of documentationFiles) {
  const docPath = path.relative(plugin, doc);
  const mentionedInAnotherDoc = documentationFiles.some(otherDoc => otherDoc !== doc && fs.readFileSync(otherDoc, 'utf8').includes(path.basename(doc)));
  if (!linkedDocs.has(doc) && !mentionedInAnotherDoc) fail(`${docPath}: not linked from any skill or doc`);
}

for (const doc of ['AGENTS.md', 'README.md']) {
  const text = read(doc);
  for (const skill of skills) if (!text.includes(`\`${skill}\``)) fail(`${doc}: does not mention skill \`${skill}\``);
}

const shellScripts = [path.join(root, 'install.sh'), ...walk(path.join(plugin, 'skills')).filter(f => f.endsWith('.sh'))];
shellScripts.push(...walk(path.join(plugin, 'hooks')).filter(f => f.endsWith('.sh')));
const developerScriptDirectory = path.join(plugin, 'skills/developer-subagents/scripts');
const runnerSetupPath = path.join(developerScriptDirectory, 'runner-setup.sh');
const runnerScriptNames = ['run-junie.sh', 'run-claude.sh', 'run-opencode.sh', 'run-agy.sh'];
const runnerSetupFunctions = ['load_commit_identity', 'select_rules', 'read_plugin_version', 'mark_developer_run'];
if (!fs.existsSync(runnerSetupPath)) {
  fail('developer runners must share scripts/runner-setup.sh');
} else {
  const runnerSetupText = fs.readFileSync(runnerSetupPath, 'utf8');
  for (const functionName of runnerSetupFunctions) {
    if (!runnerSetupText.includes(`${functionName}() {`)) fail(`runner-setup.sh must define ${functionName}`);
  }
  if (!runnerSetupText.includes('export AGENTS_DEVELOPER_WORKTREE')) fail('runner-setup.sh must export AGENTS_DEVELOPER_WORKTREE');
}
for (const runnerScriptName of runnerScriptNames) {
  const runnerPath = path.join(developerScriptDirectory, runnerScriptName);
  const runnerText = fs.readFileSync(runnerPath, 'utf8');
  if (!runnerText.includes('. "$script_dir/runner-setup.sh"')) fail(`${runnerScriptName} must source runner-setup.sh`);
  for (const functionName of runnerSetupFunctions) {
    const functionCallPattern = new RegExp(`^\\s*${functionName}(?:\\s|$)`, 'm');
    if (!functionCallPattern.test(runnerText)) fail(`${runnerScriptName} must call ${functionName}`);
  }
}
for (const script of shellScripts) {
  const sh = spawnSync('bash', ['-n', script], {stdio: 'inherit'});
  if (sh.status !== 0) fail(`${path.relative(root, script)}: shell syntax check failed`);
}

const githubScriptsDirectory = path.join(plugin, 'skills/contribute-cli/scripts');
const githubScriptFixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-github-script-fixtures-'));
try {
  const githubStubDirectory = path.join(githubScriptFixtureDirectory, 'bin');
  const githubTemporaryDirectory = path.join(githubScriptFixtureDirectory, 'tmp');
  const githubWorktree = path.join(githubScriptFixtureDirectory, 'worktree');
  const githubLogPath = path.join(githubScriptFixtureDirectory, 'gh.log');
  const issueLogPath = path.join(githubScriptFixtureDirectory, 'issue.log');
  const gitLogPath = path.join(githubScriptFixtureDirectory, 'git.log');
  const gitEnvironmentLogPath = path.join(githubScriptFixtureDirectory, 'git-env.log');
  const sleepLogPath = path.join(githubScriptFixtureDirectory, 'sleep.log');
  fs.mkdirSync(githubStubDirectory);
  fs.mkdirSync(githubTemporaryDirectory);
  fs.mkdirSync(githubWorktree);

  const ghStubPath = path.join(githubStubDirectory, 'gh');
  fs.writeFileSync(ghStubPath, [
    '#!/bin/sh',
    'set -eu',
    'case "$1:$2" in',
    '  pr:view)',
    '    if [ -n "${GH_VIEW_COUNT_FILE:-}" ]; then',
    '      viewCount=0',
    '      if [ -f "$GH_VIEW_COUNT_FILE" ]; then read -r viewCount < "$GH_VIEW_COUNT_FILE"; fi',
    '      viewCount=$((viewCount + 1))',
    '      printf \'%s\\n\' "$viewCount" > "$GH_VIEW_COUNT_FILE"',
    '      if [ "$viewCount" -eq 1 ]; then printf \'%s\\n\' "$MERGE_PR_DATA_FIRST"; else printf \'%s\\n\' "$MERGE_PR_DATA"; fi',
    '    else printf \'%s\\n\' "$MERGE_PR_DATA"; fi',
    '    ;;',
    '  pr:merge)',
    '    if [ -n "${GH_MERGE_FAIL:-}" ]; then printf \'gh says no\\n\' >&2; exit 1; fi',
    '    printf \'%s\\n\' "$@" >> "$GH_LOG"',
    '    ;;',
    '  api:-H) printf \'%s\\n\' "${MERGE_PR_STACK:-}" ;;',
    '  api:user) printf \'ai-contributor-helper[bot]\\n\' ;;',
    '  api:graphql)',
    '    case "$*" in',
    '      *viewer*) printf \'ai-contributor-helper[bot]\\n\' ;;',
    '      *)',
    '        printf \'%s\\n\' "$@" >> "$ISSUE_LOG"',
    '        case "$*" in',
    '          *child:issue*) printf \'{"data":{"repository":{"parent":{"databaseId":101},"child":{"databaseId":202,"parent":{"number":3}}}}}\\n\' ;;',
    '          *issueTypes*) printf \'{"data":{"repository":{"issue":{"id":"I_issue"},"issueTypes":{"nodes":[{"id":"T_task","name":"Task"}]}}}}\\n\' ;;',
    '          *updateIssueIssueType*) printf \'{"data":{}}\\n\' ;;',
    '          *) printf \'unexpected issue GraphQL query: %s\\n\' "$*" >&2; exit 64 ;;',
    '        esac',
    '        ;;',
    '    esac',
    '    ;;',
    '  api:-X) printf \'%s\\n\' "$@" >> "$ISSUE_LOG" ;;',
    '  api:repos/*) printf \'%s\\n\' "$@" >> "$ISSUE_LOG"; printf \'1\\n\' ;;',
    '  issue:create) printf \'%s\\n\' "$@" >> "$ISSUE_LOG"; printf \'https://github.com/owner/repository/issues/45\\n\' ;;',
    '  *) printf \'unexpected gh command: %s\\n\' "$*" >&2; exit 64 ;;',
    'esac',
  ].join('\n') + '\n');
  fs.chmodSync(ghStubPath, 0o755);
  const contributeStubPath = path.join(githubStubDirectory, 'contribute');
  fs.writeFileSync(contributeStubPath, [
    '#!/bin/sh',
    'set -eu',
    '[ "$#" -eq 1 ] && [ "$1" = token ] || exit 64',
    'printf \'%s\\n\' "${CONTRIBUTE_TOKEN:-ghs_fixture}"',
  ].join('\n') + '\n');
  fs.chmodSync(contributeStubPath, 0o755);
  const gitStubPath = path.join(githubStubDirectory, 'git');
  fs.writeFileSync(gitStubPath, [
    '#!/bin/sh',
    'set -eu',
    'printf \'%s\\n\' "$@" >> "$GIT_LOG"',
    'env | grep \'^GIT_CONFIG_\' | sort >> "$GIT_ENV_LOG" || true',
    'if { [ "$1" = remote ] && [ "$2" = get-url ]; } || { [ "$1" = -C ] && [ "$3" = remote ]; }; then',
    '  printf \'git@github.com:owner/repository.git\\n\'',
    'fi',
  ].join('\n') + '\n');
  fs.chmodSync(gitStubPath, 0o755);
  const sleepStubPath = path.join(githubStubDirectory, 'sleep');
  fs.writeFileSync(sleepStubPath, [
    '#!/bin/sh',
    'set -eu',
    '[ "$#" -eq 1 ] && [ "$1" = 60 ] || exit 64',
    'printf \'%s\\n\' "$1" >> "$SLEEP_LOG"',
  ].join('\n') + '\n');
  fs.chmodSync(sleepStubPath, 0o755);

  const githubFixtureEnvironment = {
    ...process.env,
    PATH: `${githubStubDirectory}${path.delimiter}${process.env.PATH}`,
    REPO: 'owner/repository',
    TMPDIR: githubTemporaryDirectory,
    GH_LOG: githubLogPath,
    ISSUE_LOG: issueLogPath,
    GIT_LOG: gitLogPath,
    GIT_ENV_LOG: gitEnvironmentLogPath,
    SLEEP_LOG: sleepLogPath,
  };
  const ghAppScript = path.join(githubScriptsDirectory, 'gh-app.sh');
  const ghAppResult = spawnSync('bash', ['-c', [
    'set +e; set +u; set +o pipefail; before=$-; . "$1" || exit; after=$-;',
    '[ "$before" = "$after" ] && [ "$GH_TOKEN" = ghs_fixture ] && [ "$REPO" = owner/repository ]',
  ].join(' '), 'fixture', ghAppScript], {
    cwd: githubWorktree,
    env: {...githubFixtureEnvironment, REPO: '', GIT_LOG: gitLogPath},
    encoding: 'utf8',
  });
  if (ghAppResult.error || ghAppResult.status !== 0) {
    fail(`gh-app fixture must export the app token and origin repository without changing caller shell options: ${ghAppResult.error ?? `exit ${ghAppResult.status}: ${ghAppResult.stdout.trim()} ${ghAppResult.stderr.trim()}`}`);
  }
  const invalidTokenResult = spawnSync('bash', ['-c', '. "$1"', 'fixture', ghAppScript], {
    cwd: githubWorktree,
    env: {...githubFixtureEnvironment, CONTRIBUTE_TOKEN: 'ghp_not-an-app-token'},
    encoding: 'utf8',
  });
  if (invalidTokenResult.error || invalidTokenResult.status === 0 || !invalidTokenResult.stderr.includes('app token')) {
    fail(`gh-app fixture must refuse a token that does not start with ghs_: ${invalidTokenResult.error ?? `exit ${invalidTokenResult.status}: ${invalidTokenResult.stdout.trim()} ${invalidTokenResult.stderr.trim()}`}`);
  }

  const mergeScript = path.join(githubScriptsDirectory, 'merge-pr.sh');
  const expectedHead = '0123456789abcdef0123456789abcdef01234567';
  const approvedReview = {author: {login: 'owner'}, state: 'APPROVED', submittedAt: '2026-01-01T10:00:00Z'};
  const successfulCheck = {name: 'CI gate', status: 'COMPLETED', conclusion: 'SUCCESS'};
  const basePullRequest = {
    headRefOid: expectedHead,
    author: {login: 'app/ai-contributor-helper'}, // the shape `gh pr view` returns for an app; the viewer login is "<slug>[bot]"
    baseRefName: 'feature/work',
    reviews: [approvedReview],
    statusCheckRollup: [successfulCheck],
  };
  const mergeRefusalFixtures = [
    {name: 'head moved', pullRequest: {...basePullRequest, headRefOid: 'fedcba9876543210fedcba9876543210fedcba98'}, reason: 'head moved'},
    {name: 'wrong author', pullRequest: {...basePullRequest, author: {login: 'someone-else'}}, reason: 'PR author does not match app'},
    {name: 'not approved', pullRequest: {...basePullRequest, reviews: [{...approvedReview, state: 'COMMENTED'}]}, reason: 'owner has not approved'},
    {name: 'approval followed by changes requested', pullRequest: {...basePullRequest, reviews: [approvedReview, {author: {login: 'reviewer'}, state: 'CHANGES_REQUESTED', submittedAt: '2026-01-01T11:00:00Z'}]}, reason: 'changes requested after approval'},
    {name: 'check failed', pullRequest: {...basePullRequest, statusCheckRollup: [{...successfulCheck, conclusion: 'FAILURE'}]}, reason: 'required check CI gate did not pass'},
    {name: 'wrong author with an explicit --author', pullRequest: basePullRequest, args: ['--author', 'someone-else[bot]'], reason: 'PR author does not match app'},
    {name: 'later changes requested after owner comment', pullRequest: {...basePullRequest, reviews: [approvedReview, {author: {login: 'owner'}, state: 'COMMENTED', submittedAt: '2026-01-01T10:30:00Z'}, {author: {login: 'reviewer'}, state: 'CHANGES_REQUESTED', submittedAt: '2026-01-01T11:00:00Z'}]}, reason: 'changes requested after approval'},
    {name: 'base prefix mismatch', pullRequest: basePullRequest, args: ['--base-prefix', 'main'], reason: 'base branch does not match prefix'},
  ];
  for (const fixture of mergeRefusalFixtures) {
    fs.writeFileSync(githubLogPath, '');
    const result = spawnSync('bash', [mergeScript, '43', expectedHead, ...(fixture.args ?? [])], {
      cwd: githubWorktree,
      env: {...githubFixtureEnvironment, MERGE_PR_DATA: JSON.stringify(fixture.pullRequest)},
      encoding: 'utf8',
    });
    if (result.error || result.status === 0 || result.stdout !== '' || result.stderr.trim() !== fixture.reason) {
      fail(`merge-pr fixture "${fixture.name}" must refuse with only "${fixture.reason}": ${result.error ?? `exit ${result.status}: ${result.stdout.trim()} ${result.stderr.trim()}`}`);
    }
    if (fs.readFileSync(githubLogPath, 'utf8') !== '') fail(`merge-pr fixture "${fixture.name}" must not call gh pr merge`);
  }
  fs.writeFileSync(githubLogPath, '');
  const invalidPullRequestResult = spawnSync('bash', [mergeScript, 'not-a-number', expectedHead], {
    cwd: githubWorktree,
    env: githubFixtureEnvironment,
    encoding: 'utf8',
  });
  if (invalidPullRequestResult.error || invalidPullRequestResult.status === 0 ||
      invalidPullRequestResult.stdout !== '' || invalidPullRequestResult.stderr.trim() !== 'PR number must be a positive integer' ||
      fs.readFileSync(githubLogPath, 'utf8') !== '') {
    fail(`merge-pr fixture must reject an invalid PR ID before merging: ${invalidPullRequestResult.error ?? `exit ${invalidPullRequestResult.status}: ${invalidPullRequestResult.stdout.trim()} ${invalidPullRequestResult.stderr.trim()}`}`);
  }
  fs.writeFileSync(githubLogPath, '');
  const mergeSuccessResult = spawnSync('bash', [mergeScript, '43', expectedHead], {
    cwd: githubWorktree,
    env: {...githubFixtureEnvironment, MERGE_PR_DATA: JSON.stringify(basePullRequest)},
    encoding: 'utf8',
  });
  const mergeLog = fs.readFileSync(githubLogPath, 'utf8');
  if (mergeSuccessResult.error || mergeSuccessResult.status !== 0 || mergeSuccessResult.stderr !== '' ||
      !mergeLog.includes('pr\nmerge\n43\n') || !mergeLog.includes('--squash\n') ||
      !mergeLog.includes(`--match-head-commit\n${expectedHead}\n`)) {
    fail(`merge-pr success fixture must squash-merge with the matched head SHA: ${mergeSuccessResult.error ?? `exit ${mergeSuccessResult.status}: ${mergeSuccessResult.stdout.trim()} ${mergeSuccessResult.stderr.trim()} ${mergeLog.trim()}`}`);
  }

  const acceptedVariants = [
    {name: 'default author', args: []},
    {name: '--author in bot form', args: ['--author', 'ai-contributor-helper[bot]']},
    {name: '--author in app form', args: ['--author', 'app/ai-contributor-helper']},
    {name: 'owner comment after approval', args: [], pullRequest: {...basePullRequest, reviews: [approvedReview, {author: {login: 'owner'}, state: 'COMMENTED', submittedAt: '2026-01-01T10:30:00Z'}]}},
  ];
  for (const variant of acceptedVariants) {
    fs.writeFileSync(githubLogPath, '');
    const variantResult = spawnSync('bash', [mergeScript, '43', expectedHead, ...variant.args], {
      cwd: githubWorktree,
      env: {...githubFixtureEnvironment, MERGE_PR_DATA: JSON.stringify(variant.pullRequest ?? basePullRequest)},
      encoding: 'utf8',
    });
    if (variantResult.error || variantResult.status !== 0 || variantResult.stderr !== '' ||
        !fs.readFileSync(githubLogPath, 'utf8').includes(`--match-head-commit\n${expectedHead}\n`)) {
      fail(`merge-pr fixture "${variant.name}" must merge: ${variantResult.error ?? `exit ${variantResult.status}: ${variantResult.stdout.trim()} ${variantResult.stderr.trim()}`}`);
    }
  }

  fs.writeFileSync(githubLogPath, '');
  const stackedResult = spawnSync('bash', [mergeScript, '43', expectedHead], {
    cwd: githubWorktree,
    env: {...githubFixtureEnvironment, MERGE_PR_DATA: JSON.stringify(basePullRequest), MERGE_PR_STACK: '{"id":7}'},
    encoding: 'utf8',
  });
  if (stackedResult.error || stackedResult.status === 0 || stackedResult.stdout !== '' ||
      stackedResult.stderr.trim() !== 'stacked PR: merge the stack with gh stack merge after this check passes' ||
      fs.readFileSync(githubLogPath, 'utf8') !== '') {
    fail(`merge-pr fixture must refuse a stacked PR without merging: ${stackedResult.error ?? `exit ${stackedResult.status}: ${stackedResult.stdout.trim()} ${stackedResult.stderr.trim()}`}`);
  }
  const checkOnlyResult = spawnSync('bash', [mergeScript, '43', expectedHead, '--check-only'], {
    cwd: githubWorktree,
    env: {...githubFixtureEnvironment, MERGE_PR_DATA: JSON.stringify(basePullRequest), MERGE_PR_STACK: '{"id":7}'},
    encoding: 'utf8',
  });
  if (checkOnlyResult.error || checkOnlyResult.status !== 0 || checkOnlyResult.stderr !== '' ||
      fs.readFileSync(githubLogPath, 'utf8') !== '') {
    fail(`merge-pr --check-only fixture must pass a stacked PR without merging: ${checkOnlyResult.error ?? `exit ${checkOnlyResult.status}: ${checkOnlyResult.stdout.trim()} ${checkOnlyResult.stderr.trim()}`}`);
  }
  const checkOnlyFailureResult = spawnSync('bash', [mergeScript, '43', expectedHead, '--check-only'], {
    cwd: githubWorktree,
    env: {...githubFixtureEnvironment, MERGE_PR_DATA: JSON.stringify({...basePullRequest, author: {login: 'someone-else'}})},
    encoding: 'utf8',
  });
  if (checkOnlyFailureResult.error || checkOnlyFailureResult.status === 0 ||
      checkOnlyFailureResult.stderr.trim() !== 'PR author does not match app') {
    fail(`merge-pr --check-only fixture must still refuse a failed check: ${checkOnlyFailureResult.error ?? `exit ${checkOnlyFailureResult.status}: ${checkOnlyFailureResult.stderr.trim()}`}`);
  }
  const mergeFailureResult = spawnSync('bash', [mergeScript, '43', expectedHead], {
    cwd: githubWorktree,
    env: {...githubFixtureEnvironment, MERGE_PR_DATA: JSON.stringify(basePullRequest), GH_MERGE_FAIL: '1'},
    encoding: 'utf8',
  });
  if (mergeFailureResult.error || mergeFailureResult.status === 0 ||
      mergeFailureResult.stderr !== 'gh pr merge failed\ngh says no\n') {
    fail(`merge-pr fixture must print gh's stderr after the refusal reason: ${mergeFailureResult.error ?? `exit ${mergeFailureResult.status}: ${mergeFailureResult.stderr.trim()}`}`);
  }

  const pendingPullRequest = {...basePullRequest, statusCheckRollup: [{name: 'CI gate', status: 'IN_PROGRESS'}]};
  fs.writeFileSync(githubLogPath, '');
  fs.writeFileSync(sleepLogPath, '');
  const waitResult = spawnSync('bash', [mergeScript, '43', expectedHead, '--wait'], {
    cwd: githubWorktree,
    env: {
      ...githubFixtureEnvironment,
      GH_VIEW_COUNT_FILE: path.join(githubScriptFixtureDirectory, 'view-count'),
      MERGE_PR_DATA_FIRST: JSON.stringify(pendingPullRequest),
      MERGE_PR_DATA: JSON.stringify(basePullRequest),
    },
    encoding: 'utf8',
  });
  if (waitResult.error || waitResult.status !== 0 || fs.readFileSync(sleepLogPath, 'utf8') !== '60\n' ||
      !fs.readFileSync(githubLogPath, 'utf8').includes(`--match-head-commit\n${expectedHead}\n`)) {
    fail(`merge-pr --wait fixture must poll after 60 seconds and merge once the check passes: ${waitResult.error ?? `exit ${waitResult.status}: ${waitResult.stdout.trim()} ${waitResult.stderr.trim()}`}`);
  }

  fs.writeFileSync(githubLogPath, '');
  const noCheckPullRequest = {...basePullRequest, statusCheckRollup: [{...successfulCheck, conclusion: 'FAILURE'}]};
  const noCheckResult = spawnSync('bash', [mergeScript, '43', expectedHead, '--check', ''], {
    cwd: githubWorktree,
    env: {...githubFixtureEnvironment, MERGE_PR_DATA: JSON.stringify(noCheckPullRequest)},
    encoding: 'utf8',
  });
  if (noCheckResult.error || noCheckResult.status !== 0 || !noCheckResult.stderr.includes('warning: no required check') ||
      !fs.readFileSync(githubLogPath, 'utf8').includes(`--match-head-commit\n${expectedHead}\n`)) {
    fail(`merge-pr --check '' fixture must permit merging without a required check: ${noCheckResult.error ?? `exit ${noCheckResult.status}: ${noCheckResult.stdout.trim()} ${noCheckResult.stderr.trim()}`}`);
  }

  const issueToolsScript = path.join(githubScriptsDirectory, 'issue-tools.sh');
  const issueBodyPath = path.join(githubScriptFixtureDirectory, 'issue-body.md');
  fs.writeFileSync(issueBodyPath, 'Issue body\n');
  fs.writeFileSync(issueLogPath, '');
  const setParentResult = spawnSync('bash', ['-c', '. "$1"; set_parent 1 2', 'fixture', issueToolsScript], {
    cwd: githubWorktree,
    env: githubFixtureEnvironment,
    encoding: 'utf8',
  });
  const setParentLog = fs.readFileSync(issueLogPath, 'utf8');
  if (setParentResult.error || setParentResult.status !== 0 ||
      !setParentLog.includes('DELETE\nrepos/owner/repository/issues/3/sub_issue') ||
      !setParentLog.includes('sub_issue_id=202')) {
    fail(`issue-tools set_parent fixture must move the child from its previous parent: ${setParentResult.error ?? `exit ${setParentResult.status}: ${setParentResult.stdout.trim()} ${setParentResult.stderr.trim()} ${setParentLog.trim()}`}`);
  }

  fs.writeFileSync(issueLogPath, '');
  const existingParentResult = spawnSync('bash', ['-c', '. "$1"; set_parent 3 2', 'fixture', issueToolsScript], {
    cwd: githubWorktree,
    env: githubFixtureEnvironment,
    encoding: 'utf8',
  });
  const existingParentLog = fs.readFileSync(issueLogPath, 'utf8');
  if (existingParentResult.error || existingParentResult.status !== 0 ||
      existingParentLog.includes('sub_issues') || existingParentLog.includes('DELETE\n')) {
    fail(`issue-tools set_parent fixture must leave an existing relationship unchanged: ${existingParentResult.error ?? `exit ${existingParentResult.status}: ${existingParentResult.stdout.trim()} ${existingParentResult.stderr.trim()} ${existingParentLog.trim()}`}`);
  }

  fs.writeFileSync(issueLogPath, '');
  const setTypeResult = spawnSync('bash', ['-c', '. "$1"; set_type 2 Task', 'fixture', issueToolsScript], {
    cwd: githubWorktree,
    env: githubFixtureEnvironment,
    encoding: 'utf8',
  });
  if (setTypeResult.error || setTypeResult.status !== 0 ||
      !fs.readFileSync(issueLogPath, 'utf8').includes('updateIssueIssueType')) {
    fail(`issue-tools set_type fixture must update the issue type by name: ${setTypeResult.error ?? `exit ${setTypeResult.status}: ${setTypeResult.stdout.trim()} ${setTypeResult.stderr.trim()}`}`);
  }

  fs.writeFileSync(issueLogPath, '');
  const newIssueResult = spawnSync('bash', ['-c', '. "$1"; new_issue - Task bug title "$2"', 'fixture', issueToolsScript, issueBodyPath], {
    cwd: githubWorktree,
    env: githubFixtureEnvironment,
    encoding: 'utf8',
  });
  const newIssueLog = fs.readFileSync(issueLogPath, 'utf8');
  if (newIssueResult.error || newIssueResult.status !== 0 || newIssueResult.stdout !== '45\n' ||
      !newIssueLog.includes('--body-file') || !newIssueLog.includes('updateIssueIssueType')) {
    fail(`issue-tools new_issue fixture must create, type and print the issue number: ${newIssueResult.error ?? `exit ${newIssueResult.status}: ${newIssueResult.stdout.trim()} ${newIssueResult.stderr.trim()} ${newIssueLog.trim()}`}`);
  }

  fs.writeFileSync(issueLogPath, '');
  const invalidIssueIdResult = spawnSync('bash', ['-c', '. "$1"; set_parent bad 2', 'fixture', issueToolsScript], {
    cwd: githubWorktree,
    env: githubFixtureEnvironment,
    encoding: 'utf8',
  });
  if (invalidIssueIdResult.error || invalidIssueIdResult.status === 0 ||
      invalidIssueIdResult.stderr.trim() !== 'usage: set_parent <parent-number> <child-number>' ||
      fs.readFileSync(issueLogPath, 'utf8') !== '') {
    fail(`issue-tools set_parent fixture must reject an invalid issue ID before a GitHub request: ${invalidIssueIdResult.error ?? `exit ${invalidIssueIdResult.status}: ${invalidIssueIdResult.stdout.trim()} ${invalidIssueIdResult.stderr.trim()}`}`);
  }
  const missingChildIdResult = spawnSync('bash', ['-c', '. "$1"; set_parent 1', 'fixture', issueToolsScript], {
    cwd: githubWorktree,
    env: githubFixtureEnvironment,
    encoding: 'utf8',
  });
  if (missingChildIdResult.error || missingChildIdResult.status === 0 ||
      missingChildIdResult.stderr.trim() !== 'usage: set_parent <parent-number> <child-number>') {
    fail(`issue-tools set_parent fixture must report a missing child ID: ${missingChildIdResult.error ?? `exit ${missingChildIdResult.status}: ${missingChildIdResult.stdout.trim()} ${missingChildIdResult.stderr.trim()}`}`);
  }

  const pushScript = path.join(githubScriptsDirectory, 'push.sh');
  fs.writeFileSync(gitLogPath, '');
  fs.writeFileSync(gitEnvironmentLogPath, '');
  const pushResult = spawnSync('bash', [pushScript, githubWorktree, 'feature/test'], {
    cwd: githubWorktree,
    env: {...githubFixtureEnvironment, GH_TOKEN: '', GIT_LOG: gitLogPath},
    encoding: 'utf8',
  });
  const gitLog = fs.readFileSync(gitLogPath, 'utf8');
  const expectedAuthorization = Buffer.from('x-access-token:ghs_fixture').toString('base64');
  const gitEnvironmentLog = fs.readFileSync(gitEnvironmentLogPath, 'utf8');
  if (pushResult.error || pushResult.status !== 0 || !gitLog.includes('https://github.com/owner/repository.git') ||
      !gitEnvironmentLog.includes(`AUTHORIZATION: basic ${expectedAuthorization}`) ||
      !gitEnvironmentLog.includes('GIT_CONFIG_KEY_1=http.https://github.com/.extraheader') ||
      !gitEnvironmentLog.includes('GIT_CONFIG_KEY_0=credential.helper\n') || !gitEnvironmentLog.split('\n').includes('GIT_CONFIG_VALUE_0=') ||
      gitLog.includes(expectedAuthorization) || gitLog.includes('extraheader') || gitLog.includes('--no-verify')) {
    fail(`push fixture must convert the SSH origin and pass the app extraheader and an empty credential helper through the environment, not argv: ${pushResult.error ?? `exit ${pushResult.status}: ${pushResult.stdout.trim()} ${pushResult.stderr.trim()} ${gitLog.trim()}`}`);
  }
  fs.writeFileSync(gitLogPath, '');
  const noVerifyPushResult = spawnSync('bash', [pushScript, githubWorktree, '--no-verify'], {
    cwd: githubWorktree,
    env: {...githubFixtureEnvironment, GH_TOKEN: '', GIT_LOG: gitLogPath},
    encoding: 'utf8',
  });
  if (noVerifyPushResult.error || noVerifyPushResult.status === 0 ||
      !noVerifyPushResult.stderr.includes('--no-verify') || fs.readFileSync(gitLogPath, 'utf8') !== '') {
    fail(`push fixture must reject --no-verify before invoking git: ${noVerifyPushResult.error ?? `exit ${noVerifyPushResult.status}: ${noVerifyPushResult.stdout.trim()} ${noVerifyPushResult.stderr.trim()}`}`);
  }
  const missingPushArgumentsResult = spawnSync('bash', [pushScript], {
    cwd: githubWorktree,
    env: {...githubFixtureEnvironment, GH_TOKEN: '', GIT_LOG: gitLogPath},
    encoding: 'utf8',
  });
  if (missingPushArgumentsResult.error || missingPushArgumentsResult.status === 0 ||
      !missingPushArgumentsResult.stderr.startsWith('usage: push.sh ') || fs.readFileSync(gitLogPath, 'utf8') !== '') {
    fail(`push fixture must report missing arguments without calling git: ${missingPushArgumentsResult.error ?? `exit ${missingPushArgumentsResult.status}: ${missingPushArgumentsResult.stdout.trim()} ${missingPushArgumentsResult.stderr.trim()}`}`);
  }
} finally {
  fs.rmSync(githubScriptFixtureDirectory, {recursive: true, force: true});
}

const doctorScript = path.join(plugin, 'skills/project-setup/scripts/doctor.sh');
const doctorFixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-doctor-fixtures-'));
try {
  const doctorHome = path.join(doctorFixtureDirectory, 'home');
  const doctorToolsDirectory = path.join(doctorFixtureDirectory, 'tools');
  const doctorDeveloperDirectory = path.join(doctorFixtureDirectory, 'developer-tools');
  fs.mkdirSync(doctorHome);
  fs.mkdirSync(doctorToolsDirectory);
  fs.mkdirSync(doctorDeveloperDirectory);

  const findExecutable = executableName => {
    for (const directory of process.env.PATH.split(path.delimiter)) {
      const executablePath = path.join(directory || '.', executableName);
      try {
        fs.accessSync(executablePath, fs.constants.X_OK);
        return executablePath;
      } catch {}
    }
    return '';
  };
  const doctorToolPaths = new Map([
    ['node', process.execPath],
    ...['git', 'sort', 'tail', 'timeout'].map(executableName => [executableName, findExecutable(executableName)]),
  ]);
  let doctorToolsReady = true;
  for (const [executableName, executablePath] of doctorToolPaths) {
    if (!executablePath) {
      fail(`doctor fixture requires ${executableName}`);
      doctorToolsReady = false;
      continue;
    }
    fs.symlinkSync(executablePath, path.join(doctorToolsDirectory, executableName));
  }
  const claudePluginsDirectory = path.join(doctorHome, '.claude/plugins');
  const codexCacheDirectory = path.join(doctorHome, '.codex/plugins/cache/ivanov-gv/agents');
  const junieManifestPath = path.join(doctorHome, '.junie/extensions/github-ivanov-gv-agents/agents/.claude-plugin/plugin.json');
  fs.mkdirSync(claudePluginsDirectory, {recursive: true});
  fs.mkdirSync(path.join(codexCacheDirectory, '2.6.0'), {recursive: true});
  fs.mkdirSync(path.join(codexCacheDirectory, '2.14.0'), {recursive: true});
  fs.mkdirSync(path.dirname(junieManifestPath), {recursive: true});
  const claudeInstalledPluginsPath = path.join(claudePluginsDirectory, 'installed_plugins.json');
  fs.writeFileSync(claudeInstalledPluginsPath, JSON.stringify({plugins: {'agents@ivanov-gv': [{version: '2.14.0'}]}}));
  fs.writeFileSync(junieManifestPath, JSON.stringify({version: '2.14.0'}));
  const agyStubPath = path.join(doctorDeveloperDirectory, 'agy');
  fs.writeFileSync(agyStubPath, '#!/bin/sh\nprintf \'%s\\n\' \'- agents (enabled, 2.14.0)\'\n');
  fs.chmodSync(agyStubPath, 0o755);
  const timeoutLogPath = path.join(doctorFixtureDirectory, 'timeout-args.log');
  const timeoutStubPath = path.join(doctorDeveloperDirectory, 'timeout');
  const timeoutExecutable = findExecutable('timeout');
  fs.writeFileSync(timeoutStubPath, `#!/bin/sh\nprintf '%s\\n' "$*" > "$TIMEOUT_LOG"\nexec "${timeoutExecutable}" "$@"\n`);
  fs.chmodSync(timeoutStubPath, 0o755);
  const opencodeStubPath = path.join(doctorHome, '.opencode/bin/opencode');
  fs.mkdirSync(path.dirname(opencodeStubPath), {recursive: true});
  fs.writeFileSync(opencodeStubPath, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(opencodeStubPath, 0o755);

  const runDoctor = (developerToolsPath, args = [], overrides = {}) => {
    const environment = {
      ...process.env,
      HOME: doctorHome,
      PATH: developerToolsPath ? [developerToolsPath, doctorToolsDirectory].join(path.delimiter) : doctorToolsDirectory,
      ...overrides,
    };
    if (!Object.hasOwn(overrides, 'OPENCODE')) delete environment.OPENCODE;
    return spawnSync(doctorScript, args, {encoding: 'utf8', env: environment});
  };
  if (doctorToolsReady) {
    const matchingVersionsRun = runDoctor(doctorDeveloperDirectory, [], {TIMEOUT_LOG: timeoutLogPath});
    const matchingVersionsLine = 'ok versions: claude=2.14.0, codex=2.14.0, junie=2.14.0, antigravity=2.14.0';
    const matchingVersionOutput = matchingVersionsRun.stdout.split('\n');
    if (matchingVersionsRun.error || matchingVersionsRun.status !== 0 ||
        !matchingVersionOutput.includes(matchingVersionsLine) ||
        !matchingVersionOutput.includes('ok plugin claude: 2.14.0') ||
        !matchingVersionOutput.includes('ok plugin codex: 2.14.0') ||
        !matchingVersionOutput.includes('ok plugin junie: 2.14.0') ||
        !matchingVersionOutput.includes('ok plugin antigravity: 2.14.0') ||
        !matchingVersionOutput.includes(`ok tool opencode: ${opencodeStubPath}`)) {
      fail(`doctor matching-versions fixture must pass with the highest Codex version: ${matchingVersionsRun.error ?? `exit ${matchingVersionsRun.status}: ${matchingVersionsRun.stdout.trim()} ${matchingVersionsRun.stderr.trim()}`}`);
    }
    if (!fs.existsSync(timeoutLogPath) || fs.readFileSync(timeoutLogPath, 'utf8') !== '20 agy plugin list\n') {
      fail('doctor Antigravity fixture must run agy plugin list under timeout 20');
    }

    fs.rmSync(codexCacheDirectory, {recursive: true, force: true});
    fs.mkdirSync(path.join(codexCacheDirectory, 'latest'), {recursive: true});
    const unversionedCodexCacheRun = runDoctor(doctorDeveloperDirectory);
    if (unversionedCodexCacheRun.error || unversionedCodexCacheRun.status !== 1 ||
        !unversionedCodexCacheRun.stdout.includes('fail plugin codex:')) {
      fail(`doctor Codex fixture must fail when its cache has no version folders: ${unversionedCodexCacheRun.error ?? `exit ${unversionedCodexCacheRun.status}: ${unversionedCodexCacheRun.stdout.trim()} ${unversionedCodexCacheRun.stderr.trim()}`}`);
    }
    fs.rmSync(path.join(codexCacheDirectory, 'latest'), {recursive: true, force: true});
    fs.mkdirSync(path.join(codexCacheDirectory, '2.6.0'), {recursive: true});
    fs.mkdirSync(path.join(codexCacheDirectory, '2.14.0'), {recursive: true});

    fs.writeFileSync(claudeInstalledPluginsPath, JSON.stringify({plugins: {
      'agents@ivanov-gv': [{version: '2.14.0'}, {version: '2.13.0'}],
    }}));
    const differingClaudeVersionsRun = runDoctor(doctorDeveloperDirectory);
    const differingClaudeLine = differingClaudeVersionsRun.stdout.split('\n').find(line => line.startsWith('fail plugin claude:'));
    if (differingClaudeVersionsRun.error || differingClaudeVersionsRun.status !== 1 ||
        !differingClaudeLine?.includes('2.14.0') || !differingClaudeLine.includes('2.13.0')) {
      fail(`doctor Claude fixture must list every differing agents version: ${differingClaudeVersionsRun.error ?? `exit ${differingClaudeVersionsRun.status}: ${differingClaudeVersionsRun.stdout.trim()} ${differingClaudeVersionsRun.stderr.trim()}`}`);
    }
    fs.writeFileSync(claudeInstalledPluginsPath, JSON.stringify({plugins: {'agents@ivanov-gv': [{version: '2.14.0'}]}}));

    fs.writeFileSync(agyStubPath, '#!/bin/sh\nprintf \'%s\\n\' \'- other-plugin (enabled, 1.0.0)\'\n');
    const missingAntigravityRun = runDoctor(doctorDeveloperDirectory);
    if (missingAntigravityRun.error || missingAntigravityRun.status !== 0 ||
        !missingAntigravityRun.stdout.includes('skip plugin antigravity: not installed')) {
      fail(`doctor Antigravity missing-plugin fixture must skip: ${missingAntigravityRun.error ?? `exit ${missingAntigravityRun.status}: ${missingAntigravityRun.stdout.trim()} ${missingAntigravityRun.stderr.trim()}`}`);
    }
    const missingAgyRun = runDoctor('', [], {OPENCODE: opencodeStubPath});
    if (missingAgyRun.error || missingAgyRun.status !== 1 ||
        !missingAgyRun.stdout.includes('fail plugin antigravity: agy not found')) {
      fail(`doctor missing-agy fixture must fail to check Antigravity: ${missingAgyRun.error ?? `exit ${missingAgyRun.status}: ${missingAgyRun.stdout.trim()} ${missingAgyRun.stderr.trim()}`}`);
    }
    for (const [name, script] of [
      ['disabled', '#!/bin/sh\nprintf \'%s\\n\' \'- agents (disabled, 2.14.0)\'\n'],
      ['unparseable', '#!/bin/sh\nprintf \'%s\\n\' \'- agents are enabled maybe\'\n'],
      ['failing', '#!/bin/sh\nexit 1\n'],
    ]) {
      fs.writeFileSync(agyStubPath, script);
      fs.chmodSync(agyStubPath, 0o755);
      const antigravityRun = runDoctor(doctorDeveloperDirectory);
      if (antigravityRun.error || antigravityRun.status !== 1 || !antigravityRun.stdout.includes('fail plugin antigravity:')) {
        fail(`doctor Antigravity ${name} fixture must fail: ${antigravityRun.error ?? `exit ${antigravityRun.status}: ${antigravityRun.stdout.trim()} ${antigravityRun.stderr.trim()}`}`);
      }
    }
    fs.writeFileSync(agyStubPath, '#!/bin/sh\nprintf \'%s\\n\' \'- agents (enabled, 2.14.0)\'\n');
    fs.chmodSync(agyStubPath, 0o755);

    fs.writeFileSync(claudeInstalledPluginsPath, '{');
    const malformedClaudeRun = runDoctor(doctorDeveloperDirectory);
    if (malformedClaudeRun.error || malformedClaudeRun.status !== 1 ||
        !malformedClaudeRun.stdout.includes('fail plugin claude:') || malformedClaudeRun.stdout.includes('skip plugin claude:')) {
      fail(`doctor malformed Claude manifest fixture must fail: ${malformedClaudeRun.error ?? `exit ${malformedClaudeRun.status}: ${malformedClaudeRun.stdout.trim()} ${malformedClaudeRun.stderr.trim()}`}`);
    }
    fs.writeFileSync(claudeInstalledPluginsPath, JSON.stringify({plugins: {'agents@ivanov-gv': [{version: '2.14.0'}]}}));

    fs.writeFileSync(junieManifestPath, '{');
    const malformedJunieRun = runDoctor(doctorDeveloperDirectory);
    if (malformedJunieRun.error || malformedJunieRun.status !== 1 ||
        !malformedJunieRun.stdout.includes('fail plugin junie:') || malformedJunieRun.stdout.includes('skip plugin junie:')) {
      fail(`doctor malformed Junie manifest fixture must fail: ${malformedJunieRun.error ?? `exit ${malformedJunieRun.status}: ${malformedJunieRun.stdout.trim()} ${malformedJunieRun.stderr.trim()}`}`);
    }
    fs.writeFileSync(junieManifestPath, JSON.stringify({version: '2.14.0'}));

    fs.rmSync(claudeInstalledPluginsPath);
    fs.rmSync(codexCacheDirectory, {recursive: true, force: true});
    fs.rmSync(junieManifestPath);
    fs.writeFileSync(agyStubPath, '#!/bin/sh\nprintf \'%s\\n\' \'- other-plugin (enabled, 1.0.0)\'\n');
    const expectedWithoutHarnessesRun = runDoctor(doctorDeveloperDirectory, ['--expect', '2.14.0']);
    const noHarnessesFailureLine = expectedWithoutHarnessesRun.stdout.split('\n').find(line => line.startsWith('fail versions:'));
    if (expectedWithoutHarnessesRun.error || expectedWithoutHarnessesRun.status !== 1 ||
        !noHarnessesFailureLine?.includes('no installed harnesses') || !noHarnessesFailureLine.includes('expected 2.14.0')) {
      fail(`doctor --expect fixture must fail when no harness versions are found: ${expectedWithoutHarnessesRun.error ?? `exit ${expectedWithoutHarnessesRun.status}: ${expectedWithoutHarnessesRun.stdout.trim()} ${expectedWithoutHarnessesRun.stderr.trim()}`}`);
    }

    fs.writeFileSync(claudeInstalledPluginsPath, JSON.stringify({plugins: {'agents@ivanov-gv': [{version: '2.14.0'}]}}));
    fs.mkdirSync(path.join(codexCacheDirectory, '2.6.0'), {recursive: true});
    fs.mkdirSync(path.join(codexCacheDirectory, '2.14.0'), {recursive: true});
    fs.writeFileSync(junieManifestPath, JSON.stringify({version: '2.14.0'}));
    fs.writeFileSync(agyStubPath, '#!/bin/sh\nprintf \'%s\\n\' \'- agents (enabled, 2.14.0)\'\n');
    fs.chmodSync(agyStubPath, 0o755);
    fs.writeFileSync(junieManifestPath, JSON.stringify({version: '2.10.0'}));
    const mismatchedVersionsRun = runDoctor(doctorDeveloperDirectory);
    const mismatchLine = mismatchedVersionsRun.stdout.split('\n').find(line => line.startsWith('fail versions:'));
    if (mismatchedVersionsRun.error || mismatchedVersionsRun.status !== 1 || !mismatchLine?.includes('junie=2.10.0')) {
      fail(`doctor version-mismatch fixture must name junie=2.10.0: ${mismatchedVersionsRun.error ?? `exit ${mismatchedVersionsRun.status}: ${mismatchedVersionsRun.stdout.trim()} ${mismatchedVersionsRun.stderr.trim()}`}`);
    }

    fs.writeFileSync(junieManifestPath, JSON.stringify({version: '2.14.0'}));
    const expectedVersionRun = runDoctor(doctorDeveloperDirectory, ['--expect', '2.15.0']);
    if (expectedVersionRun.error || expectedVersionRun.status !== 1 || !expectedVersionRun.stdout.includes('fail versions:') || !expectedVersionRun.stdout.includes('expected 2.15.0')) {
      fail(`doctor --expect fixture must reject 2.14.0: ${expectedVersionRun.error ?? `exit ${expectedVersionRun.status}: ${expectedVersionRun.stdout.trim()} ${expectedVersionRun.stderr.trim()}`}`);
    }

    const missingDeveloperCliRun = runDoctor('', [], {OPENCODE: path.join(doctorFixtureDirectory, 'missing-opencode')});
    if (missingDeveloperCliRun.error || missingDeveloperCliRun.status !== 1 || !missingDeveloperCliRun.stdout.includes('fail developer CLIs: none found')) {
      fail(`doctor missing-developer-CLI fixture must fail: ${missingDeveloperCliRun.error ?? `exit ${missingDeveloperCliRun.status}: ${missingDeveloperCliRun.stdout.trim()} ${missingDeveloperCliRun.stderr.trim()}`}`);
    }
  }
} finally {
  fs.rmSync(doctorFixtureDirectory, {recursive: true, force: true});
}

const watchDevScript = path.join(developerScriptDirectory, 'watch-dev.sh');
const hardStopScript = path.join(developerScriptDirectory, 'hard-stop.sh');
const developerScriptFixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-developer-scripts-fixtures-'));
const projectPathGuardWorktree = fs.mkdtempSync(path.join(root, '.agents-hook-guard-'));
let fakeDeveloper;
let fakeChildPid;
let unrelatedSleep;
let targetNonDeveloper;
let targetNonDeveloperChildPid;
let leadWaitLoop;
let leadWaitLoopChildPid;
let termTrappingDeveloper;
let termTrappingChildPid;
try {
  const watchLogDirectory = path.join(developerScriptFixtureDirectory, 'logs');
  fs.mkdirSync(watchLogDirectory);
  const repeatedCommand = 'printf repeated';
  const fixtureCommands = ['git commit -m fixture', 'git push origin main', ...Array(4).fill(repeatedCommand)];
  const commandStartCommands = [
    'grep -rn "git push" docs',
    'git commit -m "note about pip install"',
    'git -C x push',
    'git -c a=b push',
    'echo ready && git -C x push',
    `${'x'.repeat(300)} && git push origin main`,
  ];
  const claudeToolUse = command => JSON.stringify({
    type: 'assistant',
    message: {content: [{type: 'tool_use', name: 'Bash', input: {command}}]},
  });
  const watchSamples = [
    {name: 'junie', lines: [...fixtureCommands.map(command => `Running: ${command}`), 'TASK RESULT: complete']},
    {name: 'agy', lines: [...fixtureCommands.map(command => JSON.stringify({state: 'ACTIVE', CommandLine: command})), 'TASK RESULT: complete']},
    {name: 'opencode', lines: [...fixtureCommands.map(command => `$ ${command}`), 'TASK RESULT: complete']},
    {name: 'claude', lines: [...fixtureCommands.map(claudeToolUse), 'TASK RESULT: complete']},
    {name: 'command-start', lines: [...commandStartCommands.map(command => `Running: ${command}`), 'TASK RESULT: complete']},
  ];
  for (const sample of watchSamples) fs.writeFileSync(path.join(watchLogDirectory, `${sample.name}.log`), `${sample.lines.join('\n')}\n`);
  fs.writeFileSync(path.join(watchLogDirectory, 'claude-result.log'), `${JSON.stringify({type: 'result', result: 'complete'})}\n`);
  fs.writeFileSync(path.join(watchLogDirectory, 'status-probe.log'), `${Array(4).fill('Running: git status').join('\n')}\n`);

  const watchNames = [...watchSamples.map(sample => sample.name), 'claude-result', 'status-probe'];
  const watchRun = spawnSync('timeout', ['--kill-after=1s', '3s', 'sh', watchDevScript, '--once', ...watchNames], {
    encoding: 'utf8',
    env: {...process.env, AGENTS_LOG_DIR: watchLogDirectory},
  });
  if (watchRun.error || watchRun.status !== 0) {
    fail(`watch-dev fixture must complete one scan: ${watchRun.error ?? `exit ${watchRun.status}: ${watchRun.stderr.trim()}`}`);
  } else {
    const expectedEvents = watchSamples.filter(({name}) => name !== 'command-start').flatMap(({name}) => [
      `FORBIDDEN ${name}: git push origin main`,
      `LOOP ${name}: ${repeatedCommand}`,
      `COMMIT ${name}: git commit -m fixture`,
      `EXIT ${name}: TASK RESULT written`,
    ]);
    expectedEvents.push(
      'FORBIDDEN command-start: git -C x push',
      'FORBIDDEN command-start: git -c a=b push',
      'FORBIDDEN command-start: echo ready && git -C x push',
      `FORBIDDEN command-start: ${'x'.repeat(300)}`,
      'COMMIT command-start: git commit -m "note about pip install"',
      'EXIT command-start: TASK RESULT written',
    );
    expectedEvents.push('EXIT claude-result: TASK RESULT written');
    const actualEvents = watchRun.stdout.trim().split('\n').filter(Boolean);
    for (const event of expectedEvents) if (!actualEvents.includes(event)) fail(`watch-dev fixture is missing ${JSON.stringify(event)}`);
    for (const event of actualEvents) if (!expectedEvents.includes(event)) fail(`watch-dev fixture emitted unexpected ${JSON.stringify(event)}`);
    if (actualEvents.some(event => event.startsWith('LOOP status-probe:'))) fail('watch-dev fixture must not treat repeated git status probes as a loop');
  }

  const watchUsageRun = spawnSync('sh', [watchDevScript, '--once'], {encoding: 'utf8'});
  const expectedWatchUsage = `Usage: ${watchDevScript} <log name>... | ${watchDevScript} --once <log name>...\n`;
  if (watchUsageRun.error || watchUsageRun.status !== 2 || watchUsageRun.stderr !== expectedWatchUsage) {
    fail(`watch-dev usage must show both forms: ${watchUsageRun.error ?? watchUsageRun.stderr.trim()}`);
  }

  const guardWorktree = path.join(developerScriptFixtureDirectory, 'guard-worktree');
  fs.mkdirSync(guardWorktree);
  const guardGitInit = spawnSync('git', ['init', '--quiet', guardWorktree], {encoding: 'utf8'});
  if (guardGitInit.error || guardGitInit.status !== 0) {
    fail(`developer-guard fixture could not initialize a scratch git worktree: ${guardGitInit.error ?? guardGitInit.stderr}`);
  } else {
    const runnerSetupSmoke = spawnSync('sh', [
      '-c',
      'set -e; script_dir=$1; . "$script_dir/runner-setup.sh"; cd "$2"; mark_developer_run; printf "%s\\n" "$AGENTS_DEVELOPER_WORKTREE"',
      'runner-setup-fixture',
      developerScriptDirectory,
      guardWorktree,
    ], {encoding: 'utf8'});
    if (runnerSetupSmoke.error || runnerSetupSmoke.status !== 0 || runnerSetupSmoke.stdout !== `${guardWorktree}\n`) {
      fail(`runner-setup must export the Git top-level worktree: ${runnerSetupSmoke.error ?? `exit ${runnerSetupSmoke.status}: ${runnerSetupSmoke.stdout.trim()} ${runnerSetupSmoke.stderr.trim()}`}`);
    }

    const guardMarkerResult = spawnSync('git', ['-C', guardWorktree, 'rev-parse', '--path-format=absolute', '--git-path', 'agents-developer-run'], {encoding: 'utf8'});
    const guardMarkerPath = guardMarkerResult.status === 0 ? guardMarkerResult.stdout.trim() : '';
    const developerGuardScript = path.join(plugin, 'hooks/developer-guard.mjs');
    if (!guardMarkerPath) {
      fail(`developer-guard fixture could not locate its marker: ${guardMarkerResult.stderr}`);
    } else {
      const harnesses = ['claude', 'junie', 'antigravity'];
      const forbiddenCommands = [
        'git push origin x',
        'git -c a=b push',
        'git -C d commit -n -m x',
        'git commit -an -m x',
        'env git push',
        'command git push',
        'pkill node',
        'junie --task x',
        'git commit --no-verify -m x',
      ];
      const allowedCommands = [
        'git status',
        'git commit -m "no-verify docs"',
        'git log -n 3',
        'grep -rn "git push" docs',
      ];
      const outsideWritePath = path.join(os.homedir(), 'x');
      const relativeOutsideWritePath = path.relative(guardWorktree, outsideWritePath);
      const homeSymlinkPath = path.join(guardWorktree, 'home-link');
      fs.symlinkSync(os.homedir(), homeSymlinkPath, 'dir');
      const symlinkOutsideWritePath = path.join(homeSymlinkPath, 'x');
      const insideWritePath = path.join(guardWorktree, 'notes.txt');
      const temporaryWritePath = path.join(os.tmpdir(), 'notes.txt');
      const commandPayload = (harness, command, includeCwd = true) => {
        const toolPayload = harness === 'antigravity'
          ? {toolCall: {name: 'run_command', args: {CommandLine: command}}}
          : {tool_name: 'Bash', tool_input: {command}};
        return includeCwd ? {cwd: guardWorktree, ...toolPayload} : toolPayload;
      };
      const writePayload = (harness, targetPath, toolName = 'Write') => harness === 'antigravity'
        ? {cwd: guardWorktree, toolCall: {
          name: {Write: 'write_to_file', Edit: 'replace_file_content', MultiEdit: 'multi_replace_file_content'}[toolName],
          args: {TargetFile: targetPath},
        }}
        : {cwd: guardWorktree, tool_name: toolName, tool_input: {[toolName === 'NotebookEdit' ? 'notebook_path' : 'file_path']: targetPath}};
      const runGuard = (payload, input = JSON.stringify(payload), cwd = guardWorktree, environmentOverrides = {}) => spawnSync(process.execPath, [developerGuardScript], {
        cwd,
        env: {...process.env, AGENTS_DEVELOPER_WORKTREE: '', ...environmentOverrides},
        input,
        encoding: 'utf8',
      });
      const assertBlocked = (result, harness, label) => {
        let response;
        try { response = JSON.parse(result.stdout); } catch {}
        const blocked = harness === 'antigravity'
          ? result.status === 0 && response?.decision === 'deny' && typeof response.reason === 'string' && result.stderr === ''
          : result.status === 2 && result.stdout === '' && result.stderr.trim() !== '';
        if (result.error || !blocked) {
          fail(`developer-guard fixture "${harness}" must block ${JSON.stringify(label)} in its native way: ${result.error ?? `exit ${result.status}: ${result.stdout.trim()} ${result.stderr.trim()}`}`);
        }
      };
      const assertAllowed = (result, harness, label) => {
        if (result.error || result.status !== 0 || result.stdout !== '' || result.stderr !== '') {
          fail(`developer-guard fixture "${harness}" must allow ${JSON.stringify(label)} silently: ${result.error ?? `exit ${result.status}: ${result.stdout.trim()} ${result.stderr.trim()}`}`);
        }
      };

      fs.writeFileSync(guardMarkerPath, `${process.pid}\n`);
      const projectPathGitInit = spawnSync('git', ['init', '--quiet', projectPathGuardWorktree], {encoding: 'utf8'});
      if (projectPathGitInit.error || projectPathGitInit.status !== 0) {
        fail(`project_path guard fixture could not initialize a scratch git worktree: ${projectPathGitInit.error ?? projectPathGitInit.stderr}`);
      } else {
        const projectPathMarkerResult = spawnSync('git', ['-C', projectPathGuardWorktree, 'rev-parse', '--path-format=absolute', '--git-path', 'agents-developer-run'], {encoding: 'utf8'});
        const projectPathMarker = projectPathMarkerResult.status === 0 ? projectPathMarkerResult.stdout.trim() : '';
        if (!projectPathMarker) {
          fail(`project_path guard fixture could not locate its marker: ${projectPathMarkerResult.stderr}`);
        } else {
          fs.writeFileSync(projectPathMarker, `${process.pid}\n`);
          const junieCommandPayload = {
            cwd: developerScriptFixtureDirectory,
            project_path: projectPathGuardWorktree,
            workspacePaths: [developerScriptFixtureDirectory],
            tool_name: 'Bash',
            tool_input: {command: 'pkill --version'},
          };
          assertBlocked(runGuard(junieCommandPayload), 'junie', 'Bash pkill --version');

          const junieCwdPayload = {
            cwd: developerScriptFixtureDirectory,
            workspacePaths: [guardWorktree],
            tool_name: 'Bash',
            tool_input: {command: 'pkill --version'},
          };
          assertAllowed(runGuard(junieCwdPayload), 'Junie cwd before workspacePaths');

          const worktreeVariablePayload = {
            cwd: os.tmpdir(),
            tool_name: 'Bash',
            tool_input: {command: `git -C ${guardWorktree} push`},
          };
          assertBlocked(runGuard(worktreeVariablePayload, JSON.stringify(worktreeVariablePayload), os.tmpdir(), {
            AGENTS_DEVELOPER_WORKTREE: guardWorktree,
          }), 'claude', 'worktree marker with payload cwd in /tmp');

          for (const [operation, targetPath] of [
            ['Add File', '../outside.txt'],
            ['Update File', '../outside.txt'],
            ['Delete File', '../outside.txt'],
            ['Move to', '../outside.txt'],
          ]) {
            const patch = `*** Begin Patch\n*** ${operation}: ${targetPath}\n*** End Patch`;
            const patchPayload = makeJuniePatchPayload(projectPathGuardWorktree, patch);
            assertBlocked(runGuard(patchPayload), 'junie', `apply_patch ${operation} ${targetPath}`);
          }

          const allowedPatch = makeJuniePatchPayload(projectPathGuardWorktree,
            '*** Begin Patch\n*** Update File: src/a.js\n@@\n-x\n+y\n*** End Patch');
          assertAllowed(runGuard(allowedPatch), 'Junie apply_patch updating src/a.js');
        }
      }
      for (const harness of harnesses) {
        for (const command of forbiddenCommands) {
          assertBlocked(runGuard(commandPayload(harness, command)), harness, command);
        }
        for (const command of allowedCommands) {
          assertAllowed(runGuard(commandPayload(harness, command)), harness, command);
        }
        const writeToolNames = harness === 'antigravity' ? ['Write', 'Edit', 'MultiEdit'] : ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
        for (const toolName of writeToolNames) {
          assertBlocked(runGuard(writePayload(harness, outsideWritePath, toolName)), harness, `${toolName} ${outsideWritePath}`);
          assertBlocked(runGuard(writePayload(harness, relativeOutsideWritePath, toolName)), harness, `${toolName} ${relativeOutsideWritePath}`);
          assertBlocked(runGuard(writePayload(harness, symlinkOutsideWritePath, toolName)), harness, `${toolName} ${symlinkOutsideWritePath}`);
          assertAllowed(runGuard(writePayload(harness, insideWritePath, toolName)), harness, `${toolName} ${insideWritePath}`);
        }
        assertAllowed(runGuard(writePayload(harness, temporaryWritePath)), harness, `Write ${temporaryWritePath}`);
      }

      const antigravityWorkspacePayload = {
        workspacePaths: [guardWorktree],
        toolCall: {name: 'run_command', args: {CommandLine: 'git push origin x'}},
      };
      assertBlocked(runGuard(antigravityWorkspacePayload, JSON.stringify(antigravityWorkspacePayload), developerScriptFixtureDirectory),
        'antigravity', 'first workspacePaths marker');
      const antigravityCwdFallbackPayload = {toolCall: {name: 'run_command', args: {CommandLine: 'git push origin x'}}};
      assertBlocked(runGuard(antigravityCwdFallbackPayload, JSON.stringify(antigravityCwdFallbackPayload)),
        'antigravity', 'process.cwd marker fallback');
      assertBlocked(runGuard({}, 'not JSON'), 'claude', 'unreadable input');

      const exitedMarkerProcess = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {encoding: 'utf8'});
      const exitedMarkerPid = Number(exitedMarkerProcess.stdout);
      if (exitedMarkerProcess.error || exitedMarkerProcess.status !== 0 || !Number.isSafeInteger(exitedMarkerPid)) {
        fail(`developer-guard fixture could not obtain a dead PID: ${exitedMarkerProcess.error ?? exitedMarkerProcess.stderr}`);
      } else {
        for (const [markerContent, label] of [[`${exitedMarkerPid}\n`, 'dead PID'], ['', 'empty marker']]) {
          fs.writeFileSync(guardMarkerPath, markerContent);
          assertAllowed(runGuard(commandPayload('claude', 'git push origin x')), 'claude', `developer-guard ${label}`);
        }
      }

      fs.rmSync(guardMarkerPath);
      for (const harness of harnesses) {
        for (const command of forbiddenCommands) {
          assertAllowed(runGuard(commandPayload(harness, command)), harness, `unmarked ${command}`);
        }
        const writeToolNames = harness === 'antigravity' ? ['Write', 'Edit', 'MultiEdit'] : ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
        for (const toolName of writeToolNames) {
          assertAllowed(runGuard(writePayload(harness, outsideWritePath, toolName)), harness, `unmarked ${toolName} ${outsideWritePath}`);
          assertAllowed(runGuard(writePayload(harness, relativeOutsideWritePath, toolName)), harness, `unmarked ${toolName} ${relativeOutsideWritePath}`);
        }
      }
      assertAllowed(runGuard({}, 'not JSON'), 'claude', 'unmarked unreadable input');
    }
  }

  const targetWorktree = path.join(developerScriptFixtureDirectory, 'target-worktree');
  const unrelatedWorktree = path.join(developerScriptFixtureDirectory, 'unrelated-worktree');
  const emptyPathDirectory = path.join(developerScriptFixtureDirectory, 'empty-path');
  fs.mkdirSync(targetWorktree);
  fs.mkdirSync(unrelatedWorktree);
  fs.mkdirSync(emptyPathDirectory);
  const missingPgrepRun = spawnSync('/bin/sh', [hardStopScript, '--stop-now', targetWorktree], {
    encoding: 'utf8',
    env: {...process.env, PATH: emptyPathDirectory},
  });
  if (missingPgrepRun.error || missingPgrepRun.status !== 2 || missingPgrepRun.stderr !== 'hard-stop: pgrep missing\n') {
    fail(`hard-stop fixture must report missing pgrep and exit 2: ${missingPgrepRun.error ?? missingPgrepRun.stderr.trim()}`);
  }
  const invalidWorktreePath = path.join(developerScriptFixtureDirectory, 'not-a-worktree');
  const invalidWorktreeRun = spawnSync('sh', [hardStopScript, '--stop-now', invalidWorktreePath], {encoding: 'utf8'});
  if (invalidWorktreeRun.error || invalidWorktreeRun.status !== 1 ||
      invalidWorktreeRun.stderr !== `hard-stop: not a worktree directory: ${invalidWorktreePath}\n`) {
    fail(`hard-stop fixture must report the supplied invalid path: ${invalidWorktreeRun.error ?? invalidWorktreeRun.stderr.trim()}`);
  }

  const processState = processPid => spawnSync('ps', ['-o', 'stat=', '-p', String(processPid)], {encoding: 'utf8'}).stdout.trim();
  const isRunning = state => state !== '' && !state.startsWith('Z');
  const childPidOf = processPid => {
    for (let attempt = 0; attempt < 40; attempt++) {
      const childProcesses = spawnSync('ps', ['-o', 'pid=', '--ppid', String(processPid)], {encoding: 'utf8'});
      const childPid = childProcesses.stdout.trim().split(/\s+/)[0];
      if (childPid) return childPid;
      spawnSync('sleep', ['0.05']);
    }
    return '';
  };
  fakeDeveloper = spawn('bash', ['-c', "exec -a 'junie-app/bin/junie --skip-update-check' sh -c 'sleep 300; wait'"], {
    cwd: targetWorktree,
    stdio: 'ignore',
  });
  targetNonDeveloper = spawn('sh', ['-c', 'sleep 300'], {cwd: targetWorktree, stdio: 'ignore'});
  targetNonDeveloperChildPid = childPidOf(targetNonDeveloper.pid);
  leadWaitLoop = spawn('bash', ['-c', "exec -a reviewer sh -c 'sleep 300; wait' 'claude -p'"], {
    cwd: targetWorktree,
    stdio: 'ignore',
  });
  leadWaitLoopChildPid = childPidOf(leadWaitLoop.pid);
  unrelatedSleep = spawn('sleep', ['300'], {cwd: unrelatedWorktree, stdio: 'ignore'});
  fakeChildPid = childPidOf(fakeDeveloper.pid);
  if (!fakeChildPid) {
    fail('hard-stop fixture could not start a child under the fake developer');
  } else {
    const hardStopRun = spawnSync('sh', [hardStopScript, '--stop-now', targetWorktree], {encoding: 'utf8', timeout: 10000});
    if (hardStopRun.error || hardStopRun.status !== 0) {
      fail(`hard-stop fixture must stop the target worktree: ${hardStopRun.error ?? `exit ${hardStopRun.status}: ${hardStopRun.stderr.trim()}`}`);
    } else {
      for (let attempt = 0; attempt < 20 && (isRunning(processState(fakeDeveloper.pid)) || isRunning(processState(fakeChildPid))); attempt++) {
        spawnSync('sleep', ['0.05']);
      }
      if (isRunning(processState(fakeDeveloper.pid))) fail('hard-stop fixture left the target developer running');
      if (isRunning(processState(fakeChildPid))) fail('hard-stop fixture left the developer child running');
      if (!isRunning(processState(unrelatedSleep.pid))) fail('hard-stop fixture stopped an unrelated process in another worktree');
      if (!isRunning(processState(targetNonDeveloper.pid))) fail('hard-stop fixture stopped a non-developer in the target worktree');
      if (!isRunning(processState(leadWaitLoop.pid))) fail('hard-stop fixture matched a reviewer command containing "claude -p"');
      const goneProcessCount = [fakeDeveloper.pid, fakeChildPid].filter(processPid => !isRunning(processState(processPid))).length;
      if (!new RegExp(`stopped ${goneProcessCount} processes`).test(hardStopRun.stdout)) {
        fail(`hard-stop fixture must report the number of stopped processes: ${hardStopRun.stdout.trim()}`);
      }
    }
  }
  const insideWorktreeRun = spawnSync('/bin/sh', [
    '-c', 'cd "$1" && /bin/sh "$2" --stop-now "$1"', 'fixture', targetWorktree, hardStopScript,
  ], {encoding: 'utf8', cwd: unrelatedWorktree, timeout: 10000});
  if (insideWorktreeRun.error || insideWorktreeRun.status !== 0 || !insideWorktreeRun.stdout.includes('stopped 0 processes')) {
    fail(`hard-stop fixture must not kill its wrapper started inside the target worktree: ${insideWorktreeRun.error ?? insideWorktreeRun.stderr.trim()}`);
  }
  if (!isRunning(processState(targetNonDeveloper.pid))) fail('hard-stop wrapper stopped a non-developer in its worktree');

  termTrappingDeveloper = spawn('bash', ['-c', "exec -a 'junie-app/bin/junie --skip-update-check' sh -c 'trap \"\" TERM; sleep 300'"], {
    cwd: targetWorktree,
    stdio: 'ignore',
  });
  termTrappingChildPid = childPidOf(termTrappingDeveloper.pid);
  if (!termTrappingChildPid) {
    fail('hard-stop fixture could not start a child under the TERM-ignoring developer');
  } else {
    const termTrapRun = spawnSync('sh', [hardStopScript, '--stop-now', targetWorktree], {encoding: 'utf8', timeout: 10000});
    if (termTrapRun.error || termTrapRun.status !== 0) {
      fail(`hard-stop fixture must SIGKILL a TERM-ignoring developer: ${termTrapRun.error ?? `exit ${termTrapRun.status}: ${termTrapRun.stderr.trim()}`}`);
    } else {
      for (let attempt = 0; attempt < 20 && (isRunning(processState(termTrappingDeveloper.pid)) || isRunning(processState(termTrappingChildPid))); attempt++) {
        spawnSync('sleep', ['0.05']);
      }
      if (isRunning(processState(termTrappingDeveloper.pid)) || isRunning(processState(termTrappingChildPid))) {
        fail('hard-stop fixture left the TERM-ignoring developer or its child running');
      }
      if (!termTrapRun.stdout.includes('stopped 2 processes')) {
        fail(`hard-stop fixture must count both terminated TERM-ignoring processes: ${termTrapRun.stdout.trim()}`);
      }
    }
  }
} finally {
  for (const processPid of [
    fakeChildPid,
    unrelatedSleep?.pid,
    fakeDeveloper?.pid,
    targetNonDeveloper?.pid,
    targetNonDeveloperChildPid,
    leadWaitLoop?.pid,
    leadWaitLoopChildPid,
    termTrappingChildPid,
    termTrappingDeveloper?.pid,
  ]) {
    if (!processPid) continue;
    try { process.kill(Number(processPid), 'SIGKILL'); } catch {}
  }
  fs.rmSync(developerScriptFixtureDirectory, {recursive: true, force: true});
  fs.rmSync(projectPathGuardWorktree, {recursive: true, force: true});
}

const hookFixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-protection-hook-fixtures-'));
try {
  const hookWorktree = path.join(hookFixtureDirectory, 'worktree');
  const gateTemporaryDirectory = path.join(hookFixtureDirectory, 'tmp');
  const hookScripts = path.join(plugin, 'hooks');
  fs.mkdirSync(hookWorktree);
  fs.mkdirSync(gateTemporaryDirectory);
  const hookGitInit = spawnSync('git', ['init', '--quiet', hookWorktree], {encoding: 'utf8'});
  if (hookGitInit.error || hookGitInit.status !== 0) {
    fail(`hook fixtures could not initialize a scratch git worktree: ${hookGitInit.error ?? hookGitInit.stderr}`);
  } else {
    const markerResult = spawnSync('git', ['-C', hookWorktree, 'rev-parse', '--path-format=absolute', '--git-path', 'agents-developer-run'], {encoding: 'utf8'});
    const developerRunMarker = markerResult.status === 0 ? markerResult.stdout.trim() : '';
    if (!developerRunMarker) {
      fail(`hook fixtures could not locate the developer-run marker: ${markerResult.stderr}`);
    } else {
      fs.writeFileSync(developerRunMarker, `${process.pid}\n`);
      fs.writeFileSync(path.join(hookWorktree, '.eslintrc.json'), '{}\n');
      fs.writeFileSync(path.join(hookWorktree, '.golangci.yml'), 'linters: {}\n');
      const markdownlintConfigFiles = [
        '.markdownlint.json',
        '.markdownlint.jsonc',
        '.markdownlint.yaml',
        '.markdownlint.yml',
        '.markdownlintrc',
        '.markdownlint-cli2.jsonc',
        '.markdownlint-cli2.yaml',
        '.markdownlint-cli2.cjs',
        '.markdownlint-cli2.mjs',
        '.markdownlintignore',
      ];
      for (const configFile of markdownlintConfigFiles) fs.writeFileSync(path.join(hookWorktree, configFile), '{}\n');
      for (const configFile of ['.markdownlint-custom', '.markdownlint.cjs', '.markdownlint.mjs']) {
        fs.writeFileSync(path.join(hookWorktree, configFile), '{}\n');
      }
      fs.mkdirSync(path.join(hookWorktree, 'src'));
      fs.writeFileSync(path.join(hookWorktree, 'src/a.js'), 'export {}\n');

      const runHook = (script, payload) => spawnSync(process.execPath, [path.join(hookScripts, script)], {
        cwd: hookWorktree,
        env: {...process.env, AGENTS_DEVELOPER_WORKTREE: '', TMPDIR: gateTemporaryDirectory},
        input: JSON.stringify(payload),
        encoding: 'utf8',
      });
      const makeWritePayload = (harness, targetPath, toolName = 'Edit') => {
        if (harness === 'antigravity') {
          const toolNames = {Write: 'write_to_file', Edit: 'replace_file_content', MultiEdit: 'multi_replace_file_content'};
          return {
            cwd: hookWorktree,
            conversationId: `config-${harness}`,
            toolCall: {name: toolNames[toolName], args: {TargetFile: targetPath}},
          };
        }
        return {
          cwd: hookWorktree,
          session_id: `config-${harness}`,
          tool_name: toolName,
          tool_input: {file_path: targetPath},
        };
      };
      const makeCommandPayload = (harness, command, sessionId) => harness === 'antigravity'
        ? {cwd: os.homedir(), conversationId: sessionId, toolCall: {name: 'run_command', args: {CommandLine: command}}}
        : {cwd: os.homedir(), session_id: sessionId, tool_name: 'Bash', tool_input: {command}};
      const assertHookAllowed = (result, label) => {
        if (result.error || result.status !== 0 || result.stdout !== '' || result.stderr !== '') {
          fail(`${label} must allow silently: ${result.error ?? `exit ${result.status}: ${result.stdout.trim()} ${result.stderr.trim()}`}`);
        }
      };
      const assertHookDenied = (result, harness, label, expectedReason) => {
        let response;
        try { response = JSON.parse(result.stdout); } catch {}
        const denied = harness === 'antigravity'
          ? result.status === 0 && response?.decision === 'deny' && typeof response.reason === 'string' &&
            (!expectedReason || response.reason === expectedReason) && result.stderr === ''
          : result.status === 2 && result.stdout === '' && result.stderr.trim() !== '' &&
            (!expectedReason || result.stderr.trim() === expectedReason);
        if (result.error || !denied) {
          fail(`${label} must block natively: ${result.error ?? `exit ${result.status}: ${result.stdout.trim()} ${result.stderr.trim()}`}`);
        }
      };
      const assertHookAsked = (result, label) => {
        let response;
        try { response = JSON.parse(result.stdout); } catch {}
        if (result.error || result.status !== 0 || result.stderr !== '' || response?.hookSpecificOutput?.permissionDecision !== 'ask') {
          fail(`${label} must ask for owner approval: ${result.error ?? `exit ${result.status}: ${result.stdout.trim()} ${result.stderr.trim()}`}`);
        }
      };

      const harnesses = ['claude', 'junie', 'antigravity'];
      for (const harness of harnesses) {
        for (const targetPath of ['.eslintrc.json', '.golangci.yml']) {
          assertHookDenied(runHook('config-protection.mjs', makeWritePayload(harness, targetPath)), harness, `config-protection ${harness} ${targetPath}`);
        }
        if (harness === 'claude') {
          for (const targetPath of markdownlintConfigFiles) {
            assertHookDenied(runHook('config-protection.mjs', makeWritePayload(harness, targetPath)), harness, `config-protection ${harness} ${targetPath}`);
          }
          for (const targetPath of ['.markdownlint-custom', '.markdownlint.cjs', '.markdownlint.mjs']) {
            assertHookAllowed(runHook('config-protection.mjs', makeWritePayload(harness, targetPath)), `config-protection ${harness} unlisted ${targetPath}`);
          }
        }
        assertHookAllowed(runHook('config-protection.mjs', makeWritePayload(harness, 'src/a.js')), `config-protection ${harness} src/a.js`);
        assertHookAllowed(runHook('config-protection.mjs', makeWritePayload(harness, '.prettierrc')), `config-protection ${harness} new .prettierrc`);
      }
      const antigravityEditFileConfigPayload = {
        cwd: hookWorktree,
        conversationId: 'config-antigravity-edit-file',
        toolCall: {name: 'edit_file', args: {Path: '.eslintrc.json', TargetFile: 'src/a.js'}},
      };
      assertHookDenied(runHook('config-protection.mjs', antigravityEditFileConfigPayload), 'antigravity', 'config-protection Antigravity edit_file args.Path');
      const antigravityAbsolutePathConfigPayload = {
        cwd: hookWorktree,
        conversationId: 'config-antigravity-absolute-path',
        toolCall: {name: 'edit_file', args: {AbsolutePath: path.join(hookWorktree, '.eslintrc.json')}},
      };
      assertHookDenied(runHook('config-protection.mjs', antigravityAbsolutePathConfigPayload), 'antigravity', 'config-protection Antigravity edit_file args.AbsolutePath');
      const antigravityWriteFileOutsidePayload = {
        cwd: hookWorktree,
        conversationId: 'guard-antigravity-write-file',
        toolCall: {name: 'write_file', args: {Path: `/var/tmp/agents-outside-${process.pid}.txt`}},
      };
      assertHookDenied(runHook('developer-guard.mjs', antigravityWriteFileOutsidePayload), 'antigravity', 'developer-guard Antigravity write_file outside worktree');
      const antigravityEditFileSourcePayload = {
        cwd: hookWorktree,
        conversationId: 'config-antigravity-edit-source',
        toolCall: {name: 'edit_file', args: {Path: 'src/a.js'}},
      };
      assertHookAllowed(runHook('config-protection.mjs', antigravityEditFileSourcePayload), 'config-protection Antigravity edit_file src/a.js');
      assertHookAllowed(runHook('developer-guard.mjs', antigravityEditFileSourcePayload), 'developer-guard Antigravity edit_file src/a.js');
      const multiEditPayload = makeWritePayload('claude', 'src/a.js', 'MultiEdit');
      multiEditPayload.tool_input.edits = [{file_path: '.eslintrc.json'}];
      assertHookDenied(runHook('config-protection.mjs', multiEditPayload), 'claude', 'config-protection MultiEdit entry target');

      const protectedJuniePatch = makeJuniePatchPayload(hookWorktree,
        '*** Begin Patch\n*** Update File: .eslintrc.json\n@@\n-{}\n+{"rules":{}}\n*** End Patch');
      assertHookDenied(runHook('config-protection.mjs', protectedJuniePatch), 'junie', 'config-protection apply_patch .eslintrc.json');
      const allowedJuniePatch = makeJuniePatchPayload(hookWorktree,
        '*** Begin Patch\n*** Update File: src/a.js\n@@\n-export {}\n+export const changed = true\n*** End Patch');
      assertHookAllowed(runHook('config-protection.mjs', allowedJuniePatch), 'config-protection apply_patch src/a.js');

      const deadMarkerProcess = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], {encoding: 'utf8'});
      const deadMarkerPid = Number(deadMarkerProcess.stdout);
      if (deadMarkerProcess.error || deadMarkerProcess.status !== 0 || !Number.isSafeInteger(deadMarkerPid)) {
        fail(`config-protection fixture could not obtain a dead PID: ${deadMarkerProcess.error ?? deadMarkerProcess.stderr}`);
      } else {
        fs.writeFileSync(developerRunMarker, `${deadMarkerPid}\n`);
        assertHookAsked(runHook('config-protection.mjs', makeWritePayload('claude', '.eslintrc.json')), 'config-protection stale developer marker');
      }
      fs.writeFileSync(developerRunMarker, '');
      assertHookAsked(runHook('config-protection.mjs', makeWritePayload('claude', '.eslintrc.json')), 'config-protection empty developer marker');
      fs.rmSync(developerRunMarker);
      for (const targetPath of ['.eslintrc.json', '.golangci.yml']) {
        assertHookAsked(runHook('config-protection.mjs', makeWritePayload('claude', targetPath)), `config-protection Claude ${targetPath}`);
      }
      assertHookAllowed(runHook('config-protection.mjs', makeWritePayload('claude', 'src/a.js')), 'config-protection ordinary Claude edit');

      const linkedPluginPath = path.join(gateTemporaryDirectory, 'linked-plugin');
      fs.symlinkSync(plugin, linkedPluginPath, 'dir');
      const destructiveCommandFixtures = [
        ['rm -rf src', true],
        ['rm -r src', true],
        ['git reset --hard', true],
        ['git clean -fd', true],
        ['git checkout -- .', true],
        ['git restore .', true],
        ['git branch -D old', true],
        ['rm -rf .build/x', false],
        ['rm -rf /tmp/x', false],
        [`rm -rf ${linkedPluginPath}/hooks`, true],
        ['git status', false],
      ];
      const destructiveReason = 'Before this runs, state the targets, why they can go, and how to undo it; then run the same command again.';
      for (const harness of harnesses) {
        for (const [command, shouldBlock] of destructiveCommandFixtures) {
          const sessionId = `gate-${process.pid}-${harness}-${command}`;
          const payload = makeCommandPayload(harness, command, sessionId);
          const stateDirectoryName = `agents-destructive-gate-${encodeURIComponent(sessionId)}`;
          const commandHash = createHash('sha256').update(command).digest('hex');
          const confirmedCommandPath = path.join(gateTemporaryDirectory, stateDirectoryName, `confirmed-${commandHash}`);
          const firstRun = runHook('destructive-gate.mjs', payload);
          if (shouldBlock) {
            assertHookDenied(firstRun, harness, `destructive-gate ${harness} ${command}`, destructiveReason);
            if (!fs.existsSync(confirmedCommandPath) || fs.readFileSync(confirmedCommandPath, 'utf8') !== command) {
              fail(`destructive-gate ${harness} ${command} must store command confirmation under its session ID`);
            }
            assertHookAllowed(runHook('destructive-gate.mjs', payload), `destructive-gate repeat ${harness} ${command}`);
            assertHookAllowed(runHook('destructive-gate.mjs', payload), `destructive-gate third run ${harness} ${command}`);
            if (!fs.existsSync(confirmedCommandPath)) fail(`destructive-gate ${harness} ${command} must retain confirmation for the session`);
          } else {
            assertHookAllowed(firstRun, `destructive-gate ordinary ${harness} ${command}`);
          }
        }

        const sequenceSessionId = `gate-sequence-${process.pid}-${harness}`;
        const firstCommand = 'rm -rf src/a';
        const secondCommand = 'rm -rf src/b';
        for (const command of [firstCommand, secondCommand]) {
          assertHookDenied(runHook('destructive-gate.mjs', makeCommandPayload(harness, command, sequenceSessionId)), harness,
            `destructive-gate sequence first run ${harness} ${command}`, destructiveReason);
        }
        assertHookAllowed(runHook('destructive-gate.mjs', makeCommandPayload(harness, firstCommand, sequenceSessionId)),
          `destructive-gate sequence A, B, A ${harness}`);

        const noSessionRun = runHook('destructive-gate.mjs', makeCommandPayload(harness, 'rm -rf src/no-session', ''));
        assertHookDenied(noSessionRun, harness, `destructive-gate no session ${harness}`,
          `${destructiveReason} (no session id: this command cannot be confirmed)`);
      }

      fs.writeFileSync(developerRunMarker, `${process.pid}\n`);
      const compactPayload = {cwd: hookWorktree, hook_event_name: 'SessionStart', session_id: `limits-${process.pid}`, source: 'compact'};
      assertHookAllowed(runHook('session-limits.mjs', compactPayload), 'session-limits compact in developer run');
      fs.rmSync(developerRunMarker);
      assertHookAllowed(runHook('session-limits.mjs', {...compactPayload, source: 'startup'}), 'session-limits startup');
      const compactRun = runHook('session-limits.mjs', compactPayload);
      if (compactRun.error || compactRun.status !== 0 || compactRun.stderr !== '' ||
          !compactRun.stdout.startsWith('Context was compacted: these limits still apply.\n## Size the step') ||
          !compactRun.stdout.includes('## Write the task') || compactRun.stdout.includes('## Review by evidence')) {
        fail(`session-limits compact fixture must print only the requested sections: ${compactRun.error ?? `exit ${compactRun.status}: ${compactRun.stdout.trim()} ${compactRun.stderr.trim()}`}`);
      }
    }
  }
} finally {
  fs.rmSync(hookFixtureDirectory, {recursive: true, force: true});
}

const checklistScript = path.join(plugin, 'hooks/brief-checklist.sh');
const longCommand = ['/p/run-junie.sh wt log "t"', 'x'.repeat(100 * 1024)].join('\n');
const checklistBackgroundFixtures = [
  '/p/run-junie.sh wt log task &',
  '/p/run-junie.sh wt log task & echo done',
  '/p/run-junie.sh wt log task &)',
  '/p/run-junie.sh wt log task &;',
  '/p/run-junie.sh wt log x >l 2>&1 &',
  '/p/run-junie.sh wt log x && foo &',
  '/p/run-opencode.sh wt model log task &',
  '/p/run-agy.sh wt log task &',
  '/p/run-claude.sh wt log task &',
];
for (const command of checklistBackgroundFixtures) {
  const result = spawnSync('bash', [checklistScript], {
    input: JSON.stringify({tool_input: {command}}),
    encoding: 'utf8',
  });
  if (result.error || result.status !== 2 || !result.stderr.includes('use the harness background mode')) {
    fail(`hooks/brief-checklist.sh must refuse a runner background operator in ${JSON.stringify(command)}: ${result.error ?? `exit ${result.status}: ${result.stderr.trim()}`}`);
  }
}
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
  ['MODEL=claude-haiku-5-5 /p/run-claude.sh wt log "t"', true],
  ['MODEL=a bash /p/run-agy.sh wt log "t"', true],
  ['MODEL=x nohup /p/run-agy.sh wt log t', true],
  ['bash -x -e /p/run-junie.sh wt log t', true],
  ['cd wt && /p/run-opencode.sh wt m log "t"', true],
  ['/p/run-junie.sh wt log "task" && echo done', true],
  ['/p/run-junie.sh wt log "fix A & B"', true],
  ["/p/run-junie.sh wt log 'fix A & B'", true],
  ['/p/run-junie.sh wt log task &>l', true],
  ['/p/run-junie.sh wt log task >&1', true],
  ['/p/run-junie.sh wt log task 2>&1 && echo', true],
  ['echo start\n/p/run-junie.sh wt log "task"', true],
  ['bash -n scripts/run-junie.sh', false],
  ['sh -n scripts/run-junie.sh', false],
  ['git show origin/main:plugins/x/scripts/run-junie.sh', false],
  ['cat scripts/run-claude.sh', false],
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

const contributeCliFixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-contribute-cli-fixtures-'));
const contributeCliBinDirectory = path.join(contributeCliFixtureDirectory, 'bin');
const contributeCliStateDirectory = path.join(contributeCliFixtureDirectory, 'state');
const watchPrsScript = path.join(plugin, 'skills/contribute-cli/scripts/watch-prs.sh');
const waitForScript = path.join(plugin, 'skills/contribute-cli/scripts/wait-for.sh');
fs.mkdirSync(contributeCliBinDirectory);
fs.mkdirSync(contributeCliStateDirectory);
fs.writeFileSync(path.join(contributeCliBinDirectory, 'contribute'), '#!/usr/bin/env bash\nprintf "%s\\n" ghs_fixture\n', {mode: 0o755});
fs.writeFileSync(path.join(contributeCliBinDirectory, 'gh'), `#!/usr/bin/env bash
if [[ "$1" == pr && "$2" == view ]]; then
  countFile="$WATCH_FIXTURE_STATE/view-count"
  count=0
  [[ -f "$countFile" ]] && read -r count < "$countFile"
  count=$((count + 1))
  printf '%s\\n' "$count" > "$countFile"
  if (( count == 1 )); then
    printf '%s\\n' 'temporary gh failure' >&2
    exit 1
  fi
  if (( count < 4 )); then
    printf 'OPEN\\t12345678\\tAPPROVED\\tCLEAN\\n'
  else
    printf 'CLOSED\\t12345678\\tAPPROVED\\tCLEAN\\n'
  fi
elif [[ "$1" == pr && "$2" == checks ]]; then
  if [[ "$WATCH_CHECK" != 'release gate' ]]; then exit 9; fi
  count=0
  read -r count < "$WATCH_FIXTURE_STATE/view-count"
  if (( count < 4 )); then
    printf 'fail\\tlint, unit\\n'
    exit 1
  fi
  printf 'none\\t\\n'
elif [[ "$1" == api && "$2" == graphql ]]; then
  printf '%s\\n' 'fixture-app[bot]'
elif [[ "$1" == api ]]; then
  endpoint=$2
  [[ "$endpoint" == --paginate ]] && endpoint=$3
  if [[ "$endpoint" == */issues/*/comments\?since=* ]]; then
    countFile="$WATCH_FIXTURE_STATE/comment-count"
    count=0
    [[ -f "$countFile" ]] && read -r count < "$countFile"
    count=$((count + 1))
    printf '%s\\n' "$count" > "$countFile"
    if (( count == 1 )); then
      printf '100\\tPR #43 comment by reviewer: Existing comment\\n'
    else
      printf '100\\tPR #43 comment by reviewer: Existing comment\\n'
      printf '101\\tPR #43 comment by reviewer: First line\\n'
    fi
  elif [[ "$endpoint" == */pulls/*/reviews\\?per_page=100 ]]; then
    countFile="$WATCH_FIXTURE_STATE/review-count"
    count=0
    [[ -f "$countFile" ]] && read -r count < "$countFile"
    count=$((count + 1))
    printf '%s\\n' "$count" > "$countFile"
    printf '200\\tPR #43 review APPROVED by owner: Existing review\\n'
    if (( count >= 2 )); then printf '201\\tPR #43 review APPROVED by owner: Approved\\n'; fi
  fi
elif [[ "$1" == run && "$2" == list ]]; then
  case "$WAIT_FIXTURE_RUN" in
    success) printf 'completed\\tsuccess\\thttps://example.test/runs/1\\n' ;;
    failure) printf 'completed\\tfailure\\thttps://example.test/runs/2\\n' ;;
    pending) printf 'in_progress\\t\\t\\n' ;;
    *) exit 1 ;;
  esac
else
  exit 1
fi
`, {mode: 0o755});
fs.writeFileSync(path.join(contributeCliBinDirectory, 'npm'), `#!/usr/bin/env bash
if [[ "$1" != view || "$2" != package@1.2.3 || "$3" != version || "$4" != --registry || "$5" != https://registry.example.test ]]; then exit 9; fi
[[ "$NPM_FIXTURE_RESULT" == success ]]
`, {mode: 0o755});
const contributeCliEnvironment = {
  ...process.env,
  PATH: `${contributeCliBinDirectory}${path.delimiter}${process.env.PATH}`,
  REPO: 'owner/repository',
  WATCH_FIXTURE_STATE: contributeCliStateDirectory,
  WATCH_INTERVAL: '0',
};
const runContributeCliFixture = (script, args, environment = {}) => spawnSync('bash', [script, ...args], {
  encoding: 'utf8',
  env: {...contributeCliEnvironment, ...environment},
  timeout: 10000,
});
try {
  const watchResult = runContributeCliFixture(watchPrsScript, ['--check', 'release gate', '43'], {WATCH_CHECK: 'environment gate'});
  if (watchResult.error || watchResult.status !== 0) {
    fail(`watch-prs change/unchanged/closed fixture failed: ${watchResult.error ?? `exit ${watchResult.status}: ${watchResult.stderr.trim()}`}`);
  } else {
    const watchLines = watchResult.stdout.trim().split('\n');
    const openEvents = watchLines.filter(line => line.startsWith('PR #43 state=OPEN'));
    if (openEvents.length !== 1) fail(`watch-prs must print once for a changed PR and stay silent on an unchanged round: ${watchResult.stdout.trim()}`);
    if (!watchLines.some(line => line.includes('state=OPEN head=12345678 review=APPROVED merge=CLEAN check=fail failed=[lint, unit]'))) {
      fail(`watch-prs change fixture must include the short head, review, merge, check and failed jobs: ${watchResult.stdout.trim()}`);
    }
    if (!watchLines.some(line => line.includes('state=CLOSED'))) fail('watch-prs must report the closed PR before exiting');
    if (!watchLines.some(line => line.includes('state=CLOSED head=12345678 review=APPROVED merge=CLEAN check=none'))) {
      fail(`watch-prs must print none when the required check is absent: ${watchResult.stdout.trim()}`);
    }
    if (!watchLines.includes('PR #43 comment by reviewer: First line')) fail('watch-prs must print a new issue comment first line');
    if (!watchLines.includes('PR #43 review APPROVED by owner: Approved')) fail('watch-prs must print a new review first line');
    if (watchLines.length !== 4) fail(`watch-prs must emit only the two changed summaries and two new events: ${watchResult.stdout.trim()}`);
    if (watchResult.stderr !== '') fail(`watch-prs must suppress transient gh failure noise: ${watchResult.stderr.trim()}`);
    const viewCount = Number(fs.readFileSync(path.join(contributeCliStateDirectory, 'view-count'), 'utf8'));
    if (viewCount !== 4) fail(`watch-prs must retry after gh failure and exit after the PR closes; got ${viewCount} state polls`);
  }

  const npmResult = runContributeCliFixture(waitForScript, ['npm', 'package', '1.2.3', '--registry', 'https://registry.example.test'], {NPM_FIXTURE_RESULT: 'success'});
  if (npmResult.error || npmResult.status !== 0) fail(`wait-for npm success fixture failed: ${npmResult.error ?? `exit ${npmResult.status}: ${npmResult.stderr.trim()}`}`);

  const workflowSuccessResult = runContributeCliFixture(waitForScript, ['run', 'ci.yml', '1234567890abcdef', '--timeout', '1'], {WAIT_FIXTURE_RUN: 'success'});
  if (workflowSuccessResult.error || workflowSuccessResult.status !== 0 ||
      !workflowSuccessResult.stdout.includes('success') || !workflowSuccessResult.stdout.includes('https://example.test/runs/1')) {
    fail(`wait-for workflow success fixture must print its conclusion and URL: ${workflowSuccessResult.error ?? `exit ${workflowSuccessResult.status}: ${workflowSuccessResult.stdout.trim()} ${workflowSuccessResult.stderr.trim()}`}`);
  }

  const workflowFailureResult = runContributeCliFixture(waitForScript, ['run', 'ci.yml', '1234567890abcdef', '--timeout', '1'], {WAIT_FIXTURE_RUN: 'failure'});
  if (workflowFailureResult.error || workflowFailureResult.status !== 1 ||
      !workflowFailureResult.stdout.includes('failure') || !workflowFailureResult.stdout.includes('https://example.test/runs/2')) {
    fail(`wait-for workflow failure fixture must report the conclusion and exit 1: ${workflowFailureResult.error ?? `exit ${workflowFailureResult.status}: ${workflowFailureResult.stdout.trim()} ${workflowFailureResult.stderr.trim()}`}`);
  }

  const timeoutResult = runContributeCliFixture(waitForScript, ['npm', 'package', '1.2.3', '--timeout', '0'], {NPM_FIXTURE_RESULT: 'missing'});
  if (timeoutResult.error || timeoutResult.status !== 2 || !timeoutResult.stdout.toLowerCase().includes('timed out')) {
    fail(`wait-for timeout fixture must report timeout and exit 2: ${timeoutResult.error ?? `exit ${timeoutResult.status}: ${timeoutResult.stdout.trim()} ${timeoutResult.stderr.trim()}`}`);
  }
} finally {
  fs.rmSync(contributeCliFixtureDirectory, {recursive: true, force: true});
}

const developerSubagentsFixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-developer-subagents-fixtures-'));
const scoreboardScript = path.join(plugin, 'skills/developer-subagents/scripts/scoreboard.sh');
const availabilityScript = path.join(plugin, 'skills/developer-subagents/scripts/dev-availability.sh');
const scoreboardFixturePath = path.join(developerSubagentsFixtureDirectory, 'scoreboard.tsv');
const scoreboardEnvironment = {...process.env, AGENTS_SCOREBOARD: scoreboardFixturePath};
const runScoreboardFixture = (args, environment = {}) => spawnSync('bash', [scoreboardScript, ...args], {
  encoding: 'utf8',
  env: {...scoreboardEnvironment, ...environment},
  timeout: 10000,
});
try {
  const firstScoreboardRow = runScoreboardFixture([
    'add', '--repo', 'owner/project', '--step', '#47: first step', '--harness', 'claude', '--tool', 'junie',
    '--model', 'junie-lite', '--rounds', '2', '--minutes', '12', '--quota', 'free', '--verdict', 'approved',
    '--note', 'first\tnote',
  ]);
  const secondScoreboardRow = runScoreboardFixture([
    'add', '--repo', 'owner/project', '--step', '#39: second step', '--harness', 'codex', '--tool', 'agy',
    '--model', 'gemini', '--rounds', '1', '--minutes', '8', '--verdict', 'reworked',
  ]);
  if (firstScoreboardRow.error || firstScoreboardRow.status !== 0 || secondScoreboardRow.error || secondScoreboardRow.status !== 0) {
    fail(`scoreboard add fixture must append from different harnesses: ${firstScoreboardRow.error ?? firstScoreboardRow.stderr.trim()} ${secondScoreboardRow.error ?? secondScoreboardRow.stderr.trim()}`);
  } else {
    const scoreboardLines = fs.readFileSync(scoreboardFixturePath, 'utf8').split('\n');
    if (scoreboardLines.at(-1) === '') scoreboardLines.pop();
    const scoreboardHeader = 'date\trepo\tstep\tharness\ttool\tmodel\teffort\trounds\tminutes\tquota\tverdict\tnote';
    if (scoreboardLines.length !== 3 || scoreboardLines[0] !== scoreboardHeader) {
      fail(`scoreboard add must write its header once and one row per call: ${scoreboardLines.length} lines`);
    }
    for (const [rowNumber, line] of scoreboardLines.slice(1).entries()) {
      if (line.split('\t').length !== 12) fail(`scoreboard row ${rowNumber + 1} must have 12 columns: ${line}`);
    }
    const firstColumns = scoreboardLines[1]?.split('\t') ?? [];
    const secondColumns = scoreboardLines[2]?.split('\t') ?? [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(firstColumns[0] ?? '') || firstColumns[3] !== 'claude' ||
        firstColumns[4] !== 'junie' || firstColumns[11] !== 'first note' || secondColumns[3] !== 'codex') {
      fail(`scoreboard add must use UTC, fixed columns, and replace tabs inside values with spaces: ${scoreboardLines.slice(1).join(' | ')}`);
    }
  }
  const missingScoreboardFields = runScoreboardFixture(['add', '--repo', 'owner/project']);
  if (missingScoreboardFields.error || missingScoreboardFields.status !== 2 ||
      missingScoreboardFields.stderr.trim().split('\n').length !== 1 ||
      !missingScoreboardFields.stderr.includes('missing required argument --step')) {
    fail(`scoreboard add must report one missing-field error and exit 2: ${missingScoreboardFields.error ?? `${missingScoreboardFields.status}: ${missingScoreboardFields.stderr.trim()}`}`);
  }
  const flagAsScoreboardValue = runScoreboardFixture(['add', '--repo', '--step']);
  if (flagAsScoreboardValue.error || flagAsScoreboardValue.status !== 2 ||
      flagAsScoreboardValue.stderr.trim() !== 'scoreboard.sh: missing value for --repo') {
    fail(`scoreboard add must not accept an option as --repo's value: ${flagAsScoreboardValue.error ?? `${flagAsScoreboardValue.status}: ${flagAsScoreboardValue.stderr.trim()}`}`);
  }
  const flagAsSummaryValue = runScoreboardFixture(['summary', '--since', '--repo']);
  if (flagAsSummaryValue.error || flagAsSummaryValue.status !== 2 ||
      flagAsSummaryValue.stderr.trim() !== 'scoreboard.sh: missing value for --since') {
    fail(`scoreboard summary must not accept an option as --since's value: ${flagAsSummaryValue.error ?? `${flagAsSummaryValue.status}: ${flagAsSummaryValue.stderr.trim()}`}`);
  }
  const flocklessBinDirectory = path.join(developerSubagentsFixtureDirectory, 'flockless-bin');
  fs.mkdirSync(flocklessBinDirectory);
  for (const utility of ['date', 'dirname', 'mkdir']) {
    const utilityPath = spawnSync('/bin/bash', ['-c', `command -v ${utility}`], {encoding: 'utf8'}).stdout.trim();
    if (!utilityPath) {
      fail(`scoreboard flock fixture requires ${utility} to be installed`);
      continue;
    }
    fs.symlinkSync(utilityPath, path.join(flocklessBinDirectory, utility));
  }
  const flocklessResult = spawnSync('/bin/bash', [scoreboardScript, 'add', '--repo', 'owner/flock', '--step', 'missing flock',
    '--tool', 'junie', '--model', 'test', '--rounds', '1', '--minutes', '1', '--verdict', 'approved'], {
    encoding: 'utf8',
    env: {...scoreboardEnvironment, PATH: flocklessBinDirectory, AGENTS_SCOREBOARD: path.join(developerSubagentsFixtureDirectory, 'flockless.tsv')},
    timeout: 10000,
  });
  if (flocklessResult.error || flocklessResult.status !== 1 ||
      flocklessResult.stderr.trim() !== 'scoreboard.sh: flock is required') {
    fail(`scoreboard must report a single clear error when flock is missing: ${flocklessResult.error ?? `${flocklessResult.status}: ${flocklessResult.stderr.trim()}`}`);
  }

  const addRankingRow = (model, rounds, minutes, verdict, repo = 'owner/ranking') => runScoreboardFixture([
    'add', '--repo', repo, '--step', 'rank fixture', '--tool', 'junie', '--model', model,
    '--rounds', String(rounds), '--minutes', String(minutes), '--verdict', verdict,
  ]);
  const rankingResults = [
    addRankingRow('slow-approved', 2, 30, 'approved'),
    addRankingRow('slow-approved', 4, 10, 'approved'),
    addRankingRow('fast-partial', 1, 1, 'approved'),
    addRankingRow('fast-partial', 1, 1, 'reworked'),
  ];
  const summaryResult = runScoreboardFixture(['summary', '--repo', 'owner/ranking']);
  if (rankingResults.some(result => result.error || result.status !== 0) || summaryResult.error || summaryResult.status !== 0) {
    fail(`scoreboard summary fixture must run: ${summaryResult.error ?? summaryResult.stderr.trim()}`);
  } else {
    const summaryLines = summaryResult.stdout.trim().split('\n');
    const summaryModels = summaryLines.slice(1).map(line => line.trim().split(/\s+/)[1]);
    if (summaryModels.join(',') !== 'slow-approved,fast-partial' ||
        !summaryLines[1]?.includes('100%') || !summaryLines[2]?.includes('50%')) {
      fail(`scoreboard summary must sort by approval share, then mean minutes: ${summaryResult.stdout.trim()}`);
    }
  }
  const tieRankingResults = [
    addRankingRow('slow', 1, 20, 'approved', 'owner/tie'),
    addRankingRow('fast', 1, 5, 'approved', 'owner/tie'),
  ];
  const tieSummaryResult = runScoreboardFixture(['summary', '--repo', 'owner/tie']);
  if (tieRankingResults.some(result => result.error || result.status !== 0) || tieSummaryResult.error || tieSummaryResult.status !== 0 ||
      tieSummaryResult.stdout.trim().split('\n').slice(1).map(line => line.trim().split(/\s+/)[1]).join(',') !== 'fast,slow') {
    fail(`scoreboard summary must use mean minutes to break approval-share ties: ${tieSummaryResult.error ?? tieSummaryResult.stdout.trim()}`);
  }
  const sinceSummaryResult = runScoreboardFixture(['summary', '--since', '2099-12-31', '--repo', 'owner/ranking']);
  if (sinceSummaryResult.error || sinceSummaryResult.status !== 0 || sinceSummaryResult.stdout.trim().split('\n').length !== 1) {
    fail(`scoreboard summary must filter out rows before --since: ${sinceSummaryResult.error ?? sinceSummaryResult.stdout.trim()}`);
  }
  const verdictScoreboardPath = path.join(developerSubagentsFixtureDirectory, 'verdicts.tsv');
  fs.writeFileSync(verdictScoreboardPath, [
    'date\trepo\tstep\tharness\ttool\tmodel\teffort\trounds\tminutes\tquota\tverdict\tnote',
    '2026-01-03\towner/verdicts\tapproved step\t\tjunie\tshared\t\t1\t1\t\tapproved\t',
    '2026-01-04\towner/verdicts\tmissing verdict\t\tjunie\tshared\t\t1\t1\t\t\t',
    '',
  ].join('\n'));
  const verdictSummaryResult = runScoreboardFixture(['summary', '--repo', 'owner/verdicts'], {AGENTS_SCOREBOARD: verdictScoreboardPath});
  if (verdictSummaryResult.error || verdictSummaryResult.status !== 0 ||
      !verdictSummaryResult.stdout.includes('  2') || !verdictSummaryResult.stdout.includes('100%')) {
    fail(`scoreboard summary must exclude rows without a verdict from the approved-share denominator: ${verdictSummaryResult.error ?? verdictSummaryResult.stdout.trim()}`);
  }

  const migratedScoreboardPath = path.join(developerSubagentsFixtureDirectory, 'migrated.tsv');
  const oldScoreboardPath = path.join(developerSubagentsFixtureDirectory, 'old.tsv');
  const existingMigratedRow = runScoreboardFixture([
    'add', '--repo', 'owner/kept', '--step', 'keep existing row', '--tool', 'junie', '--model', 'junie-lite',
    '--rounds', '1', '--minutes', '1', '--verdict', 'approved',
  ], {AGENTS_SCOREBOARD: migratedScoreboardPath});
  fs.writeFileSync(oldScoreboardPath, [
    'date\ttask\tstep\tdeveloper\tmodel\tround\tminutes\toutcome\treview_findings\tlead_turns\tquota_used',
    '2026-01-03\t#47\tfirst step\tjunie\tjunie-lite\t1-2\t12\tapproved\tnone\t1\tfree',
    '2026-11-29\t#620\tpin 0.3.1 + per-kind rules\tjunie\tjunie-lite\t1-4\t65\tapproved\tr1 no commit/lint; review: missing rules accepted; long function\t~8',
    '2026-11-29\t#572 D r5-r6\tdata replay tests\tjunie-lite\t3\t~90 min total\tkilled r4 at 81 min; r6 committed after a narrow brief with exact failures; slowness was partly zombie opencode load',
    '2026-12-17\tagents#18f run-agy.sh\tagy\tgemini-4-carbon-medium\t1\t7\t5h 17%, weekly 5%\tapproved',
    '584\tjunie\tjunie-lite\t6h+\tkilled at limit; verify+e2e green (193)',
    'unsupported\trow\tshape',
    '',
    '',
  ].join('\n'));
  const migrateResult = runScoreboardFixture(['migrate', oldScoreboardPath], {AGENTS_SCOREBOARD: migratedScoreboardPath});
  if (existingMigratedRow.error || existingMigratedRow.status !== 0 || migrateResult.error || migrateResult.status !== 0 ||
      !/wrote 5\b/.test(migrateResult.stdout) || !/skipped 2\b/.test(migrateResult.stdout)) {
    fail(`scoreboard migrate must map supported row shapes, skip unsupported rows, and report both counts: ${migrateResult.error ?? `${migrateResult.stdout.trim()} ${migrateResult.stderr.trim()}`}`);
  } else {
    const migratedLines = fs.readFileSync(migratedScoreboardPath, 'utf8').split('\n');
    if (migratedLines.at(-1) === '') migratedLines.pop();
    const migratedFirstRow = migratedLines[2]?.split('\t') ?? [];
    const migratedTenColumnRow = migratedLines[3]?.split('\t') ?? [];
    const migratedSevenColumnRow = migratedLines[4]?.split('\t') ?? [];
    const migratedEightColumnRow = migratedLines[5]?.split('\t') ?? [];
    const migratedFiveColumnRow = migratedLines[6]?.split('\t') ?? [];
    if (migratedLines.length !== 7 || migratedLines[1]?.split('\t')[1] !== 'owner/kept' ||
        migratedFirstRow.length !== 12 || migratedFirstRow[1] !== '' || migratedFirstRow[2] !== '#47: first step' ||
        migratedFirstRow[3] !== '' || migratedFirstRow[4] !== 'junie' || migratedFirstRow[5] !== 'junie-lite' ||
        migratedFirstRow[6] !== '' || migratedFirstRow[7] !== '2' ||
        migratedFirstRow[9] !== 'free' || migratedFirstRow[10] !== 'approved' || migratedFirstRow[11] !== 'none' ||
        migratedTenColumnRow[2] !== '#620: pin 0.3.1 + per-kind rules' || migratedTenColumnRow[4] !== 'junie' ||
        migratedTenColumnRow[5] !== 'junie-lite' || migratedTenColumnRow[7] !== '4' || migratedTenColumnRow[10] !== 'approved' ||
        migratedSevenColumnRow[2] !== '#572 D r5-r6: data replay tests' || migratedSevenColumnRow[4] !== 'junie-lite' ||
        migratedSevenColumnRow[5] !== '' || migratedSevenColumnRow[7] !== '3' || migratedSevenColumnRow[8] !== '90' ||
        migratedSevenColumnRow[10] !== '' ||
        migratedEightColumnRow[2] !== 'agents#18f run-agy.sh' || migratedEightColumnRow[4] !== 'agy' ||
        migratedEightColumnRow[5] !== 'gemini-4-carbon-medium' || migratedEightColumnRow[7] !== '1' ||
        migratedEightColumnRow[8] !== '7' || migratedEightColumnRow[9] !== '5h 17%, weekly 5%' ||
        migratedEightColumnRow[10] !== 'approved' ||
        migratedFiveColumnRow[2] !== '584' || migratedFiveColumnRow[4] !== 'junie' ||
        migratedFiveColumnRow[5] !== 'junie-lite' || migratedFiveColumnRow[7] !== '' ||
        migratedFiveColumnRow[8] !== '360' || migratedFiveColumnRow[10] !== '') {
      fail(`scoreboard migrate must map real 5/7/8/10/11-column layouts and preserve verdicts: ${migratedLines.join(' | ')}`);
    }
  }

  const availabilityBinDirectory = path.join(developerSubagentsFixtureDirectory, 'bin');
  fs.mkdirSync(availabilityBinDirectory);
  const availabilityStub = `#!/usr/bin/env bash
tool=\${0##*/}
if [[ "\$tool" == agy && "\${1:-}" == usage ]]; then
  if [[ \"\${PROBE_USAGE_HANG:-0}\" == 1 ]]; then
    (trap '' TERM; sleep 9) &
    trap '' TERM
    wait
  fi
  printf '%s\\n' 'Gemini pool 18%' 'API_KEY=fixture-secret' 'Claude and GPT models: 0%'
  exit 0
fi
model=
while ((\$#)); do
  if [[ "\$1" == --model && \$# -gt 1 ]]; then model=\$2; shift 2; else shift; fi
done
if [[ \"\${PROBE_HANG:-}\" == \"\$model\" ]]; then
  (trap '' TERM; sleep 19) &
  trap '' TERM
  wait
fi
if [[ \"\${PROBE_TRACK_CONCURRENCY:-0}\" == 1 ]]; then
  while ! mkdir \"\$PROBE_STATE/lock\" 2>/dev/null; do sleep 0.01; done
  active=0
  maximum=0
  [[ -f \"\$PROBE_STATE/active\" ]] && read -r active < \"\$PROBE_STATE/active\"
  [[ -f \"\$PROBE_STATE/maximum\" ]] && read -r maximum < \"\$PROBE_STATE/maximum\"
  active=\$((active + 1))
  ((active > maximum)) && maximum=\$active
  printf '%s\\n' \"\$active\" > \"\$PROBE_STATE/active\"
  printf '%s\\n' \"\$maximum\" > \"\$PROBE_STATE/maximum\"
  rmdir \"\$PROBE_STATE/lock\"
  sleep 0.3
  while ! mkdir \"\$PROBE_STATE/lock\" 2>/dev/null; do sleep 0.01; done
  read -r active < \"\$PROBE_STATE/active\"
  printf '%s\\n' \"\$((active - 1))\" > \"\$PROBE_STATE/active\"
  rmdir \"\$PROBE_STATE/lock\"
fi
model_slug=\${model//[^[:alnum:]]/_}
response_name="PROBE_RESPONSE_\${tool}_\${model_slug}"
response=\${!response_name:-OK}
printf '%s\\n' "\$response"
`;
  for (const tool of ['junie', 'agy', 'opencode', 'claude', 'codex']) {
    const stubPath = path.join(availabilityBinDirectory, tool);
    fs.writeFileSync(stubPath, availabilityStub, {mode: 0o755});
  }
  const availabilityEnvironment = {
    ...process.env,
    PATH: `${availabilityBinDirectory}${path.delimiter}${process.env.PATH}`,
    PROBE_RESPONSE_agy_gemini_4_carbon_medium: 'Free usage limit reached',
    PROBE_RESPONSE_agy_credits: 'Add credits to continue',
    PROBE_RESPONSE_opencode_large: 'request too large',
    PROBE_RESPONSE_opencode_missing: 'Model unavailable',
    PROBE_RESPONSE_claude_auth: 'Login expired',
    PROBE_RESPONSE_codex_error: 'Initial diagnostic\nAPI_KEY=fixture-secret\n  final diagnostic from Kilo  \n',
    PROBE_RESPONSE_opencode_openrouter: 'This request requires more credits. You requested up to 32,000 tokens but can only afford 1,982 to increase.',
    PROBE_RESPONSE_opencode_payment: 'Payment required: Kilo Gateway credits are empty.',
    PROBE_RESPONSE_junie_login: 'Please log in to continue',
    PROBE_RESPONSE_junie_ok: 'CLI progress\nOK\nprobe finished',
  };
  const availabilityModels = 'agy/credits opencode/large opencode/missing claude/auth codex/error opencode/openrouter opencode/payment junie/login unknown/model junie/ok opencode/large';
  const availabilityResult = spawnSync('bash', [availabilityScript, '--models', availabilityModels], {
    encoding: 'utf8',
    env: availabilityEnvironment,
    timeout: 20000,
  });
  if (availabilityResult.error || availabilityResult.status !== 0) {
    fail(`dev-availability fixtures must run and report available developers: ${availabilityResult.error ?? `exit ${availabilityResult.status}: ${availabilityResult.stdout.trim()} ${availabilityResult.stderr.trim()}`}`);
  } else {
    const expectedAvailabilityLines = [
      'agy/credits credits',
      'opencode/large too-large',
      'opencode/missing unavailable',
      'claude/auth auth',
      'codex/error error final diagnostic from Kilo',
      'opencode/openrouter credits',
      'opencode/payment credits',
      'junie/login auth',
      'unknown/model unavailable',
      'junie/ok available',
    ];
    const availabilityLines = availabilityResult.stdout.split('\n');
    const actualAvailabilityLines = availabilityLines.filter(line => line.includes('/') && !line.startsWith('agy usage:'));
    if (actualAvailabilityLines.join('\n') !== expectedAvailabilityLines.join('\n')) {
      fail(`dev-availability must replace defaults, deduplicate specs, preserve order, and classify full real-provider output: ${availabilityResult.stdout.trim()}`);
    }
    if (!availabilityLines.includes('agy usage: Gemini pool 18%') ||
        !availabilityLines.includes('agy usage: API_KEY=[REDACTED]') ||
        !availabilityLines.includes('agy usage: Claude and GPT models: 0%') ||
        availabilityResult.stdout.includes('fixture-secret')) {
      fail(`dev-availability must print every usage line without exposing tokens or keys: ${availabilityResult.stdout.trim()}`);
    }
  }
  const invalidModelOptionResult = spawnSync('bash', [availabilityScript, '--models', '--other-option'], {
    encoding: 'utf8',
    env: availabilityEnvironment,
    timeout: 10000,
  });
  if (invalidModelOptionResult.error || invalidModelOptionResult.status !== 2 ||
      invalidModelOptionResult.stderr.trim() !== 'dev-availability.sh: missing value for --models') {
    fail(`dev-availability must not accept an option as --models' value: ${invalidModelOptionResult.error ?? `${invalidModelOptionResult.status}: ${invalidModelOptionResult.stderr.trim()}`}`);
  }
  const concurrencyStateDirectory = path.join(developerSubagentsFixtureDirectory, 'probe-concurrency');
  fs.mkdirSync(concurrencyStateDirectory);
  const concurrencyModels = 'opencode/one opencode/two opencode/three opencode/four opencode/five opencode/six opencode/two';
  const concurrencyResult = spawnSync('bash', [availabilityScript, '--models', concurrencyModels], {
    encoding: 'utf8',
    env: {...availabilityEnvironment, PROBE_TRACK_CONCURRENCY: '1', PROBE_STATE: concurrencyStateDirectory},
    timeout: 15000,
  });
  if (concurrencyResult.error || concurrencyResult.status !== 0) {
    fail(`dev-availability parallel probe fixture must run successfully: ${concurrencyResult.error ?? `${concurrencyResult.status}: ${concurrencyResult.stdout.trim()} ${concurrencyResult.stderr.trim()}`}`);
  } else {
    const concurrentProbeLines = concurrencyResult.stdout.split('\n').filter(line => line.startsWith('opencode/'));
    const concurrentProbeSpecs = concurrentProbeLines.map(line => line.split(' ')[0]);
    const maximumConcurrentProbes = Number(fs.readFileSync(path.join(concurrencyStateDirectory, 'maximum'), 'utf8'));
    if (concurrentProbeSpecs.join(' ') !== 'opencode/one opencode/two opencode/three opencode/four opencode/five opencode/six' ||
        maximumConcurrentProbes < 2 || maximumConcurrentProbes > 4) {
      fail(`dev-availability must run at most four probes concurrently, deduplicate, and print in input order: max=${maximumConcurrentProbes}, ${concurrencyResult.stdout.trim()}`);
    }
  }
  const hangingProbeStartedAt = Date.now();
  const hangingProbeResult = spawnSync('bash', [availabilityScript, '--models', 'junie/hang junie/ok'], {
    encoding: 'utf8',
    env: {...availabilityEnvironment, PROBE_HANG: 'hang'},
    timeout: 20000,
  });
  const hangingProbeDuration = Date.now() - hangingProbeStartedAt;
  if (hangingProbeResult.error || hangingProbeResult.status !== 0 || hangingProbeDuration >= 18500 ||
      !hangingProbeResult.stdout.includes('junie/hang error probe exited ') ||
      !hangingProbeResult.stdout.includes('junie/ok available')) {
    fail(`dev-availability must kill a TERM-ignoring probe and its child within 18.5 seconds: ${hangingProbeResult.error ?? `took ${hangingProbeDuration}ms, exit ${hangingProbeResult.status}: ${hangingProbeResult.stdout.trim()} ${hangingProbeResult.stderr.trim()}`}`);
  }
  const hangingUsageStartedAt = Date.now();
  const hangingUsageResult = spawnSync('bash', [availabilityScript], {
    encoding: 'utf8',
    env: {...availabilityEnvironment, PROBE_USAGE_HANG: '1'},
    timeout: 10000,
  });
  const hangingUsageDuration = Date.now() - hangingUsageStartedAt;
  if (hangingUsageResult.error || hangingUsageResult.status !== 0 || hangingUsageDuration >= 8500 ||
      !hangingUsageResult.stdout.includes('junie/junie-lite available')) {
    fail(`dev-availability must bound agy usage and continue probing within 8.5 seconds: ${hangingUsageResult.error ?? `took ${hangingUsageDuration}ms, exit ${hangingUsageResult.status}: ${hangingUsageResult.stdout.trim()} ${hangingUsageResult.stderr.trim()}`}`);
  }
  const noAvailableDeveloperResult = spawnSync('bash', [availabilityScript, '--models', 'junie/fail'], {
    encoding: 'utf8',
    env: {...availabilityEnvironment, PROBE_RESPONSE_junie_fail: 'Network error'},
    timeout: 20000,
  });
  if (noAvailableDeveloperResult.error || noAvailableDeveloperResult.status !== 1) {
    fail(`dev-availability must exit 1 when no probe is available: ${noAvailableDeveloperResult.error ?? `exit ${noAvailableDeveloperResult.status}`}`);
  }
} finally {
  fs.rmSync(developerSubagentsFixtureDirectory, {recursive: true, force: true});
}

const contributeCliResult = spawnSync(process.execPath, [path.join(root, 'scripts/check-contribute-cli.mjs')], {encoding: 'utf8'});
if (contributeCliResult.error || contributeCliResult.status !== 0) {
  fail(`scripts/check-contribute-cli.mjs: ${contributeCliResult.error ?? `exit ${contributeCliResult.status}: ${contributeCliResult.stdout.trim()} ${contributeCliResult.stderr.trim()}`}`);
}

if (problems.length) {
  console.error(problems.map(p => `check: ${p}`).join('\n'));
  process.exit(1);
}
console.log(`check: OK (${skills.length} skills, ${config.guidelines.length} path-scoped, ${ruleCheck.ruleCount} rules)`);
