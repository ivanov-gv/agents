#!/bin/sh
set -u

usage() {
  printf 'Usage: %s [--issue <file>] [--stack-note <file>] <worktree> <base>\n' "$0" >&2
  exit 2
}

issue_file=${RULE_REVIEW_ISSUE:-}
stack_note_file=${RULE_REVIEW_STACK_NOTE:-}
positional_count=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --issue|--stack-note)
      [ "$#" -ge 2 ] || usage
      if [ "$1" = --issue ]; then issue_file=$2; else stack_note_file=$2; fi
      shift 2
      ;;
    -*) usage ;;
    *)
      positional_count=$((positional_count + 1))
      if [ "$positional_count" -eq 1 ]; then worktree=$1; else base=$1; fi
      shift
      ;;
  esac
done
[ "$positional_count" -eq 2 ] || usage

for context_file in "$issue_file" "$stack_note_file"; do
  if [ -n "$context_file" ] && [ ! -f "$context_file" ]; then
    printf 'Context file not found: %s\n' "$context_file" >&2
    exit 2
  fi
done

reviewer_limit=${REVIEWER_LIMIT:-4}
case "$reviewer_limit" in
  ''|*[!0-9]*)
    printf 'REVIEWER_LIMIT must be a positive integer: %s\n' "$reviewer_limit" >&2
    exit 2
    ;;
esac
if [ "$reviewer_limit" -le 0 ]; then
  printf 'REVIEWER_LIMIT must be a positive integer: %s\n' "$reviewer_limit" >&2
  exit 2
fi

script_dir=$(cd "$(dirname "$0")" && pwd) || exit 1
rule_review_dir=$(cd "$script_dir/.." && pwd) || exit 1
rule_review_skill="$rule_review_dir/SKILL.md"
select_rules_script="$rule_review_dir/../developer-subagents/scripts/select-rules.mjs"

if [ ! -d "$worktree" ]; then
  printf 'Worktree not found: %s\n' "$worktree" >&2
  exit 1
fi
worktree=$(cd "$worktree" && pwd) || exit 1
if ! git -C "$worktree" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  printf 'Not a git worktree: %s\n' "$worktree" >&2
  exit 1
fi
if ! command -v junie >/dev/null 2>&1; then
  printf 'junie not found\n' >&2
  exit 1
fi

if [ -n "${AGENTS_LOG_DIR:-}" ]; then
  log_root=$AGENTS_LOG_DIR
elif [ "${HOME+x}" = x ]; then
  log_root="$HOME/.agents/logs"
else
  printf 'HOME is unset and AGENTS_LOG_DIR was not provided\n' >&2
  exit 1
fi
if ! mkdir -p "$log_root"; then
  printf 'Cannot create log directory: %s\n' "$log_root" >&2
  exit 1
fi
log_root=$(cd "$log_root" && pwd) || exit 1

timestamp=$(date '+%Y%m%d-%H%M%S') || exit 1
run_directory="$log_root/rule-review-$timestamp"
suffix=0
while ! mkdir "$run_directory" 2>/dev/null; do
  if [ ! -d "$run_directory" ]; then
    printf 'Cannot create run directory: %s\n' "$run_directory" >&2
    exit 1
  fi
  suffix=$((suffix + 1))
  run_directory="$log_root/rule-review-$timestamp-$suffix"
done

record_worktree_state() {
  state_suffix=$1
  if ! git -C "$worktree" rev-parse HEAD > "$run_directory/head.$state_suffix"; then
    printf 'Cannot read HEAD in %s\n' "$worktree" >&2
    return 1
  fi
  if ! git -C "$worktree" status --porcelain --ignored > "$run_directory/status.$state_suffix"; then
    printf 'Cannot read git status in %s\n' "$worktree" >&2
    return 1
  fi
  diff_path="$run_directory/.diff-head.$state_suffix"
  if ! git -C "$worktree" diff --binary HEAD > "$diff_path"; then
    printf 'Cannot diff HEAD in %s\n' "$worktree" >&2
    return 1
  fi
  if ! cksum < "$diff_path" > "$run_directory/diff-head.$state_suffix"; then
    rm -f "$diff_path"
    printf 'Cannot checksum git diff in %s\n' "$worktree" >&2
    return 1
  fi
  rm -f "$diff_path"
}

if ! record_worktree_state before; then
  exit 1
fi
if ! git -C "$worktree" diff "$base...HEAD" > "$run_directory/review.diff"; then
  printf 'Cannot diff %s...HEAD in %s\n' "$base" "$worktree" >&2
  exit 1
fi
if ! git -C "$worktree" -c core.quotePath=false diff --name-only -z "$base...HEAD" > "$run_directory/changed.txt"; then
  printf 'Cannot list changed paths for %s...HEAD in %s\n' "$base" "$worktree" >&2
  exit 1
fi

verify_worktree_state() {
  if ! record_worktree_state after; then
    printf 'WARNING: cannot verify rule reviewers left the worktree unchanged (RR-1)\n' >&2
    return 1
  fi
  if ! cmp -s "$run_directory/head.before" "$run_directory/head.after" ||
      ! cmp -s "$run_directory/status.before" "$run_directory/status.after" ||
      ! cmp -s "$run_directory/diff-head.before" "$run_directory/diff-head.after"; then
    printf 'WARNING: a rule reviewer changed the worktree (RR-1); state differences follow:\n' >&2
    for state_name in head status diff-head; do
      diff -u "$run_directory/$state_name.before" "$run_directory/$state_name.after" >&2 || :
    done
    return 1
  fi
  return 0
}

if [ ! -s "$run_directory/changed.txt" ]; then
  printf 'No changed paths between %s and HEAD.\n' "$base"
  if ! verify_worktree_state; then
    exit 3
  fi
  exit 0
