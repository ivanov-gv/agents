---
name: developer-subagents
description: Lead a developer subagent (opencode, Junie) that writes the code while you plan, review and verify. Use when the owner asks you to be the team lead and not write code, or when a coding task is big enough to delegate.
---

# Developer subagents

You are the team lead. The developer, another agent run from the shell, writes the code; you write the task, review the
result by evidence, and run the heavy checks. Merge only where the owner allows it. Measurements and incidents behind
these rules:
[developer subagents](../../docs/agents/developer-subagents.md).

## Which developer

Score a developer by the time from the first prompt to a result you would approve, including every review round. A
fast first pass that needs three rounds loses.

1. **opencode with `opencode/big-pickle`: the default.** Fewest rounds, thorough, and its sessions make review rounds
   cheap.
2. **Another opencode model as a second opinion** on a risky change. Free models come and go: check `opencode models`
   first.
3. **Junie (`junie-lite`): fallback only.** It has silently dropped a required change. After a Junie update, re-check
   model access with a one-line task before assuming only `junie-lite` is available.
4. Avoid models that stopped without doing the task (`minimax-m3.1-flash-free`).
5. Re-measure on real work and keep your own record of the results.

## How to run

The runners in [scripts/](scripts/) prepend [developer-rules.md](developer-rules.md) to the task, write the log to
`$AGENTS_LOG_DIR/<log-name>.log` (default directory `~/.agents/logs`) and print the exit status, duration and log tail.
Never point `AGENTS_LOG_DIR` inside the worktree: a developer can read its own log and loop.

- opencode: `scripts/run-opencode.sh <worktree> <model> <log-name> "<task>"` (`OPENCODE` overrides the binary path).
  - opencode is often not on PATH (`~/.opencode/bin/opencode`). A review round continues the same session: find it
    with `opencode session list` in the worktree, then
    `opencode run --auto --session <id> --model <model> "<review notes>"`.
- Junie: `scripts/run-junie.sh <worktree> <log-name> "<task>"`. For a review round use
  `scripts/run-junie.sh --resume <worktree> <log-name> "<review notes>"`; say "one new commit on top; do not amend".
  Resume selects the newest indexed session for that worktree and fails if none exists; it requires `jq`.
- One worktree per task. Several opencode runs can run in parallel; the models are remote, but the checks they run use
  local CPU and memory.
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
- Put a long brief in a git-ignored file in the worktree (e.g. `.build/brief-<n>.md`) and pass a one-line task telling
  the developer to read it first; long Junie command-line tasks can crash.

## Review by evidence

- Read the diff, not the report. Break a scratch copy to confirm each new test fails without its change.
- Read the full output of failures, never a truncated line.
- Check the change against the project's rules and the request: green checks do not prove that a merge kept every
  change or that the design matches the owner's model.
- Check your own review notes against the same rules before you send them. A convenient fix you suggest can break a
  rule the task itself stated.
- Run a fresh compliance reviewer (`compliance-review`) before the PR. It finds real gaps the developer called done.
- Recheck the result as the owner will see it. A preview for approval is the build dev will run (see `cicd-general`,
  approval is artifact identity); after merge, compare dev with the approved artifact and screenshots. A PR claim
  names the check that proves it on the real artifact.
- Confirm each new test runs in its project's test target: a test in a directory the target skips proves nothing.
- For a read-only Codex reviewer, save `git diff <base>...HEAD > .build/review.diff` and the task brief in the
  worktree, point it at both, and run heavy checks yourself. Its sandbox may lack network and block git subprocesses.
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

- Export the commit identity the project requires (author, co-author) before starting a developer: its commits
  inherit the environment, and a later re-author is easy to forget.
- Developers often cannot reach private package registries: run installs and pin bumps yourself, then tell the
  developer they are done.

## Keep runs healthy

- A run whose log has not grown for 30 minutes is stuck: kill it by its PID (never by pattern), then resume the
  session (opencode or Junie).
- Check CPU with `ps` for runs that loop on long scripts; time-box exploratory work in the task.
- Run heavy or real checks yourself (browser suites, workflow runs, dispatches on CI) when the developer or the
  machine cannot.
