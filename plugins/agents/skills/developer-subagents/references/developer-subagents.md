---
summary: Measured comparison of developer subagents (opencode models, Junie, Antigravity) and the incidents behind the lead's review rules.
rules: ../SKILL.md
updated: 2026-12-19
---

# Developer subagents: background

Measured in one monorepo (JavaScript, Python, Go, GitHub Actions) from November 2026, with Claude Code as the lead.
The sample is small; re-measure on your own work.

## How the developers compare

The score is the time from the first prompt to a result the lead would approve, including review rounds. The owner's
words: "I'm not interested in fast but incorrect outputs."

**A small task** (a test that every external action has one ref across workflows, with a failure proof):

| Developer | Rounds | Time to approval | Notes |
| --- | --- | --- | --- |
| opencode `big-pickle` | 1 | 121 s | Most thorough: walked every `uses:`, including job level. |
| opencode `deepseek-v4.1-flash-free` | 1 | 172 s | Correct, slower. |
| Junie `junie-lite` | 2 | 186 s | Correct but repeated each file per use until round 2. |
| opencode `glm-5.3-flash-free` | 2+ | not approved after 227 s | Compact, but missed job-level `uses:`. |
| opencode `minimax-m3.1-flash-free` | 0 | failed | Read two files and stopped. |

**A hard task** (a cascade merge across workflows, tests, docs and a decision record, with strict resolution rules):
all three passed lint and every check on the first pass; the faults showed only when the content was read against the
rules.

| Developer | Rounds | Time to approval | First-pass fault |
| --- | --- | --- | --- |
| opencode `glm-5.3-flash-free` | 1 | 452 s | none |
| Junie `junie-lite` | 2 | 448 s | silently dropped a change from the target branch |
| opencode `big-pickle` | 2 | 674 s | stale contract rows in an architecture doc |

## How rules reach a developer and its subagents

Measured with a test rule given through one channel at a time, checked in a file the main agent wrote and one its
subagent wrote.

| Harness | Reaches the main agent | Also reaches its subagents |
| --- | --- | --- |
| Claude Code | prompt, `--append-system-prompt`, an agent definition's body | an agent definition's body; the prompt of the Agent call |
| Junie | prompt, `--system-prompt`, `--ide-guidelines` file | project `AGENTS.md` or `.junie/guidelines.md` (Junie has no built-in subagent; it starts another CLI) |
| Antigravity | prompt | project `AGENTS.md`, `GEMINI.md` (`invoke_subagent` subagents) |

- A prompt or a flag reaches only the agent it is given to; a file the harness loads by default reaches every agent
  started in that folder.
- Junie's `--guidelines-filename` replaces the project's AGENTS.md; `--ide-guidelines` adds to it.
- Claude Code does not pass a project CLAUDE.md to a subagent, and a format rule in CLAUDE.md did not change the main
  agent's output with Haiku or Sonnet. Claude Code does not load AGENTS.md at all. Path-scoped `.claude/rules` load
  when a matching file is read, not when a new one is created.
- Antigravity's `.agents/rules` and `.agent/rules` folders did not load.
- `agy` loads only the root AGENTS.md and retries sandbox-blocked commands with `BypassSandbox`; check outside-worktree
  state after each run. Default to medium effort, high after a failure, and low for mechanical steps.
