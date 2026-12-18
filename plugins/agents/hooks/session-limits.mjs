#!/usr/bin/env node
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {developerRunContext, readHookInput} from './hook-input.mjs';

const hookInput = readHookInput();
if (hookInput.eventName !== 'SessionStart' || hookInput.source !== 'compact' || developerRunContext(hookInput)) process.exit(0);

const hookDirectory = path.dirname(fileURLToPath(import.meta.url));
const stepLimitsScript = path.join(hookDirectory, 'step-limits.sh');
const stepLimits = spawnSync('bash', [stepLimitsScript], {encoding: 'utf8'});
if (stepLimits.error || stepLimits.status !== 0) {
  process.stderr.write(`Unable to read developer step limits: ${stepLimits.error ?? stepLimits.stderr.trim()}\n`);
  process.exitCode = 1;
} else {
  process.stdout.write(`Context was compacted: these limits still apply.\n${stepLimits.stdout}`);
}