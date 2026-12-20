---
summary: The lead's working method around developer runs: principles, hard steps, watching, stopping, verifying, PRs and the owner, the machine, rule conflicts, a session
rules: ../SKILL.md
updated: 2026-12-19
---

# Lead method

The judgment around the runner scripts. The skill states the limits; this page explains how to apply them.

## Principles

- **A green check proves nothing until you know it can fail.** A test that stubs the code under test, a gate that
  ignores a return value and a stage never reached because an earlier one failed all show green. Ask what would turn
  the result red; prefer a failing test first.
- **Evidence over summaries.** A developer report can be wrong: the tests could not run (a tool missing from PATH), a
  commit came after a failed hook, a mutation proof was claimed but not run. Re-run the
  decisive command yourself and read exit codes and counts.
- **Developers never decide the product.** Put ownership boundaries in the brief. A developer that stops at one ("this
  is a bug in data/, I did not edit it") is right, and its report often names a real defect.
- **Say what you did not verify**, to the owner, in the PR.

## Plan the steps

- Order: moves and renames first, behaviour changes next, performance last.
- A hard step starts with an investigation whose deliverable is a written finding ("find why X, write it to
  `.build/findings.md`, change no production code"). Then brief the fix with the cause in it.
- Give the cause when you know it, a reference commit to imitate, and a number to reach ("the file under 60 s").
- At most three developers at once, in separate worktrees with ports that do not collide; check free memory and
  leftover processes first.
- After three review rounds on one step, change the developer or re-plan the step.

## Watch and stop

- `scripts/watch-dev.sh <log name>...` under a monitor, for every run: it prints STALL, FORBIDDEN (an agent CLI, a
  push, a skipped hook, a kill by pattern, a global install), LOOP, COMMIT, DIGEST and EXIT. Re-arm it when the monitor
  expires. A resumed Junie log replays its old EXIT line.
- `scripts/hard-stop.sh <worktree> <HH:MM>` stops the developer working in that worktree, and its child processes, at
  the deadline unless it commits or exits first.
- Check CPU with `ps` for runs that loop on long scripts, and time-box exploratory work in the brief.
- When the deadline you gave `hard-stop.sh` passes during the run's last verification, extend it once by ten minutes.
  After that, stop it, verify the worktree yourself and commit what stands, saying so in the commit and the PR.
- Stop by PID only: `pkill -f <pattern>` can match the lead's own shell, and waiting on `pgrep -f "<pattern>"` in the
  same command line matches itself and never ends.
- Killing the `opencode run` client does not stop its session: a background service keeps editing, testing and
  committing. Interrupt it with `opencode api POST /api/session/<id>/interrupt` (ids from `opencode session list`).
- Stop agy by the PID of its `agy --print` process for that worktree, never a bare `agy` (the owner's own session).
- After every stop, look for leftover test runners and browsers, and check free space in `/tmp`: a full tmpfs gave
  quota errors and false slowness.

## Verify a step

1. `git log`, `git status`, `git show --stat HEAD`: one commit, inside the scope, a clean tree.
2. Removed tests: compare test titles with the base (for example `git diff -U0 <base> | grep -E '^[-+]\s*(test|it)\('`).
   Each removal is a rename with the same assertion, or leaves with its retired file.
3. Run the decisive command and the red list yourself, then the project's own check.
4. Read the diff where a script flagged something, and look for the recurring faults the skill lists.
5. For UI, build it, take a screenshot and look at it: layout and paint bugs pass every test.
6. Measure timing yourself on a quiet machine, before and after; say plainly when there is no saving.

## PRs and the owner

- For phases of one Epic, use `gh stack` with one PR per phase so owner reviews do not pause the work. Push with
  fast-forward, and carry fixes upward with merges for pushed branches; an unpublished branch may be rebased. Wait
  until every PR of the stack is approved at its head, then merge the whole stack in one go (`gh stack merge`).
- In a stacked PR sequence, finish and freeze lower-level features that change shared files before developing dependent
  upper-level features.
- After every push, put all your open PRs under one monitor using
  `contribute watch <pr>... [--check "CI gate"]`: the required check's result with the names of failed jobs, the review
  decision, the merge state, and new comments and reviews. Re-arm it when it expires while a PR is open. On a failure,
  read the failed job's log at once. Merge only with the owner's approval at the current head and the required check
  green.
- Answer the owner's questions first, then stop: a question is not a go-ahead, and a plain "why?" asks for the
  reasoning, not for a change. Hold a recommendation unless the question shows a real flaw.
- Decide implementation details from the project's decisions and contracts, and record them in the PR. Ask only about
  what changes the product or invents a value: on the issue, with counts, named examples, two options and a
  recommendation. Record an answer given in chat on the issue before acting on it.
- GitHub timestamps are UTC. Find replies by the question comment's `created_at`, never by a time typed from the local
  clock.

## The machine

- Run worktree Git commands with an absolute path and an existence guard:
  `W=/absolute/path; test -d "$W" || exit 1; git -C "$W" ...`.
- Check free memory and disk before starting runs. On a laptop, one browser suite at a time; run the full suite when no
  developer is testing.
- When the harness stops background jobs for low memory, restart them one at a time without asking, and say what was
  stopped in your next update.
- Remove finished worktrees and scratch you no longer need; keep the files of running runs. Temporary folders can vanish
  at a reboot, so reproducible work uses committed inputs.
- Before a PR, build each touched project once with only the tools CI has on PATH: a lead-only tool (a Python virtual
  environment, a global binary) hides a missing build dependency.

## When a rule blocks a design

1. Restate the rule's intent and the failure it prevents. Distrust a workaround that keeps the wording and breaks the
   purpose.
2. Test the constraint instead of inferring it from documentation.
3. Look for the platform mechanism that serves the intent.
4. Make the exception as narrow as possible and enforce it in code or tests.
5. Record the rule, the constraint, the reasoning and the exact scope in the project's decision record as an outcome
   note, without changing the rule, and bring it to the rule's owner for approval.

## A session

1. Read the open issues and PRs, your notes from the last session, the worktrees, running processes and free memory.
2. Run the real checks on a clean worktree and save the red list.
3. Brief, start the developers, start the watchdog.
4. On COMMIT verify; on EXIT decide the next step; on STALL, LOOP or FORBIDDEN look, then stop by PID if it drifts.
5. Before you stop: push what can be pushed, back up the rest, remove worktrees and scratch, stop your own watchers,
   update the issues and your notes, and record each step as the skill's "Which developer" section says.