- So each runner delivers the developer rules and the skills chosen by `RULE_PATHS` and `SKILLS` through the channel
  above: Junie's `--ide-guidelines` file, Claude's `--append-system-prompt-file`, a GEMINI.md for Antigravity (excluded
  in the repository's shared `info/exclude`, removed after the run; the runner stops if the project has its own), and
  the message for opencode. With the rules selected, Junie quoted GEN-8 and GO-ERR-3 word for word without opening a
  file; without them it answered that it had none.
- A Claude Code subagent started with the Agent tool runs in the lead's directory, so a Claude developer runs as
  `claude -p` inside the worktree (`run-claude.sh`). `--model` picks the model; with the Agent tool, `model` picks it
  per call, and each subagent reported the model it was given. The lead's own model is the session's (`claude --model
  opus` or `/model`); an Agent call without `model` inherits it, `agents:compliance-reviewer` included.
- `run-claude.sh` denies the Agent tool, `git push` and the agent CLIs; the user's deny rules also apply. Other Bash
  commands are allowed, so the worktree is not a sandbox: check after each run that nothing changed outside it.

A read-only Codex reviewer works from files: save `git diff <base>...HEAD > .build/review.diff` and the task brief in
the worktree and point it at both. Its sandbox may lack network and block git subprocesses, so run heavy checks
yourself.

## Runner lifecycle and commit messages

Each runner starts `hard-stop.sh` for its worktree and stops/reaps it on exit. Runner-started watchdogs wait until the
deadline or developer exit, even after a commit; manual invocations retain their stop-on-commit behavior.
`RUN_LIMIT_MINUTES` sets the deadline in minutes (default `60`; `0` disables it); invalid values stop the run before the
CLI starts. If GNU `date -d` is unavailable, the runner warns and continues without a watchdog.

If `COMMIT_MESSAGE_FILE` is set, a relative path resolves from the runner's launch directory; the runner requires a
readable file and records `HEAD` before the CLI starts. After the run it checks each new commit's subject and full body
(with blank lines normalized) against that file, warning once per mismatch as
`COMMIT-MESSAGE: <hash>: <difference>`. `FIX_COMMIT_MESSAGE=1` amends the message to the file's full text only when
exactly one new commit exists and there are no staged changes, keeping the run's author and committer identity. With
staged changes it warns and leaves the commit and index untouched. Older commits are outside the range.

Headless agy runs are edit-only; the lead commits. Git fails inside agy's sandbox on this machine, and granting
`command(git)` would also allow push, so the runner does not grant Git permissions.

## Scoreboard notes

`scoreboard.sh migrate` appends, so running it twice duplicates rows. `summary` leaves verdict-less rows out of the
approval share. The default file is `~/.agents/scoreboard.tsv`; `AGENTS_SCOREBOARD` selects a shared alternate path.
Parallel runs share local CPU and memory through the checks they run. The runners' `hard-stop.sh` watchdog stops a
run at the deadline or when the developer exits.

## Incidents behind the rules

- **Line budgets:** under a 100-line AGENTS.md limit, a developer shortened rules it did not own (ownership lines,
  invariants, the word "only" in a privacy rule) in four separate rounds.
- **Out-of-tree changes:** to get past a tool's schema error, a developer replaced the owner's `gh act` extension with a
  build of an unmerged third-party PR, then wrote docs pinning it. Another run added a `.pth` file under `~/.local` to
  reach packages in `/tmp`. Both were found only by checking the machine after the run.
- **Hangs:** a run stalled for six hours after starting a full browser suite in the background against its task; the
  process stayed alive and the log stopped growing. Another, started with `&`, finished unnoticed for five hours.
- **Long loops:** a geometry fix took seven hours of extract-and-debug cycles; one study script ran for almost two hours
  at full CPU.
- **Extra decision records:** a developer added a second decision record for a follow-up and renumbered the stack.
- **The lead's own notes:** a review note suggested pulling a moving image tag to read its label. That broke the CD
  rule of the time (only release or commit tags; test runs got an exception later), which the task itself stated. The
  compliance reviewer caught it.
- **Junie faults:** CSS features no browser supports, a test that tested its own copy of the logic, failures called
  "pre-existing" without running them on the base branch, app behaviour loosened so its own test passed.
- **Junie sessions:** version 26.11.3 resumed a non-interactive session using its indexed session ID and recalled prior
  context. Four cold rounds on cg-map #620 took about 65 minutes. Check model access after updates; available models
  depend on the account.
- **Long briefs and logs:** a roughly 6 KB Junie task with a 3 KB system prompt segfaulted twice, while a 4 KB task ran.
  A run that could read its own in-project log looped on its contents. Use ignored brief files and logs outside the project.
- **Independent review:** a developer launched Codex six times to satisfy a project's review instruction. The lead owns
  review; developers must not launch agent CLIs. A read-only Codex reviewer may lack network and fail git subprocesses,
  so provide the saved diff and brief and run heavy checks as lead.
- **Unsized steps after a compaction:** the lead briefed a 57-file migration step as "finish everything", with no time
  box, red list or commit per step. A Codex run stopped three times with partial work, then hit its quota. Junie ran
  2.5 hours with no commit, including two full browser suites, and the first commit was blocked by a lint hook. The
  limits were in the lead's own notes, and the summary after compaction kept only the commands. A per-machine Claude
  Code `PreToolUse` hook on Bash that prints the brief checklist when a runner starts puts the limits back in
  context. The plugin ships it as the `brief-checklist` hook.
- **Hidden skills:** Junie reported the Go skills "unavailable" in four runs and wrote Go without them. Its capability
  filter, a model call at task start, reads only the task text and hides the skills it judges irrelevant; with the
  one-line task "Read .build/brief.md first" it kept 5 of 120 capabilities. Its copy of this plugin was also three
  releases old. Naming the skills in the task line, and syncing every harness's copy on each release, address both.
