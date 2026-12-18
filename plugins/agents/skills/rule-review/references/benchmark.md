---
summary: Rule reviewers against a single compliance reviewer on a change with 14 known issues
rules: ../SKILL.md
updated: 2026-12-18
---

# Rule review benchmark

A real change replayed, scored against the issues a review found before merge: a Go service moving live data to a
ConnectRPC stream kept in Redis (69 files, about 4,500 added lines). The 14 known issues:

| ID | Issue | Severity |
| --- | --- | --- |
| K1 | After Redis loses its keys, versions restart at 1 and every instance drops new states | blocker |
| K2 | The version is stored twice: in the JSON and in its own key | major |
| K3 | Storage mappers allocate a slice, then overwrite it with nil | major |
| K4 | The decision record says refused reports are logged; the code does not log them | major |
| K5 | A test with no assertion cannot fail | major |
| K6 | A test was loosened (20 parallel writers to 5) without recording why | major |
| K7 | The issue still requires a command the change dropped | major |
| K8 | A handler ignores a missing call info and can panic | minor |
| K9 | Error texts are literals, not sentinels | minor |
| K10 | Names left over from a rename | minor |
| K11 | `append(nil, ...)` instead of `slices.Clone`; a field only a test reads | minor |
| K12 | Missing doc comments | minor |
| K13 | A new package has no `<package>.go` | minor |
| K14 | A test image pinned by tag; unnamed numbers in a test script | minor |

## Results

One run of each reviewer on one change (cg-map PR #856 before its review fixes, range `a4888892..6aef018d`).

| Reviewer | Known issues found | Other findings |
| --- | --- | --- |
| One compliance reviewer, Sonnet, all rule sources | 5: K4, K7, K8, K10 (part), K14 (part) | 2, both plausible on reading |
| `run-rule-reviews.sh`, Junie Lite, 7 lists | 2: K4, K9 | 62: 20 about inline expressions and 10 about ignored `Close` errors in tests |
| Rule reviewers, Sonnet, the same 7 lists | 3: K5, K12, K13 | 15: 4 about code the change did not touch |
| One compliance reviewer, Sonnet, with the design questions | 3: K1, K2, K7 (part) | 3, all plausible |
| All four together | 11 | |

## What it shows

One change and one run each, so read these as signs, not rates: two runs of the same reviewer found different issues.

- The reviewers found different issues: each found some the others missed. The first three together found 9 of 14;
  with the design questions run, 11. Run rule
  reviewers and the whole-change review together; neither replaces the other.
- The model decides the noise: Junie Lite returned 62 other findings, Sonnet 15 on the same lists. Verify every finding
  before it goes to a developer.
- A rule in a list is not enough. K2 (GEN-5) and K11 (GO-CONV-6) were in the lists and still missed.
- No rule reviewer found a design fault. With the design questions added to `compliance-review` (stored data on a
  reset, each fact stored once, rollback, loosened tests, claims), one run found K1, the blocker, citing the question
  about a lost store, and K2. It still missed K6, the loosened test, and found fewer of the small issues than the first
  run of the same reviewer.
- The 14 known issues come from an earlier review of the same change that also had the owner's earlier review comments;
  it is the source of the answer key, not a fourth row to compare.
