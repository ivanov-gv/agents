#!/bin/sh
set -u

if [ "$#" -ne 2 ]; then
  printf 'Usage: %s <worktree> <base>\n' "$0" >&2
  exit 2
fi

worktree=$1
base=$2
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

if ! git -C "$worktree" status --porcelain > "$run_directory/status.before"; then
  printf 'Cannot read git status in %s\n' "$worktree" >&2
  exit 1
fi
if ! git -C "$worktree" diff "$base...HEAD" > "$run_directory/review.diff"; then
  printf 'Cannot diff %s...HEAD in %s\n' "$base" "$worktree" >&2
  exit 1
fi
if ! git -C "$worktree" diff --name-only "$base...HEAD" > "$run_directory/changed.txt"; then
  printf 'Cannot list changed paths for %s...HEAD in %s\n' "$base" "$worktree" >&2
  exit 1
fi

verify_worktree_status() {
  if ! git -C "$worktree" status --porcelain > "$run_directory/status.after"; then
    printf 'WARNING: cannot verify rule reviewers left the worktree unchanged (RR-1)\n' >&2
    return 1
  fi
  if cmp -s "$run_directory/status.before" "$run_directory/status.after"; then
    return 0
  fi
  printf 'WARNING: a rule reviewer changed the worktree (RR-1); status difference follows:\n' >&2
  diff -u "$run_directory/status.before" "$run_directory/status.after" >&2 || :
  return 1
}

if [ ! -s "$run_directory/changed.txt" ]; then
  printf 'No changed paths between %s and HEAD.\n' "$base"
  if ! verify_worktree_status; then
    exit 3
  fi
  exit 0
fi

set --
while IFS= read -r changed_path; do
  set -- "$@" "$changed_path"
done < "$run_directory/changed.txt"
if ! selection_output=$(cd "$worktree" && node "$select_rules_script" --paths "$@" -- 2>&1 >/dev/null); then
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

printf '%s\n' "$selected_skills" | tr ' ' '\n' | sed '/^$/d' > "$run_directory/reviewers.txt"
printf 'project\n' >> "$run_directory/reviewers.txt"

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

sed '1,/^---$/d' "$rule_review_skill" > "$run_directory/rule-review-body.md" || exit 1
pending_pids=
pending_count=0
while IFS= read -r reviewer; do
  rules_file="$run_directory/$reviewer.rules.md"
  if ! {
    cat "$run_directory/rule-review-body.md" || exit 1
    printf '\n# Your rule list\n'
    if [ "$reviewer" = project ]; then
      printf "%s\n" "The project's own rules: AGENTS.md at the root and in each changed path, and the guideline files they link."
    else
      node "$select_rules_script" --rules-only "$reviewer" || exit 1
    fi
  } > "$rules_file" 2> "$run_directory/$reviewer.rules.log"; then
    printf 'Cannot create rule list for reviewer %s\n' "$reviewer" >&2
    exit 1
  fi

  task="Review the change in $run_directory/review.diff (changed files in $run_directory/changed.txt) against your rule list. Write the findings to $run_directory/$reviewer.findings.json as the rule-review skill describes."
  junie --skip-update-check --model junie-lite --ide-guidelines "$rules_file" \
    --project "$worktree" --task "$task" > "$run_directory/$reviewer.log" 2>&1 &
  pending_pids="$pending_pids $!"
  pending_count=$((pending_count + 1))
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

if ! verify_worktree_status; then
  exit 3
fi
exit "$merge_status"