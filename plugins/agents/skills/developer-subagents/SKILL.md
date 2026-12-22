---
name: developer-subagents
description: Lead a developer subagent (Claude Code, Junie, Antigravity, opencode) that writes the code while you plan, review and verify. Use when the owner asks you to be the team lead and not write code, or when a coding task is big enough to delegate.
---

# Developer subagents

You are the team lead. The developer, another agent run from the shell, writes the code; you write the task, review the
result by evidence, and run the heavy checks. Merge only where the owner allows it. Measurements and incidents behind
these rules:
[developer subagents](references/developer-subagents.md).

## Which developer

1. Run `scripts/dev-availability.sh` before sessions/long steps. Default timeout: 45s;
  set `DEV_AVAILABILITY_TIMEOUT` to override. `--models` replaces defaults (unique, in order, max 4 parallel);
  output: call status and redacted `agy` usage.
2. Follow the user's or project's developer and model preferences, including any provider-diversity rule. Otherwise,
   choose from the availability result and `scripts/scoreboard.sh summary`, not a ranking prescribed by this skill.
3. Record every step with `scripts/scoreboard.sh add`, including repository, issue/step, lead harness, developer tool,
   model, effort, rounds, minutes, quota, verdict and useful notes.
4. Compare time to an approved result, including review rounds. Use `summary --repo <owner/name>` and optionally
   `--since <YYYY-MM-DD>` to compare the relevant work; a fast first pass needing several rounds loses
   ([scoreboard notes](references/developer-subagents.md#scoreboard-notes)).

## How to run

The runners pass [developer-rules.md](developer-rules.md) plus `## Rules` selected by touched-path globs in `RULE_PATHS`
and skill names in `SKILLS` ([select-rules.mjs](scripts/select-rules.mjs)); tasks name selected skills. Set one selector
every run so rules arrive independently of skill discovery. Commits use `AGENTS_AUTHOR_ENV` (default
`~/.agents/author.env`; [example](author.env.example)); logs use `$AGENTS_LOG_DIR/<log-name>.log` (default
`~/.agents/logs`, outside the worktree).

- opencode: `scripts/run-opencode.sh <worktree> <model> <log-name> "<task>"` (`OPENCODE` overrides the binary path,
  often `~/.opencode/bin/opencode`). Review round: `opencode run --auto --session <id> --model <model> "<notes>"`,
  with the ID from `opencode session list` in the worktree.
- Antigravity: `MODEL=gemini-4-carbon-<effort> scripts/run-agy.sh <worktree> <log-name> "<task>"`; review round with
  `RESUME=<conversation id>`. Rules go in an excluded GEMINI.md; headless agy is edit-only, and the lead commits.
- Claude Code: `MODEL=<model> scripts/run-claude.sh [--resume] <worktree> <log-name> "<task>"`, any `claude --model`
  value (default `claude-sonnet-5-5`). Never start a Claude developer with the Agent tool: it runs in the lead's
  directory, not the worktree.
- Junie: `scripts/run-junie.sh [--resume] <worktree> <log-name> "<task>"`; for a review round say "one new commit on
  top; do not amend". Resume takes the worktree's newest indexed session; it requires `jq`.
- `COMMIT_MESSAGE_FILE` checks new commit messages.
- One worktree per task.
- Start runs with your harness's background mode, which notifies you on exit. Never use `&` (no notification) and
  never a shell `timeout` (it kills the run).

## Size the step

Before the first run of a resumed or compacted session, re-read this skill: a summary keeps the commands, not the
limits.

- One brief is one step of 30-45 minutes of work. Split a big task before the first run; never brief "finish the
  rest".
- Each brief has a time box ("stop within 40 minutes, commit what works, report the rest"), the red list (the exact
  failing tests from your own run) and one fast check command. The developer never runs the full suite; you run it
  once before the PR.
- One commit per step. Review it as soon as it lands, before the next step starts.
- At the deadline, review and resume with a smaller brief.
- When a developer stops mid-step (quota, crash), commit or stash its work, then re-split what is left. Handing "the
  rest" on as one step repeats the mistake.

## Write the task

- Name the issue, exact files/docs to read, scope and exclusions.
- Name checks and failure proofs. Each new test must fail on a behavioral assertion in a scratch copy without the
  change, outside the worktree.
- Require fixtures copied from real records, preserving their shape and fields.
- Require each behavior-changing step to run one check on real data or the real artifact before commit (a browser for
  UI); require the report to name the check and result.
- Name the project's own fast test command, not a glob that may include browser tests.
- Say "commit, do not push", with the exact subject, body and allowed trailers; never add excluded trailers.
- Point to the project's AGENTS.md and guidelines; the developer follows them too.
- For a line budget, specify editable lines; do not shorten other rules to make room.
- Name needed skills in the one-line task ("Use the skills code-general, code-golang-errors, code-golang-structure,
  code-golang-conventions and code-golang-testing. Read .build/brief.md first."). Junie's capability filter reads task
  text only and hides the skills it judges irrelevant, so name the skills; `run-junie.sh` exposes the plugin skills
  with `--skill-location` and injects their rules.
- Put long briefs in a git-ignored worktree file (e.g. `.build/brief-<n>.md`) and pass a one-line task to read it first;
  long Junie command-line tasks can crash.

## Review by evidence

- Read the diff, not the report. Run each new test on a scratch copy without its change; require a behavioral
  assertion failure, not a setup failure.
- Read full failure output. Check the change against the request and project rules: green checks do not prove the merge
  kept every change or that the design matches the owner's model. Check your own review notes against those rules too: a
  convenient fix you suggest can break a rule the task itself stated.
- Before the PR, run a fresh read-only `compliance-review`: it finds real gaps the developer called done (it may run
  checks). In Claude Code, use the Agent tool with `agents:compliance-reviewer`, select a `model` per call, and include
  the request and rules, since nothing else reliably reaches a subagent (see
  [how rules reach agents](references/developer-subagents.md#how-rules-reach-a-developer-and-its-subagents)).
- Verify as owner: preview is the dev build (`cicd-general`); after merge compare dev with the approved artifact and
  screenshots, and name the real-artifact check in the report. A PR claim names the check that proves it on the real
  artifact.
- Confirm each new test runs in its project's test target; a skipped directory proves nothing.
- After each run, check other checkouts' `git status`, new files in `~/.local` and `~/.config`, and replaced tools or
  extensions. Revert and report outside-worktree changes.

## Recurring faults to look for

- Failure proofs must fail on a behavioral assertion, not "module not found" (a setup failure).
- Failure proofs skipped or called "implicit".
- Inverted conditions; silent defaults pointing at production.
- Other rules shortened or deleted to fit a line budget.
- A test adapted to a bug, or app code changed to make a test pass.
- "Already correct" claims when a real run failed.
- Stopping early, after reading files only.
- Tools installed, patched or replaced on the machine to get past an error.
- Extra decision records for a follow-up: ask for an outcome note in the existing one.

## Run setup

- Put the project's commit identity in the runners' author file; trailers such as a co-author go in the brief.
- Developers often cannot reach private package registries: run installs and pin bumps yourself, then tell the
  developer they are done.

## Keep runs healthy

- Watch with `scripts/watch-dev.sh <log>`; see the [lead method](references/lead-method.md) for shutdown.
- Watch every open PR too (lead method).
- Run heavy or real checks yourself (browser suites, workflow runs, dispatches on CI) when the developer or the
  machine cannot.