fi

if ! selection_output=$(cd "$worktree" && node "$select_rules_script" --paths-from "$run_directory/changed.txt" -- 2>&1 >/dev/null); then
  printf '%s\n' "$selection_output" >&2
  exit 1
fi
selected_line=$(printf '%s\n' "$selection_output" | awk '/^select-rules: / {selected_line = $0} END {print selected_line}')
case "$selected_line" in
  'select-rules: '*) selected_skills=${selected_line#select-rules: } ;;
  *)
    printf 'Could not read selected skills from select-rules output\n' >&2
    exit 1
    ;;
esac
project_guidelines_line=$(printf '%s\n' "$selection_output" | awk '/^project-guidelines:/ {project_guidelines_line = $0} END {print project_guidelines_line}')
case "$project_guidelines_line" in
  'project-guidelines: '*) project_guidelines=${project_guidelines_line#project-guidelines: } ;;
  '') project_guidelines= ;;
  *)
    printf 'Could not read project guidelines from select-rules output\n' >&2
    exit 1
    ;;
esac

printf '%s\n' "$selected_skills" | tr ' ' '\n' | sed '/^$/d' > "$run_directory/reviewers.txt"
printf 'project\n' >> "$run_directory/reviewers.txt"

sed '1,/^---$/d' "$rule_review_skill" > "$run_directory/rule-review-body.md" || exit 1
# Long Junie --task arguments can crash, so the context goes in files the reviewer reads.
context_note=
if [ -n "$issue_file" ]; then
  cp "$issue_file" "$run_directory/issue.md" || exit 1
  context_note="Read the issue (the stated scope) in $run_directory/issue.md first."
fi
if [ -n "$stack_note_file" ]; then
  cp "$stack_note_file" "$run_directory/stack-note.md" || exit 1
  context_note="$context_note Read the stack note (later branches of the stack that handle other findings) in $run_directory/stack-note.md first."
fi
if [ -n "$context_note" ]; then
  context_note="$context_note RR-7 applies."
fi
pending_pids=
pending_count=0
while IFS= read -r reviewer; do
  rules_file="$run_directory/$reviewer.rules.md"
  if ! {
    cat "$run_directory/rule-review-body.md" || exit 1
    printf '\n# Your rule list\n'
    if [ "$reviewer" = project ]; then
      printf "%s\n" "The project's own rules: AGENTS.md at the root and in each changed path, and the guideline files they link."
      if [ -n "$project_guidelines" ]; then
        printf 'Project guideline files: %s\n' "$project_guidelines"
      fi
    else
      node "$select_rules_script" --rules-only "$reviewer" || exit 1
    fi
  } > "$rules_file" 2> "$run_directory/$reviewer.rules.log"; then
    printf 'Cannot create rule list for reviewer %s\n' "$reviewer" >&2
    exit 1
  fi

  task="Review the change in $run_directory/review.diff (changed files in $run_directory/changed.txt) against your rule list. Write the findings to $run_directory/$reviewer.findings.json as the rule-review skill describes."
  if [ -n "$context_note" ]; then
    task="$task $context_note"
  fi
  # --model junie-lite is the smallest model, because reviewers run in parallel.
  junie --skip-update-check --model junie-lite --ide-guidelines "$rules_file" \
    --project "$worktree" --task "$task" > "$run_directory/$reviewer.log" 2>&1 &
  pending_pids="$pending_pids $!"
  pending_count=$((pending_count + 1))
  # shortcut: waits for a whole batch, not a free slot; a sliding window would finish sooner when one reviewer is slow.
  if [ "$pending_count" -ge "$reviewer_limit" ]; then
    for reviewer_pid in $pending_pids; do
      wait "$reviewer_pid" || :
    done
    pending_pids=
    pending_count=0
  fi
done < "$run_directory/reviewers.txt"
for reviewer_pid in $pending_pids; do
  wait "$reviewer_pid" || :
done

node - "$run_directory" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');

const runDirectory = process.argv[2];
const reviewers = fs.readFileSync(path.join(runDirectory, 'reviewers.txt'), 'utf8').trim().split(/\r?\n/);
const mergedFindings = [];
let hasErrors = false;

for (const reviewer of reviewers) {
  const findingsPath = path.join(runDirectory, `${reviewer}.findings.json`);
  let findings;
  let error;
  try {
    findings = JSON.parse(fs.readFileSync(findingsPath, 'utf8'));
  } catch (readOrParseError) {
    error = readOrParseError.code === 'ENOENT'
      ? 'findings file is missing'
      : `findings file is not valid JSON: ${readOrParseError.message}`;
  }
  if (!error && !Array.isArray(findings)) error = 'findings file is not a JSON array';

  if (error) {
    hasErrors = true;
    mergedFindings.push({reviewer, error});
    process.stdout.write(`${reviewer}: error (${error})\n`);
    continue;
  }

  for (const finding of findings) {
    const findingWithReviewer = finding && typeof finding === 'object' && !Array.isArray(finding)
      ? {...finding, reviewer}
      : {finding, reviewer};
    mergedFindings.push(findingWithReviewer);
  }
  process.stdout.write(`${reviewer}: ${findings.length} finding${findings.length === 1 ? '' : 's'}\n`);
}

const mergedFindingsPath = path.join(runDirectory, 'findings.json');
fs.writeFileSync(mergedFindingsPath, `${JSON.stringify(mergedFindings, null, 2)}\n`);
process.stdout.write(`${mergedFindingsPath}\n`);
if (hasErrors) process.exitCode = 1;
NODE
merge_status=$?

if ! verify_worktree_state; then
  exit 3
fi
exit "$merge_status"