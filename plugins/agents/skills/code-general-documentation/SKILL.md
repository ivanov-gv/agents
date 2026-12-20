---
name: code-general-documentation
description: How to write README.md, AGENTS.md/CLAUDE.md, docs/ and wiki pages for a project. Read before creating or editing project documentation, a wiki or agent instructions.
---

# Documentation

## Rules

- **DOC-1** Take the parts and their order from the subject: steps of a journey, stages of work, components from small to large.
  Do not force one template on different subjects.
- **DOC-2** Explain outcomes, not history: no dated paragraphs, timelines or "later" stories. An incident keeps what happened
  and the rule it led to. Keep a date only when it is the fact itself.
- **DOC-3** Before writing a new document that holds product decisions, show the owner the headings in order and the idea behind
  them. A wrong split is cheap to fix in a list of headings.
- **DOC-4** README: Write for humans who have never seen the project before.
- **DOC-5** README: Include diagrams, examples, and links to external resources where helpful.
- **DOC-6** README: Keep sections self-contained — a reader should be able to understand a section without reading the entire document.
- **DOC-7** README: Do not duplicate code or configuration that can be found in the source. Reference file paths instead.
- **DOC-8** The root AGENTS.md is a short map, about 60–100 lines. Include a repo map of top-level directories, what each owns,
  and which rules apply there; exact setup, verify, test, and build commands (agents must not invent others); the few
  must-follow hard rules, each with its reason (e.g. never edit generated files; never skip or weaken a failing test); and
  routing directions such as "When changing X, read docs/X.md first." Point to knowledge; do not paste it. In a repository
  without code, such as a wiki, follow the steps of the work instead of this list, and keep the hard rules.
- **DOC-9** AGENTS.md: Do not put general, cross-project conventions in project instructions. Personal conventions come from this plugin;
  project language rules live in `docs/engineering/<lang>.md`. Claude gets them through `.claude/rules` with `paths`;
  Codex through links from the root AGENTS.md. Check compliance with a reviewer agent and enforce with linters, git
  hooks and CI; an agent hook is an extra layer, never the only check.
- **DOC-10** AGENTS.md: Never copy a rule into nested AGENTS.md files. A session started in a subdirectory still loads the root file, so a
  rule for the whole repository goes there as one summary line and a link. State it once. A nested AGENTS.md holds only
  what is different about that directory; add one only when something is. No import or "see the root" line is needed.
- **DOC-11** AGENTS.md: A link is not delivery: Codex sees the text only if the agent opens it. Inline what must always hold in the hard
  rules, within the size limit, or make it a check.
- **DOC-12** AGENTS.md: Prefer enforcement over prose: if a rule can be a linter, test, or CI check, make it one and delete the sentence.
- **DOC-13** AGENTS.md: Do not generate AGENTS.md wholesale with an LLM: generated files made agents worse
  ([evidence](references/agent-instructions.md#evidence)). An agent may draft one only if the owner decides each
  rule and edits the text.
- **DOC-14** AGENTS.md: Be concise — every line consumes context window. Prefer terse rules to verbose explanations.
- **DOC-15** AGENTS.md: Be prescriptive — write rules the agent can follow mechanically ("use X", "never do Y"), not vague advice
  ("consider using X").
- **DOC-16** AGENTS.md: Include code examples for patterns that are hard to describe in words.
- **DOC-17** AGENTS.md: Do not repeat information that is obvious from the code itself (e.g. listing every file). Inner directory layouts and
  vocabulary belong in the README or the code; a suppression policy belongs in the linter's config.
- **DOC-18** AGENTS.md: Add a line only if an agent would get something wrong without it and no check catches it. If one rule change touches
  several AGENTS.md files, the rule is in the wrong place.
- **DOC-19** AGENTS.md: Keep one source for each rule. Generate a copy only when a tool requires its own format (`paths` frontmatter), check
  it for drift, and never generate into AGENTS.md. Do not write metadata nothing reads, such as content hashes.
- **DOC-20** AGENTS.md: A new rule replaces what it contradicts: search the existing guidelines and fix the older wording in the same change.
- **DOC-21** AGENTS.md: Say exactly what enforces a rule: name the check and what it misses. A rule only a reviewer reads is reviewed, not
  enforced.
- **DOC-22** AGENTS.md: Verify loading instead of assuming it: run `codex debug prompt-input` from a subdirectory; Claude Code reports
  `AGENTS.md loaded: …` at session start.
- **DOC-23** AGENTS.md: Never commit `AGENTS.override.md` or personal settings (`CLAUDE.local.md`, `.claude/settings.local.json`).
- **DOC-24** AGENTS.md: One concept per file, linked with ordinary relative Markdown links; keep a docs index.
- **DOC-25** AGENTS.md: Keep each fact in one place and link to it instead of duplicating it.
- **DOC-26** AGENTS.md: Update docs in the same change as the behavior they describe. Outdated instructions are worse than no docs.
- **DOC-27** AGENTS.md: An instruction to update docs is not a check: add a link check to CI so routes and links keep resolving.
- **DOC-28** Wiki: Keep wiki drafts in separate draft files; never write a draft into an existing page.

## Background

### DOC-1: any document for humans

This covers README.md, docs/ and wiki pages. Show the idea, then expand it, like zooming in on a map. A reader can stop
at any point and still have the whole picture.

1. **The idea**: what this is and why it matters, in 1-3 sentences.
2. **The whole**: a short list, a diagram or a sketch of all the parts.
3. **Shared rules**, if any: what holds for every part.
4. **Each part**, in the same order as in the whole: what it is and how to tell it's right (a success line, things to
   check, a limit).
5. **Exceptions and edge cases** go last, inside their part.

### DOC-4: README.md

README is the entry point for anyone reading the project. A typical structure, to adapt to the project:

1. **Title and one-liner** — Project name and a single sentence describing what it does.
2. **TL;DR / Table of contents** — All the parts at a glance: a short list or a diagram. For long READMEs, make it a
   clickable table of contents so readers can jump to relevant sections.
3. **Requirements / Goals** — What the project must do. Functional and non-functional requirements.
4. **Solution details** — How the project works: interface, backend, algorithms, deployment. Explain the "why" behind
   non-obvious design decisions.
5. **Ways to improve** — Known limitations and future directions.

### DOC-8: AGENTS.md

AGENTS.md is the canonical entry point for coding agents: Codex reads it natively and Claude Code reads it as project
instructions. If a `CLAUDE.md` is needed, it contains only `@AGENTS.md` plus Claude-only notes. Background on loading
and evidence: [agent instructions](references/agent-instructions.md).
