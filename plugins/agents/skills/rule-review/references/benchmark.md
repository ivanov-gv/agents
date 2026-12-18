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

| Reviewer | Known issues found | Other findings |
| --- | --- | --- |
| One compliance reviewer, Sonnet, all rule sources | 5: K4, K7, K8, K10 (part), K14 (part) | 2, both plausible |
| `run-rule-reviews.sh`, Junie Lite, 7 lists | 2: K4, K9 | 64, mostly style noise |
| Rule reviewers, Sonnet, the same 7 lists | 3: K5, K12, K13 | about 20; 4 outside the change |
| All three together | 9 | |

## What it shows

- Narrow lists find different issues, not more: each reviewer found a set the others missed, and together they found
  9 of 14. Run rule reviewers and the whole-change review together; neither replaces the other.
- The model decides the noise. Junie Lite flagged every inline expression and every ignored `Close` in a test; read its
  findings as candidates and verify each one. Sonnet reviewers returned few findings, most of them real.
- A rule in a list is not enough. K2 (GEN-5) and K11 (GO-CONV-6) were in the lists and still missed.
- No rule reviewer finds a design fault. K1, K2 and K6 need the whole-change question "what happens to stored data on
  reset, and is each fact stored once?"; that is the whole-change reviewer's checklist, not a rule list.
- The single reviewer that originally found all 14 knew the owner's earlier review comments; the reviewers here had
  only the written rules.
