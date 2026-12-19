# Docs

Background knowledge behind the skills: rationale, diagrams, long examples, and reference layouts. Skill-specific
knowledge lives in each skill's `references/` folder; this index lists every reference. Agents read one only when the task
needs it. One concept per file. Each file's frontmatter names the skill whose rules it explains.

| Doc | What it explains | Rules in |
| --- | --- | --- |
| [skills/cicd-general/references/ci-vs-cd.md](../skills/cicd-general/references/ci-vs-cd.md) | CI vs CD zones, image flow, the GHCR + Google Cloud setup | `cicd-general`, `cicd-github` |
| [skills/cicd-general/references/test-run-model.md](../skills/cicd-general/references/test-run-model.md) | Running identical steps in production and test-run mode | `cicd-general` |
| [skills/cicd-general/references/env-blocks.md](../skills/cicd-general/references/env-blocks.md) | Why steps read only job-scoped env vars | `cicd-general`, `cicd-github` |
| [skills/cicd-github/references/github-test-run-outputs.md](../skills/cicd-github/references/github-test-run-outputs.md) | Outputs in GitHub test-run pairs: the duplicated env block fix | `cicd-github` |
| [skills/cicd-github/references/github-local-testing.md](../skills/cicd-github/references/github-local-testing.md) | Makefile targets that run workflows with `act`; actionlint | `cicd-github` |
| [skills/cicd-github/references/github-example-workflow.md](../skills/cicd-github/references/github-example-workflow.md) | A complete CI workflow following the rules | `cicd-github` |
| [skills/cicd-github/references/github-monorepo.md](../skills/cicd-github/references/github-monorepo.md) | One workflow per folder, diff-based selection, one required check | `cicd-github` |
| [skills/code-golang-structure/references/project-layout.md](../skills/code-golang-structure/references/project-layout.md) | Go directories, file names, layers and request flow | `code-golang-structure` |
| [skills/code-golang-structure/references/structure.md](../skills/code-golang-structure/references/structure.md) | Services, models, mappers and constructors by example | `code-golang-structure` |
| [skills/code-golang-errors/references/errors-and-logging.md](../skills/code-golang-errors/references/errors-and-logging.md) | The error wrap pattern, log lines, protocol boundaries | `code-golang-errors` |
| [skills/code-golang-conventions/references/conventions.md](../skills/code-golang-conventions/references/conventions.md) | Options instead of pointers, guard clauses, step comments, mutexes | `code-golang-conventions` |
| [skills/code-golang-conventions/references/efficient-defaults.md](../skills/code-golang-conventions/references/efficient-defaults.md) | Allocation-aware Go defaults, values or pointers, escape analysis | `code-golang-conventions`, `code-golang-optimisation` |
| [skills/code-golang-docker/references/service-runtime.md](../skills/code-golang-docker/references/service-runtime.md) | Dockerfile stages, env configuration, `ENVIRONMENT` | `code-golang-docker` |
| [skills/code-general-documentation/references/agent-instructions.md](../skills/code-general-documentation/references/agent-instructions.md) | How Claude Code and Codex load instructions; knowledge vs rules vs procedures | `code-general-documentation` |
| [skills/developer-subagents/references/developer-subagents.md](../skills/developer-subagents/references/developer-subagents.md) | Developer subagents compared; incidents behind the lead's review rules | `developer-subagents` |
| [skills/developer-subagents/references/lead-method.md](../skills/developer-subagents/references/lead-method.md) | The lead's method: principles, hard steps, watching and stopping runs, verifying a step, PRs and the owner, the machine, rule conflicts | `developer-subagents` |
| [skills/rule-review/references/benchmark.md](../skills/rule-review/references/benchmark.md) | Rule reviewers against one compliance reviewer on 14 known issues | `rule-review` |
