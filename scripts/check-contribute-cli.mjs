#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptsDirectory = path.join(root, 'plugins/agents/skills/contribute-cli/scripts');
const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-contribute-cli-review-'));
const binDirectory = path.join(fixtureDirectory, 'bin');
const stateDirectory = path.join(fixtureDirectory, 'state');
const watchPrsScript = path.join(scriptsDirectory, 'watch-prs.sh');
const waitForScript = path.join(scriptsDirectory, 'wait-for.sh');
const jqFilters = {
  view: String.raw`"\(.state)\t\((.headRefOid // "none")[0:8])\t\(.reviewDecision // "none")\t\(.mergeStateStatus // "none")"`,
  checks: String.raw`([.[] | select(.name == env.WATCH_CHECK)] | first | .bucket // "none") as $required | [.[] | select(.bucket == "fail") | .name] | "\($required)\t\(join(", "))"`,
  user: '.data.viewer.login',
  comments: String.raw`.[] | select(.id != null and .created_at != null) | select(.user.login != env.WATCH_BOT_LOGIN) | "\(.id)\tPR #\(env.WATCH_PR) comment by \(.user.login // "unknown"): \((.body // "" | split("\n")[0] | gsub("[\r\t]"; " ")))"`,
  reviews: String.raw`.[] | select(.id != null and .submitted_at != null) | select(.user.login != env.WATCH_BOT_LOGIN) | "\(.id)\tPR #\(env.WATCH_PR) review \(.state) by \(.user.login // "unknown")\(if (.body // "" | split("\n")[0] | gsub("[\r\t]"; " ")) == "" then "" else ": \((.body // "" | split("\n")[0] | gsub("[\r\t]"; " ")))" end)"`,
  run: String.raw`.[0] | select(. != null) | "\(.status)\t\(.conclusion // "")\t\(.url // "")"`,
};
const assertionFailures = [];
function assert(condition, message) {
  if (!condition) assertionFailures.push(message);
}
assert.equal = (actual, expected, message) => assert(Object.is(actual, expected), `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
assert.match = (actual, expected, message) => assert(expected.test(actual ?? ''), `${message}: got ${JSON.stringify(actual)}`);

fs.mkdirSync(binDirectory);
fs.mkdirSync(stateDirectory);
fs.writeFileSync(path.join(binDirectory, 'contribute'), `#!/usr/bin/env bash
countFile="$WATCH_FIXTURE_STATE/token-count"
count=0
[[ -f "$countFile" ]] && read -r count < "$countFile"
count=$((count + 1))
printf '%s\\n' "$count" > "$countFile"
printf 'ghs_fixture_%s\\n' "$count"
`, {mode: 0o755});
fs.writeFileSync(path.join(binDirectory, 'gh'), `#!/usr/bin/env bash
argumentValue() {
  local option=$1
  shift
  while (($# > 0)); do
    if [[ "$1" == "$option" ]]; then
      printf '%s' "$2"
      return 0
    fi
    shift
  done
  return 1
}
hasArgument() {
  local expected=$1
  shift
  while (($# > 0)); do
    [[ "$1" == "$expected" ]] && return 0
    shift
  done
  return 1
}
requireOption() {
  local option=$1 expected=$2 actual
  shift 2
  actual=$(argumentValue "$option" "$@") || actual=
  if [[ "$actual" != "$expected" ]]; then
    printf 'fixture expected %s %s\\n' "$option" "$expected" >&2
    exit 90
  fi
}
requireRepo() {
  local repository
  repository=$(argumentValue --repo "$@") || repository=
  if [[ "$repository" != "$REPO" ]]; then
    repository=$(argumentValue -R "$@") || repository=
  fi
  if [[ "$repository" != "$REPO" ]]; then
    printf '%s\\n' 'fixture expected --repo/-R owner/repository' >&2
    exit 91
  fi
}
incrementCount() {
  local countFile=$1 count=0
  [[ -f "$countFile" ]] && read -r count < "$countFile"
  count=$((count + 1))
  printf '%s\\n' "$count" > "$countFile"
  printf '%s' "$count"
}
if [[ "$1" == pr && "$2" == view ]]; then
  requireRepo "$@"
  requireOption --json 'state,headRefOid,reviewDecision,mergeStateStatus' "$@"
  requireOption --jq "$WATCH_VIEW_JQ_FILTER" "$@"
  count=$(incrementCount "$WATCH_FIXTURE_STATE/view-count")
  printf '%s\\t%s\\n' "$WATCH_FIXTURE_MODE" "$count" >> "$WATCH_FIXTURE_STATE/view-mode"
  if [[ "$WATCH_FIXTURE_MODE" == recover && "$count" -le 3 ]] ||
     [[ "$WATCH_FIXTURE_MODE" == main && "$count" -eq 1 ]]; then
    printf 'temporary gh failure %s\\n' "$GH_TOKEN" >&2
    exit 1
  fi
  if [[ "$WATCH_FIXTURE_MODE" == main ]] && (( count < 4 )); then
    printf 'OPEN\\t12345678\\tAPPROVED\\tCLEAN\\n'
  elif [[ "$WATCH_FIXTURE_MODE" == merged ]]; then
    printf 'MERGED\\t12345678\\tAPPROVED\\tCLEAN\\n'
  else
    printf 'CLOSED\\t12345678\\tAPPROVED\\tCLEAN\\n'
  fi
elif [[ "$1" == pr && "$2" == checks ]]; then
  requireRepo "$@"
  requireOption --json 'name,bucket' "$@"
  requireOption --jq "$WATCH_CHECKS_JQ_FILTER" "$@"
  [[ "$WATCH_CHECK" == 'release gate' ]] || exit 92
  count=0
  [[ -f "$WATCH_FIXTURE_STATE/view-count" ]] && read -r count < "$WATCH_FIXTURE_STATE/view-count"
  if [[ "$WATCH_FIXTURE_MODE" == main ]] && (( count < 4 )); then
    printf 'fail\\tlint, unit\\n'
    exit 1
  fi
  if [[ "$WATCH_FIXTURE_MODE" != merged ]]; then
    if [[ -z "$WATCH_BOT_LOGIN" ]]; then
      printf 'none\\t\\n'
    else
      printf '%s\\n' 'no checks reported' >&2
      exit 1
    fi
  elif [[ -z "$WATCH_BOT_LOGIN" ]]; then
    printf 'none\\t\\n'
  fi
elif [[ "$1" == api ]]; then
  endpoint=
  for argument in "$@"; do
    case "$argument" in
      graphql|repos/*) endpoint=$argument ;;
    esac
  done
  jqFilter=$(argumentValue --jq "$@") || exit 93
  if [[ "$endpoint" == graphql ]]; then
    query=$(argumentValue -f "$@") || exit 94
    [[ "$query" == 'query=query { viewer { login } }' && "$jqFilter" == "$WATCH_USER_JQ_FILTER" ]] || exit 94
    printf '%s\\n' 'fixture-app[bot]'
  elif [[ "$endpoint" == repos/*/issues/*/comments\\?since=* ]]; then
    if [[ -n "$WATCH_BOT_LOGIN" ]]; then requireOption --jq "$WATCH_COMMENTS_JQ_FILTER" "$@"; fi
    hasArgument --paginate "$@" || exit 95
    [[ "$endpoint" == "repos/$REPO/issues/$WATCH_PR/comments?since="* ]] || exit 96
    since=\${endpoint#*\\?since=}
    [[ "$since" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] || exit 97
    count=$(incrementCount "$WATCH_FIXTURE_STATE/comment-count")
    if [[ "$WATCH_FIXTURE_MODE" == id-limit ]]; then
      eventTime=$(date -u -d "$since + 10 minutes" +%Y-%m-%dT%H:%M:%SZ)
      if [[ "$eventTime" > "$since" ]]; then
        for ((eventId = 1; eventId <= 10001; eventId++)); do
          printf '%s\\tPR #%s comment by reviewer: Event\\n' "$eventId" "$WATCH_PR"
        done
      fi
    else
      for eventId in 100 101 102; do
        if [[ "$eventId" == 101 ]] && (( count < 2 )); then continue; fi
        if [[ "$eventId" == 102 ]] && (( count < 3 )); then continue; fi
        timeFile="$WATCH_FIXTURE_STATE/comment-$eventId-time"
        if [[ ! -f "$timeFile" ]]; then
          date -u -d "$since + 10 minutes" +%Y-%m-%dT%H:%M:%SZ > "$timeFile"
        fi
        read -r commentTime < "$timeFile"
        if [[ "$commentTime" > "$since" ]]; then
          case "$eventId" in
            100) printf '100\\tPR #%s comment by reviewer: Existing comment\\n' "$WATCH_PR" ;;
            101) printf '101\\tPR #%s comment by reviewer: Repeated comment\\n' "$WATCH_PR" ;;
            102) printf '102\\tPR #%s comment by reviewer: Late comment\\n' "$WATCH_PR" ;;
          esac
        fi
      done
    fi
  elif [[ "$endpoint" == repos/*/pulls/*/reviews\\?per_page=100 || "$endpoint" == repos/*/pulls/*/reviews ]]; then
    if [[ -n "$WATCH_BOT_LOGIN" ]]; then
      requireOption --jq "$WATCH_REVIEWS_JQ_FILTER" "$@"
      [[ "$endpoint" == "repos/$REPO/pulls/$WATCH_PR/reviews?per_page=100" ]] || exit 98
      hasArgument --paginate "$@" && exit 99
    else
      [[ "$endpoint" == "repos/$REPO/pulls/$WATCH_PR/reviews" ]] || exit 98
    fi
    count=$(incrementCount "$WATCH_FIXTURE_STATE/review-count")
    printf '200\\tPR #%s review APPROVED by owner: Existing review\\n' "$WATCH_PR"
    if (( count >= 2 )); then printf '202\\tPR #%s review COMMENTED by reviewer\\n' "$WATCH_PR"; fi
  else
    exit 100
  fi
elif [[ "$1" == run && "$2" == list ]]; then
  requireRepo "$@"
  requireOption --json 'status,conclusion,url' "$@"
  requireOption --jq "$WAIT_RUN_JQ_FILTER" "$@"
  requireOption --workflow ci.yml "$@"
  requireOption --commit 1234567890abcdef "$@"
  requireOption --limit 1 "$@"
  count=$(incrementCount "$WATCH_FIXTURE_STATE/wait-count")
  case "$WAIT_FIXTURE_RUN" in
    success|slow-success)
      [[ "$WAIT_FIXTURE_RUN" == slow-success ]] && sleep 1
      printf 'completed\\tsuccess\\thttps://example.test/runs/1\\n'
      ;;
    failure) printf 'completed\\tfailure\\thttps://example.test/runs/2\\n' ;;
    pending)
      [[ "$WAIT_FIXTURE_SLOW_POLL" == true ]] && sleep 2
      printf 'in_progress\\t\\t\\n'
      ;;
    recover)
      if (( count <= 3 )); then
        printf 'temporary gh failure %s\\n' "$GH_TOKEN" >&2
        exit 1
      fi
      printf 'completed\\tsuccess\\thttps://example.test/runs/1\\n'
      ;;
    *) exit 1 ;;
  esac
else
  exit 2
fi
`, {mode: 0o755});
fs.writeFileSync(path.join(binDirectory, 'sleep'), `#!/usr/bin/env bash
if [[ "$1" =~ ^[0-9]+$ ]] && (( $1 > 5 )); then exit 0; fi
exec /usr/bin/sleep "$@"
`, {mode: 0o755});
fs.writeFileSync(path.join(binDirectory, 'npm'), `#!/usr/bin/env bash
if [[ "$1" != view || "$2" != package@1.2.3 || "$3" != version ]]; then exit 1; fi
if [[ "$4" == --registry && "$5" != https://registry.example.test ]] ||
   [[ -n "$4" && "$4" != --registry ]]; then exit 1; fi
count=0
[[ -f "$WATCH_FIXTURE_STATE/npm-count" ]] && read -r count < "$WATCH_FIXTURE_STATE/npm-count"
count=$((count + 1))
printf '%s\\n' "$count" > "$WATCH_FIXTURE_STATE/npm-count"
case "$NPM_FIXTURE_RESULT" in
  success) exit 0 ;;
  slow-success) sleep 1; exit 0 ;;
  recover)
    if (( count <= 3 )); then
      printf '%s\\n' 'temporary npm failure' >&2
      exit 1
    fi
    exit 0
    ;;
  *) printf '%s\\n' 'package version not found' >&2; exit 1 ;;
esac
`, {mode: 0o755});

const environment = {
  ...process.env,
  PATH: `${binDirectory}${path.delimiter}${process.env.PATH}`,
  REPO: 'owner/repository',
  WATCH_FIXTURE_STATE: stateDirectory,
  WATCH_FIXTURE_MODE: 'main',
  WATCH_INTERVAL: '0',
  WAIT_FOR_INTERVAL: '0',
  WATCH_VIEW_JQ_FILTER: jqFilters.view,
  WATCH_CHECKS_JQ_FILTER: jqFilters.checks,
  WATCH_USER_JQ_FILTER: jqFilters.user,
  WATCH_COMMENTS_JQ_FILTER: jqFilters.comments,
  WATCH_REVIEWS_JQ_FILTER: jqFilters.reviews,
  WAIT_RUN_JQ_FILTER: jqFilters.run,
};
const run = (script, args, extraEnvironment = {}) => spawnSync('bash', [script, ...args], {
  encoding: 'utf8',
  env: {...environment, ...extraEnvironment},
  timeout: 5000,
});
const resetState = () => {
  fs.rmSync(stateDirectory, {recursive: true, force: true});
  fs.mkdirSync(stateDirectory);
};
const readCount = name => Number(fs.existsSync(path.join(stateDirectory, name)) ? fs.readFileSync(path.join(stateDirectory, name), 'utf8') : '0');
const testCaseNames = [
  'watch-main', 'watch-merged', 'watch-limit', 'watch-id-limit', 'npm-success', 'workflow-success',
  'workflow-failure', 'timeout-immediate', 'timeout-after-poll', 'late-success',
  'watch-recovery', 'gh-recovery', 'npm-recovery',
];
const selectedTestCase = process.env.CONTRIBUTE_CLI_TEST;
if (selectedTestCase && !testCaseNames.includes(selectedTestCase)) {
  throw new Error(`unknown test case: ${selectedTestCase}`);
}
const shouldRunTestCase = name => !selectedTestCase || selectedTestCase === name;

try {
  if (shouldRunTestCase('watch-main')) {
    resetState();
    const watch = run(watchPrsScript, ['--check', 'release gate', '43'], {WATCH_CHECK: 'ignored environment default'});
    assert.equal(watch.error, undefined, `watch-prs fixture must execute: ${watch.error ?? ''}`);
    assert.equal(watch.status, 0, `watch-prs should close: ${watch.stderr}`);
    const watchLines = watch.stdout.trim().split('\n');
    assert.equal(watchLines.filter(line => line.startsWith('PR #43 state=OPEN')).length, 1, 'watch-prs should suppress unchanged PR summaries');
    assert(watchLines.some(line => line.includes('state=CLOSED head=12345678 review=APPROVED merge=CLEAN check=none')), 'watch-prs should accept no checks on a closed PR');
    assert.equal(watchLines.filter(line => line.endsWith('PR #43 comment by reviewer: Repeated comment')).length, 1, 'watch-prs should print a repeated comment ID once');
    assert.equal(watchLines.filter(line => line.endsWith('PR #43 comment by reviewer: Late comment')).length, 1, 'watch-prs should print a late comment once');
    assert(!watchLines.includes('PR #43 comment by reviewer: Existing comment'), 'watch-prs should seed existing comments silently');
    assert(!watchLines.includes('PR #43 review APPROVED by owner: Existing review'), 'watch-prs should seed existing reviews silently');
    assert(watchLines.some(line => line.includes('PR #43 review COMMENTED by reviewer') && !line.endsWith(':')), 'watch-prs should omit the colon for an empty review body');
    assert(!watchLines.some(line => line.includes('fixture-app[bot]')), 'watch-prs should skip comments and reviews authored by its app');
    assert.equal(watchLines.length, 5, `watch-prs should emit only changed summaries and unseen IDs: ${watch.stdout}`);
    assert.equal(watch.stderr, '', 'watch-prs should suppress transient gh diagnostics');
    assert.equal(readCount('view-count'), 4, 'watch-prs should retry the failed state poll and stop after closure');
    assert.equal(readCount('token-count'), 2, 'watch-prs should refresh its token after a failed round');
    assert(!watch.stdout.includes('ghs_fixture_'), 'watch-prs must never print the app token');
  }

  if (shouldRunTestCase('watch-merged')) {
    resetState();
    const mergedWithoutChecks = run(watchPrsScript, ['--check', 'release gate', '44'], {WATCH_FIXTURE_MODE: 'merged'});
    assert.equal(mergedWithoutChecks.error, undefined, `merged no-check fixture must execute: ${mergedWithoutChecks.error ?? ''}`);
    assert.equal(mergedWithoutChecks.status, 0, `a merged PR without checks should count as closed: ${mergedWithoutChecks.stderr}`);
    assert(mergedWithoutChecks.stdout.includes('state=MERGED'), 'watch-prs should report a merged state');
    assert(mergedWithoutChecks.stdout.includes('check=none'), 'watch-prs should report empty checks as none');
  }

  if (shouldRunTestCase('watch-limit')) {
    resetState();
    const tooManyPullRequests = run(watchPrsScript, Array.from({length: 31}, (_, index) => String(index + 1)));
    assert.equal(tooManyPullRequests.status, 2, 'watch-prs should reject more than 30 PRs');
    assert.equal(tooManyPullRequests.stderr.trim(), 'watch-prs: at most 30 PRs may be watched', 'watch-prs should print one PR-limit error line');
  }

  if (shouldRunTestCase('watch-id-limit')) {
    resetState();
    const tooManyEventIds = run(watchPrsScript, ['--check', 'release gate', '45'], {WATCH_FIXTURE_MODE: 'id-limit'});
    assert.equal(tooManyEventIds.status, 2, 'watch-prs should stop when its remembered-ID cache is full');
    assert.equal(tooManyEventIds.stderr.trim(), 'watch-prs: remembered event ID limit reached', 'watch-prs should report the cache limit once');
  }

  if (shouldRunTestCase('npm-success')) {
    resetState();
    const npmSuccess = run(waitForScript, ['npm', 'package', '1.2.3', '--registry', 'https://registry.example.test'], {NPM_FIXTURE_RESULT: 'success'});
    assert.equal(npmSuccess.status, 0, `wait-for npm should accept a published version: ${npmSuccess.stderr}`);
  }

  if (shouldRunTestCase('workflow-success')) {
    resetState();
    const workflowSuccess = run(waitForScript, ['run', 'ci.yml', '1234567890abcdef', '--timeout', '1'], {WAIT_FIXTURE_RUN: 'success'});
    assert.equal(workflowSuccess.status, 0, `wait-for should accept a successful workflow: ${workflowSuccess.stderr}`);
    assert(workflowSuccess.stdout.includes('success') && workflowSuccess.stdout.includes('https://example.test/runs/1'), 'wait-for should print workflow result and URL');
  }

  if (shouldRunTestCase('workflow-failure')) {
    resetState();
    const workflowFailure = run(waitForScript, ['run', 'ci.yml', '1234567890abcdef', '--timeout', '1'], {WAIT_FIXTURE_RUN: 'failure'});
    assert.equal(workflowFailure.status, 1, 'wait-for should return 1 for a completed failed workflow');
    assert(workflowFailure.stdout.includes('failure') && workflowFailure.stdout.includes('https://example.test/runs/2'), 'wait-for should print failed workflow result and URL');
  }

  if (shouldRunTestCase('timeout-immediate')) {
    resetState();
    const immediateTimeout = run(waitForScript, ['npm', 'package', '1.2.3', '--timeout', '0'], {NPM_FIXTURE_RESULT: 'missing'});
    assert.equal(immediateTimeout.status, 2, 'wait-for should time out before polling when timeout is zero');
    assert(immediateTimeout.stdout.toLowerCase().includes('timed out'), 'wait-for should explain an immediate timeout');
  }

  if (shouldRunTestCase('timeout-after-poll')) {
    resetState();
    const pollThenTimeout = run(waitForScript, ['run', 'ci.yml', '1234567890abcdef', '--timeout', '1'], {
      WAIT_FIXTURE_RUN: 'pending', WAIT_FIXTURE_SLOW_POLL: 'true', WAIT_FOR_TIMEOUT_SECONDS: '2',
    });
    assert.equal(pollThenTimeout.status, 2, 'wait-for should time out after an unsuccessful poll reaches the deadline');
    assert(pollThenTimeout.stdout.includes('timed out after 2 second(s)'), 'wait-for should report the seconds override accurately after polling');
    assert.equal(readCount('wait-count'), 1, 'the timeout fixture should prove that one poll happened before timing out');
  }

  if (shouldRunTestCase('late-success')) {
    resetState();
    const lateSuccess = run(waitForScript, ['run', 'ci.yml', '1234567890abcdef', '--timeout', '1'], {
      WAIT_FIXTURE_RUN: 'slow-success', WAIT_FOR_TIMEOUT_SECONDS: '1',
    });
    assert.equal(lateSuccess.status, 0, `wait-for should accept a successful poll that finishes after the deadline: ${lateSuccess.stdout} ${lateSuccess.stderr}`);
    assert(lateSuccess.stdout.includes('success'), 'wait-for should print the late successful result');
  }

  if (shouldRunTestCase('watch-recovery')) {
    resetState();
    const watchRecovery = run(watchPrsScript, ['--check', 'release gate', '43'], {WATCH_FIXTURE_MODE: 'recover'});
    assert.equal(watchRecovery.status, 0, `watch-prs should recover after gh errors: ${watchRecovery.stderr}`);
    const watchFailureLines = watchRecovery.stdout.split('\n').filter(line => line.startsWith('watch-prs: gh failing since '));
    assert.equal(watchFailureLines.length, 1, 'watch-prs should report sustained gh failure exactly once');
    assert.match(watchFailureLines[0], /^watch-prs: gh failing since \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z: temporary gh failure \[REDACTED\]$/);
    assert.equal(watchRecovery.stdout.split('\n').filter(line => line === 'watch-prs: gh recovered').length, 1, 'watch-prs should report recovery exactly once');
    assert(!watchRecovery.stdout.includes('ghs_fixture_'), 'watch-prs recovery output must not expose the app token');
    assert.equal(readCount('view-count'), 4, `watch-prs recovery fixture should fail three polls then close: ${watchRecovery.stdout}`);
    assert.equal(fs.readFileSync(path.join(stateDirectory, 'view-mode'), 'utf8'), 'recover\t1\nrecover\t2\nrecover\t3\nrecover\t4\n', 'watch-prs recovery fixture should carry its mode into every gh call');
    assert.equal(readCount('token-count'), 4, `watch-prs should refresh after each of three failed rounds: ${watchRecovery.stdout}`);
  }

  if (shouldRunTestCase('gh-recovery')) {
    resetState();
    const ghRecovery = run(waitForScript, ['run', 'ci.yml', '1234567890abcdef', '--timeout', '1'], {
      WAIT_FIXTURE_RUN: 'recover', WAIT_FOR_TIMEOUT_SECONDS: '5',
    });
    assert.equal(ghRecovery.status, 0, `wait-for should recover after gh errors: ${ghRecovery.stderr}`);
    const ghFailureLines = ghRecovery.stdout.split('\n').filter(line => line.startsWith('wait-for: gh failing since '));
    assert.equal(ghFailureLines.length, 1, 'wait-for should report sustained gh failure exactly once');
    assert.match(ghFailureLines[0], /^wait-for: gh failing since \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z: temporary gh failure \[REDACTED\]$/);
    assert.equal(ghRecovery.stdout.split('\n').filter(line => line === 'wait-for: gh recovered').length, 1, 'wait-for should report gh recovery exactly once');
    assert(!ghRecovery.stdout.includes('ghs_fixture_'), 'wait-for recovery output must not expose the app token');
    assert.equal(readCount('token-count'), 4, 'wait-for should refresh the token after each failed gh poll');
  }

  if (shouldRunTestCase('npm-recovery')) {
    resetState();
    const npmRecovery = run(waitForScript, ['npm', 'package', '1.2.3', '--registry', 'https://registry.example.test', '--timeout', '1'], {
      NPM_FIXTURE_RESULT: 'recover', WAIT_FOR_TIMEOUT_SECONDS: '5',
    });
    assert.equal(npmRecovery.status, 0, `wait-for should recover after npm errors: ${npmRecovery.stderr}`);
    const npmFailureLines = npmRecovery.stdout.split('\n').filter(line => line.startsWith('wait-for: npm failing since '));
    assert.equal(npmFailureLines.length, 1, 'wait-for should report sustained npm failure exactly once');
    assert.match(npmFailureLines[0], /^wait-for: npm failing since \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z: temporary npm failure$/);
    assert.equal(npmRecovery.stdout.split('\n').filter(line => line === 'wait-for: npm recovered').length, 1, 'wait-for should report npm recovery exactly once');
  }
} finally {
  fs.rmSync(fixtureDirectory, {recursive: true, force: true});
}
if (assertionFailures.length) throw new Error(assertionFailures.join('\n'));