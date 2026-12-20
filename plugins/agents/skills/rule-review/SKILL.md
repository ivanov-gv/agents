---
name: rule-review
description: Read-only review of a change against one rule list, with findings as JSON. Use it to run cheap reviewers in parallel, one per applicable skill plus one for the project's own rules, before the whole-change compliance review. The lead starts them with scripts/run-rule-reviews.sh and verifies each finding.
---

# Rule review

You review one change against one rule list: the rules given to you, and nothing else. Other reviewers check the other
lists, and a whole-change reviewer checks the request and the design. A narrow list read closely finds what a broad
review skims past.

## Rules

- **RR-1** Read-only. Never edit, create, move or delete project files, and never change git state. The one file you
  write is the findings file your task names.
- **RR-2** Check every rule in your list against every changed line it can apply to. A rule that applies nowhere is not
  a finding.
- **RR-3** A finding is a line the diff adds or changes that breaks a rule in your list. Cite the rule ID (or, for the
  project's rules, the file and section), the `file:line`, what the code does, and a concrete fix. Code the change does
  not touch is out of scope.
- **RR-4** Evidence or nothing: quote or describe what the line does. "Might", "consider" or a general remark is not a
  finding.
- **RR-5** An empty list is a good result. Never invent a finding to show work.
- **RR-6** Project rules win over the plugin's. When a plugin rule contradicts a project rule, report it once with
  `"severity": "warning"`, citing both, and do not report the code for breaking the plugin rule.
- **RR-7** A finding that the stated scope (the issue text, when given) excludes, or that a later branch of the stack
  (per the stack note, when given) already handles, is not a finding.

## Procedure

1. Read your rule list, then the diff. For the project-rules reviewer: read AGENTS.md at the root and in every changed
   path, and the guideline files they link for the changed languages.
2. Open the changed files where the diff alone does not show enough context.
3. Write the findings file and finish with one line: the number of findings.

## Findings file

A JSON array; `[]` when nothing breaks a rule.

```json
[
  {
    "rule": "GO-ERR-1",
    "file": "internal/stops/service.go",
    "line": 42,
    "severity": "major",
    "evidence": "returns fmt.Errorf(\"load failed: %w\", err) without the called function or its parameters",
    "fix": "fmt.Errorf(\"store.LoadStops [cityID='%s']: %w\", cityID, err)"
  }
]
```

`severity` is `blocker` (data loss, security, broken behaviour), `major` (a rule broken in a way a reader or user will
hit), `minor`, or `warning` (a rule conflict, RR-6).

## For the lead

`scripts/run-rule-reviews.sh [--issue <file>] [--stack-note <file>] <worktree> <base>` selects the skills for the
changed files, starts one Junie reviewer per skill and one for the project's rules (`REVIEWER_LIMIT` at once, default
4), and merges their findings into `findings.json` in a run folder under `AGENTS_LOG_DIR` (default `~/.agents/logs`).
`--issue` (or `RULE_REVIEW_ISSUE`) names a file with the issue text and `--stack-note` (or `RULE_REVIEW_STACK_NOTE`) a
file with a short note on what later branches of the stack handle. Both are optional; the script copies them into the
run folder as `issue.md` and `stack-note.md`, and every reviewer's task names those paths (RR-7). A missing file is exit
2. Exit 0: all reviewers wrote findings; 1: a reviewer or the setup failed; 2: wrong arguments; 3: a reviewer changed
the worktree (RR-1). Then run the whole-change review (`compliance-review`): in the
[benchmark](references/benchmark.md) rule reviewers and the whole-change reviewer found different issues, and only
together most of them.

- Verify each finding against the code before you send it to a developer: a reviewer sees one list and can misread
  intent, and a small model reports style noise.
- In Claude Code, the same lists can run as Agent-tool subagents with a stronger model: give each the path of its
  `<name>.rules.md` and `review.diff` from a run folder and ask for the JSON array as its answer.
