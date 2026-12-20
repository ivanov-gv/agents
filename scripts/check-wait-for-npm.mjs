#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const waitForScript = path.join(root, 'plugins/agents/skills/contribute-cli/scripts/wait-for.sh');
const fixtureDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'agents-wait-for-npm-'));
const binDirectory = path.join(fixtureDirectory, 'bin');
const stateDirectory = path.join(fixtureDirectory, 'state');
fs.mkdirSync(binDirectory);
fs.mkdirSync(stateDirectory);
fs.writeFileSync(path.join(binDirectory, 'npm'), `#!/usr/bin/env bash
if [[ "$1" != view || "$2" != package@1.2.3 || "$3" != version ]]; then exit 1; fi
if [[ "$4" == --registry && "$5" != https://registry.example.test ]] ||
   [[ -n "$4" && "$4" != --registry ]]; then exit 1; fi
count=0
[[ -f "$WAIT_FOR_FIXTURE_STATE/npm-count" ]] && read -r count < "$WAIT_FOR_FIXTURE_STATE/npm-count"
count=$((count + 1))
printf '%s\\n' "$count" > "$WAIT_FOR_FIXTURE_STATE/npm-count"
case "$NPM_FIXTURE_RESULT" in
  success) exit 0 ;;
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
  WAIT_FOR_FIXTURE_STATE: stateDirectory,
  WAIT_FOR_INTERVAL: '0',
};
const run = (commandArguments, extraEnvironment = {}) => spawnSync('bash', [waitForScript, ...commandArguments], {
  encoding: 'utf8',
  env: {...environment, ...extraEnvironment},
  timeout: 5000,
});
const resetState = () => fs.rmSync(path.join(stateDirectory, 'npm-count'), {force: true});
const assertionFailures = [];
const assert = (condition, message) => {
  if (!condition) assertionFailures.push(message);
};

try {
  resetState();
  const npmSuccess = run(['npm', 'package', '1.2.3', '--registry', 'https://registry.example.test'], {NPM_FIXTURE_RESULT: 'success'});
  assert(npmSuccess.error === undefined && npmSuccess.status === 0, `npm success fixture failed: ${npmSuccess.error ?? npmSuccess.stderr}`);

  resetState();
  const timeout = run(['npm', 'package', '1.2.3', '--timeout', '0'], {NPM_FIXTURE_RESULT: 'missing'});
  assert(timeout.error === undefined && timeout.status === 2 && timeout.stdout.toLowerCase().includes('timed out'),
    `npm timeout fixture failed: ${timeout.error ?? `${timeout.status}: ${timeout.stdout} ${timeout.stderr}`}`);

  resetState();
  const npmRecovery = run(['npm', 'package', '1.2.3', '--registry', 'https://registry.example.test', '--timeout', '1'], {
    NPM_FIXTURE_RESULT: 'recover', WAIT_FOR_TIMEOUT_SECONDS: '5',
  });
  assert(npmRecovery.error === undefined && npmRecovery.status === 0, `npm recovery fixture failed: ${npmRecovery.error ?? npmRecovery.stderr}`);
  const npmFailureLines = npmRecovery.stdout.split('\n').filter(line => line.startsWith('wait-for: npm failing since '));
  assert(npmFailureLines.length === 1, 'npm recovery fixture should report sustained failure once');
  assert(/^wait-for: npm failing since \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z: temporary npm failure$/.test(npmFailureLines[0] ?? ''),
    `npm recovery fixture should include the first failure: ${npmFailureLines[0] ?? ''}`);
  assert(npmRecovery.stdout.split('\n').filter(line => line === 'wait-for: npm recovered').length === 1,
    'npm recovery fixture should report recovery once');
} finally {
  fs.rmSync(fixtureDirectory, {recursive: true, force: true});
}

if (assertionFailures.length) throw new Error(assertionFailures.join('\n'));