---
name: project-setup
description: Read-only report on how a project fits these guidelines - contradictions between its rules and this plugin's, what it already delegates to this plugin, and what it lacks (a guideline manifest, fast and full checks, linters, hooks, a required CI check, an ignored scratch folder). Use when enrolling a project, or when asked whether a project is set up for agents. Also run scripts/doctor.sh to check the machine.
---

# Project setup

You report how one project fits this plugin. The project owner decides what to change; you change nothing.

## Rules

- **PSET-1** Read-only. Never edit, create or delete project files, and never change git state.
- **PSET-2** Read the instructions before judging them: the root `AGENTS.md` (and `CLAUDE.md`, `GEMINI.md`, `.github/
  copilot-instructions.md` if present), every nested `AGENTS.md`, and every guideline file they link.
- **PSET-3** A contradiction is a project rule and a rule of this plugin that cannot both be followed. Cite both: the
  project file and section, and the plugin rule ID. Report it as a warning: the project's rule wins in the project.
  Different wording of the same rule, or a project rule this plugin does not cover, is not a contradiction.
- **PSET-4** A gap is a finding only with its evidence: the file you looked for and did not find, or the command that
  failed. Never report a gap you inferred from a file's name.
- **PSET-5** Recommend the smallest change that closes each gap, in the project's own tools (its Makefile, its CI, its
  hook folder). Never recommend replacing what the project already has.

## What to check

1. **Contradictions** (PSET-3). For each guide the project has, compare it with every plugin skill whose paths match
   ([guidelines.json](../../guidelines.json)), the general ones (`code-general`, `code-general-testing`) included. Typical: an error-message format, a logging library, a test
   layout, a line limit.
2. **Delegations.** Instructions that send the agent to a skill of this plugin ("follow `code-golang-testing`"). List
   them; check each named skill exists in this plugin's `skills/` folder.
3. **Gaps.**
   - Agent instructions: a tracked root `AGENTS.md` that names the checks and the guides.
   - Guideline manifest: a JSON file that maps the project's guideline files to path globs (below).
   - Fast and full checks: one documented command for a quick check of one component, one for everything.
   - Linters for the mechanical rules: formatting, imports, unused code, the language linter with a config file.
   - Git hooks: a tracked hook folder and the command that installs it.
   - A required CI check: a workflow that runs the full check on pull requests. Branch protection is not visible in
     the repository; say so and name the check that should be required.
   - Scratch folder: `.build/` (or the project's equivalent) in `.gitignore`.

## The guideline manifest

`.agents/guidelines.json` maps each project guideline to the paths it governs, so reviewers and runners can pick the
project's rules for a change the way they pick this plugin's skills:

```json
{
  "guidelines": [
    {"id": "go", "source": "docs/engineering/go.md", "paths": ["**/*.go", "**/go.mod"]}
  ]
}
```

`source` is a path from the project root; `paths` uses the same globs as this plugin's `guidelines.json`; `requires`
is optional and means the same. Other fields are ignored. A `source` must be a file inside the project, and an
invalid manifest stops every runner step until it is fixed. A project that already keeps a file of this shape elsewhere
(for example to generate its own rules) links it to `.agents/guidelines.json`; report that link as the smallest fix.

## Report format

```
## Project setup: <repository>

Contradictions: <n> (warnings)
1. <project file#section> vs <plugin rule ID>: <the two rules in one line each>. The project's rule wins.

Delegations: <skill names, or none>. Missing skills: <names, or none>.

Gaps:
- <item>: <evidence>. Smallest fix: <change>.

Present: <items found, one line>.
Not checked: <what you could not see, such as branch protection>.
```

## The machine: doctor

`scripts/doctor.sh` checks installed harness versions, `git`, `node`, `gh`, `jq`, `contribute` (v0.0.7 or later and an
app token), and the author identity file against `developer-subagents/author.env.example`. It reports available
developer CLIs, Playwright browsers and Docker; missing optional tools warn, while at least one developer CLI is
required. Run it after a release and before the first developer run on a machine; it prints one line per check and
exits 1 when a check fails. On a version mismatch it prints the repair command for each harness that differs from the
first detected version; pass `--expect <version>` to compare against a known release instead. Codex is compared by its
plugin cache, so its fix is `codex plugin marketplace upgrade`. Run the printed installer commands from the repository root.
