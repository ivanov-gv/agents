# ivanov-gv/agents

Personal engineering guidelines packaged as one plugin for Claude Code and Codex, so the same skills and rules apply in every project.

## Install

```bash
# Claude Code
/plugin marketplace add ivanov-gv/agents
/plugin install agents@ivanov-gv

# Codex
codex plugin marketplace add ivanov-gv/agents
codex plugin add agents@ivanov-gv
git clone https://github.com/ivanov-gv/agents.git && ./agents/install.sh --codex-agents   # the reviewer agent
```

After a release, update the native marketplace install with `/plugin marketplace update ivanov-gv` in Claude Code or `codex plugin marketplace upgrade` in Codex.

For local developer harnesses, run `./install.sh --developers` from a checkout of the release. It refreshes Junie's plugin copy, installs Antigravity from committed `HEAD`, and updates the Codex reviewer. Commit the release first so Antigravity archives the intended version; set `JUNIE_HOME` to override Junie's default `~/.junie` root. `--junie` replaces the files of an already-added Junie marketplace copy (`github-ivanov-gv-agents` in `~/.junie/extensions/marketplaces.json`); it does not register a marketplace. To install only one, use `./install.sh --junie`, `./install.sh --antigravity`, or `./install.sh --codex-agents`.

`plugins/agents/skills/project-setup/scripts/doctor.sh` checks installed harness versions, the author identity file, `git`, `node`, `gh`, `jq`, and `contribute` (v0.0.7 or later with an app token). It reports available developer CLIs, Playwright browsers and Docker; missing optional tools warn, while at least one developer CLI is required. Run its `./install.sh` repair commands from the repository root.

Developer runner controls and commit-message handling: [developer-subagents](plugins/agents/skills/developer-subagents/SKILL.md).

## How it works

The content is split three ways, following the knowledge / rules / procedures model:

- **Skills** (`skills/<name>/SKILL.md`) hold rules and procedures: short, prescriptive, with bad/good examples.
- **References** (`skills/<name>/references/`) hold the knowledge each skill explains; [docs/README.md](plugins/agents/docs/README.md) indexes them all. Skills link to references, and agents read a doc only when the task needs it.
- **Checks** belong in each project's linters, Make targets, git hooks and CI. Once a check enforces a rule, its prose can go.

| Kind | How it is used | Skills |
| --- | --- | --- |
| **Must-follow guidelines.** These should hold whenever you touch matching files. | The model loads them by description. Their path scopes in [guidelines.json](plugins/agents/guidelines.json) tell the compliance reviewer which apply to a change, and `install.sh --claude-rules` can turn them into a project's `.claude/rules`. | `code-general`, `code-general-testing`, `code-golang-conventions`, `code-golang-errors`, `code-golang-structure`, `code-golang-testing`, `code-golang-lint`, `code-golang-docker`, `cicd-github`, `cicd-general`, `code-general-documentation` |
| **Procedures and reference.** Use these on demand. | Skill registry only | `code-general-optimisation`, `code-golang-optimisation`, `contribute-cli`, `compliance-review`, `rule-review`, `project-setup`, `developer-subagents` |

### Hooks

The hooks in `hooks/hooks.json` run in Claude Code, in Junie, and in Antigravity, which maps the tool names when the
plugin is installed. Each runner marks its worktree while a developer works in it, so the developer-only checks never
block the lead.

| Hook | Runs | What it does |
| --- | --- | --- |
| `developer-guard` | developer runs | Blocks the commands in [forbidden-commands.ere](plugins/agents/hooks/forbidden-commands.ere) (agent CLIs, `git push`, skipped git hooks, `pkill`, global installs, `sudo`) and file writes outside the worktree and `/tmp`. The watchdog reports the same list. |
| `config-protection` | always | An edit to an existing linter or formatter config is denied in a developer run; elsewhere Claude Code asks the owner. Ported from the MIT-licensed ecc plugin ([notices](plugins/agents/hooks/THIRD_PARTY.md)). |
| `destructive-gate` | always | `rm -r` outside `/tmp` and `.build/`, `git reset --hard`, `git clean -f`, `git checkout -- .`, `git restore .` and `git branch -D` stop the first time in a session until the agent states the targets and how to undo them; the same command then runs for the rest of the session. |
| `brief-checklist` | Claude Code | Puts the brief rules and step limits in front of the lead and refuses `&` when backgrounding a developer runner. |
| `session-limits` | Claude Code | Puts the same limits back after a context compaction. |
| `session-check` | Claude Code startup | Reports available memory and disk, app-authored open PR review decisions, and reminds the lead to check developer availability before the first run. |

