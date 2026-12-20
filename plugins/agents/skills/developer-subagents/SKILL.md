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

1. Run `scripts/dev-availability.sh` before sessions/long steps. `--models` replaces defaults (unique, in order, max 4
   parallel); output: call status and redacted `agy` usage.
2. Follow the user's or project's developer and model preferences, including any provider-diversity rule. Otherwise,
   choose from the availability result and `scripts/scoreboard.sh summary`, not a ranking prescribed by this skill.
3. Record every step with `scripts/scoreboard.sh add`, including repository, issue/step, lead harness, developer tool,
   model, effort, rounds, minutes, quota, verdict and useful notes. Its default file is `~/.agents/scoreboard.tsv`;
   `AGENTS_SCOREBOARD` selects a shared alternate path.
4. Compare time to an approved result, including review rounds. Use `summary --repo <owner/name>` and optionally
   `--since <YYYY-MM-DD>` to compare the relevant work; a fast first pass needing several rounds loses.
   `migrate` appends; running it twice duplicates rows. `summary` omits verdict-less rows from approval share.

## How to run

The runners in [scripts/](scripts/) give the developer [developer-rules.md](developer-rules.md) plus the `## Rules` of
the skills that `RULE_PATHS="<paths the step touches>"` selects by their globs and of those named in `SKILLS`
([select-rules.mjs](scripts/select-rules.mjs)), and name them in the task. Set one of them on every run: the rules then
reach the developer whether or not it loads skills. Runners commit as `AGENTS_AUTHOR_ENV` (default
`~/.agents/author.env`; [example](author.env.example)) and log to `$AGENTS_LOG_DIR/<log-name>.log` (default
`~/.agents/logs`, outside the worktree).

- opencode: `scripts/run-opencode.sh <worktree> <model> <log-name> "<task>"` (`OPENCODE` overrides the binary path,
  often `~/.opencode/bin/opencode`). Review round: `opencode run --auto --session <id> --model <model> "<notes>"`,
  with the ID from `opencode session list` in the worktree.
- Antigravity: `MODEL=gemini-4-carbon-<effort> scripts/run-agy.sh <worktree> <log-name> "<task>"`; review round with
  `RESUME=<conversation id>`. The rules go in a git-excluded GEMINI.md, which its subagents load too.
- Claude Code: `MODEL=<model> scripts/run-claude.sh [--resume] <worktree> <log-name> "<task>"`, any `claude --model`
  value (default `claude-sonnet-5-5`). Never start a Claude developer with the Agent tool: it runs in the lead's
  directory, not the worktree.
- Junie: `scripts/run-junie.sh [--resume] <worktree> <log-name> "<task>"`; for a review round say "one new commit on
  top; do not amend". Resume takes the worktree's newest indexed session; it requires `jq`.
- One worktree per task. Parallel runs share local CPU and memory through the checks they run.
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
- Hard stop at 60 minutes: kill by PID, review, resume with a narrower brief. No commit after an hour means the step
  was too big.
- When a developer stops mid-step (quota, crash), commit or stash its work, then re-split what is left. Handing "the
  rest" to the next developer as one step repeats the mistake.

## Write the task

- Name the issue, the files and docs to read, the exact scope, and what is out of scope.
- Name the checks to run and the failure proofs you expect: each new test must fail without its change, shown on a
  scratch copy outside the worktree.
- Say "commit, do not push", and the commit message.
- Point to the project's AGENTS.md and guidelines; the developer follows them too.
- When a file has a line budget, say which lines the task may change; developers shorten other rules to make room.
- Name the skills the step needs in the one-line task ("Use the skills code-general, code-golang-errors,
  code-golang-structure, code-golang-conventions and code-golang-testing. Read .build/brief.md first."). Junie's
  capability filter reads only the task text and hides the skills it judges irrelevant.
- Put a long brief in a git-ignored file in the worktree (e.g. `.build/brief-<n>.md`) and pass a one-line task telling
  the developer to read it first; long Junie command-line tasks can crash.

## Review by evidence

- Read the diff, not the report. Break a scratch copy to confirm each new test fails without its change.
- Read the full output of failures, never a truncated line.
- Check the change against the project's rules and the request: green checks do not prove that a merge kept every
  change or that the design matches the owner's model.
- Check your own review notes against the same rules before you send them. A convenient fix you suggest can break a
  rule the task itself stated.
- Run a fresh compliance reviewer (`compliance-review`) before the PR. It finds real gaps the developer called done. In
  Claude Code: the Agent tool with `agents:compliance-reviewer` and a `model` per call. Put the request and the rules
  in its prompt; nothing else reliably reaches a subagent
  ([how rules reach agents](references/developer-subagents.md#how-rules-reach-a-developer-and-its-subagents)).
- Recheck the result as the owner will see it. A preview for approval is the build dev will run (see `cicd-general`,
  approval is artifact identity); after merge, compare dev with the approved artifact and screenshots. A PR claim
  names the check that proves it on the real artifact.
- Confirm each new test runs in its project's test target: a test in a directory the target skips proves nothing.
- After each run, check that nothing changed outside the worktree: `git status` in other checkouts, new files under
  `~/.local` and `~/.config`, replaced tools or extensions. Revert and report anything you find.

## Recurring faults to look for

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

- Watch every run with `scripts/watch-dev.sh <log>` and bound it with `scripts/hard-stop.sh <worktree> <HH:MM>`; how
  to stop each CLI is in the [lead method](references/lead-method.md). A stuck run: kill by PID, resume the session.
- Watch every open PR too (lead method).
- Run heavy or real checks yourself (browser suites, workflow runs, dispatches on CI) when the developer or the
  machine cannot.