A hook is one layer, never the only gate: it misses edits an agent makes through a script or a shell redirection,
and commands hidden inside `bash -c` or another interpreter, and a loaded rule does not
prove it was followed. Reviewers, each project's git hooks and CI remain the checks.

### Compliance review

Skills are chosen by the model and are sometimes skipped. So every task should end with a fresh reviewer, read-only by instruction (it can still run check commands), that checks the change against the request, the project's AGENTS.md and guidelines, and the applicable skills here, and reports file:line findings with two verdicts (requirements, compliance). The author fixes the findings and asks for at most two re-checks.

- Claude Code: the `agents:compliance-reviewer` plugin agent ([agents/compliance-reviewer.md](plugins/agents/agents/compliance-reviewer.md)).
- Codex: the `compliance_reviewer` agent ([codex/agents/compliance-reviewer.toml](plugins/agents/codex/agents/compliance-reviewer.toml)). Codex plugins cannot ship agents, so install it once per machine with `install.sh --codex-agents` (into `~/.codex/agents`). Do not also copy it into projects: two files with the same `name` make it unclear which one Codex uses. Ask for it by name: "have compliance_reviewer check the change".
- Both follow the [compliance-review](plugins/agents/skills/compliance-review/SKILL.md) skill, so the procedure is defined once.

Add one line to each project's AGENTS.md workflow so agents run it, for example: "Before reporting done, run the compliance review (Claude `agents:compliance-reviewer`, Codex `compliance_reviewer`)."

Project instructions win over these personal defaults. Project-specific constraints belong in the project's own AGENTS.md, linters, and CI, which collaborators and CI also see.

## Without the plugin

For OpenCode or other agents without plugin support:

```bash
git clone https://github.com/ivanov-gv/agents.git
./agents/install.sh --target /path/to/project                 # .agents/skills/<name>/SKILL.md + references/; docs index in .agents/docs/
./agents/install.sh --target /path/to/project --claude-rules  # plus .claude/rules with paths frontmatter
./agents/install.sh --codex-agents                            # only the Codex reviewer, into ~/.codex/agents
```

## Verify after installing or upgrading an agent

1. Make a small change in a Go repository and ask for the compliance review. Expect its report to list `code-general` and the `code-golang-*` skills among the rule sources.
2. Give a small representative task and check that the output follows the guideline. Being loaded does not prove it was followed.

## Repository layout

```
.claude-plugin/marketplace.json     Claude Code marketplace
.agents/plugins/marketplace.json    Codex marketplace
plugins/agents/
  .claude-plugin/plugin.json        Claude manifest (version bump = release)
  .codex-plugin/plugin.json         Codex manifest (same name/version/description)
  guidelines.json                   path scopes of the must-follow skills
  hooks/                            hooks for Claude Code, Junie and Antigravity (hooks.json)
  skills/<name>/SKILL.md            rules and procedures
  skills/<name>/references/         skill-specific knowledge (index: docs/README.md)
  skills/contribute-cli/SKILL.md     GitHub operations via contribute CLI
  skills/contribute-cli/scripts/wait-for.sh  npm package version helper
  skills/developer-subagents/scripts/{scoreboard.sh,dev-availability.sh}
  skills/developer-subagents/author.env.example  commit identity template
  docs/                             index of every reference
  agents/compliance-reviewer.md     Claude reviewer agent
  codex/agents/*.toml               Codex reviewer agent (installed by install.sh --codex-agents)
scripts/check.mjs                   validation
install.sh                          fallback installer
```

Contributing rules for agents and humans: [AGENTS.md](AGENTS.md).
