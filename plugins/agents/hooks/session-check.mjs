#!/usr/bin/env node
import {spawnSync} from 'node:child_process';
import {developerRunContext, readHookInput} from './hook-input.mjs';

const hookInput = readHookInput();
if (hookInput.eventName !== 'SessionStart' || hookInput.source !== 'startup' || developerRunContext(hookInput)) process.exit(0);

const sessionCheckLines = [];
try {
  const memoryResult = spawnSync('free', ['-b'], {
    cwd: hookInput.workingDirectory,
    encoding: 'utf8',
    timeout: 500,
  });
  if (memoryResult.error || memoryResult.status !== 0) throw new Error();
  const memoryOutputLines = memoryResult.stdout.split(/\r?\n/);
  const memoryHeader = memoryOutputLines.find(line => /\bavailable\b/.test(line));
  const memoryHeaderFields = memoryHeader?.trim().split(/\s+/) ?? [];
  const memoryAvailableColumn = memoryHeaderFields.indexOf('available');
  const memoryRow = memoryOutputLines.find(line => /^\s*Mem:/.test(line));
  const memoryValues = memoryRow?.trim().split(/\s+/) ?? [];
  const memoryAvailableBytes = Number(memoryValues[memoryAvailableColumn + 1]);
  if (memoryAvailableColumn < 0 || !Number.isSafeInteger(memoryAvailableBytes) || memoryAvailableBytes < 0) {
    throw new Error();
  }
  const minimumMemoryBytes = 3 * 1024 ** 3;
  const memoryWarning = memoryAvailableBytes < minimumMemoryBytes ? ' (warn < 3 GiB)' : '';
  sessionCheckLines.push(`session check: memory available ${(memoryAvailableBytes / 1024 ** 3).toFixed(1)} GiB${memoryWarning}`);

  const diskResult = spawnSync('df', ['-Pk', '.'], {
    cwd: hookInput.workingDirectory,
    encoding: 'utf8',
    timeout: 500,
  });
  if (diskResult.error || diskResult.status !== 0) throw new Error();
  const diskOutputLines = diskResult.stdout.trim().split(/\r?\n/);
  const diskLastLine = diskOutputLines[diskOutputLines.length - 1] ?? '';
  const diskValues = diskLastLine.trim().split(/\s+/);
  const diskAvailableKilobytes = Number(diskValues[3]);
  if (!Number.isSafeInteger(diskAvailableKilobytes) || diskAvailableKilobytes < 0) throw new Error();
  const diskAvailableBytes = diskAvailableKilobytes * 1024;
  const minimumDiskBytes = 5 * 1024 ** 3;
  const diskWarning = diskAvailableBytes < minimumDiskBytes ? ' (warn < 5 GiB)' : '';
  sessionCheckLines.push(`session check: disk available ${(diskAvailableBytes / 1024 ** 3).toFixed(1)} GiB${diskWarning}`);

  const appAuthorLogin = 'ai-contributor-helper';
  const pullRequestResult = spawnSync('gh', [
    'pr', 'list', '--state', 'open', '--author', appAuthorLogin,
    '--json', 'number,title,reviewDecision,url', '--limit', '1000',
  ], {
    cwd: hookInput.workingDirectory,
    encoding: 'utf8',
    timeout: 1500,
    maxBuffer: 1024 * 1024,
  });
  if (pullRequestResult.error || pullRequestResult.status !== 0) throw new Error();
  let pullRequests;
  try {
    pullRequests = JSON.parse(pullRequestResult.stdout);
  } catch {
    throw new Error();
  }
  if (!Array.isArray(pullRequests)) throw new Error();
  if (!pullRequests.length) {
    sessionCheckLines.push('session check: app-authored open PRs: none');
  } else {
    for (const pullRequest of pullRequests) {
      if (!Number.isSafeInteger(pullRequest.number) || pullRequest.number < 1 ||
          typeof pullRequest.title !== 'string' || typeof pullRequest.url !== 'string') {
        throw new Error();
      }
      const reviewDecision = ['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(pullRequest.reviewDecision)
        ? pullRequest.reviewDecision
        : 'PENDING';
      const pullRequestTitle = pullRequest.title.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
      sessionCheckLines.push(`session check: PR #${pullRequest.number} ${reviewDecision} ${pullRequestTitle} ${pullRequest.url}`);
    }
  }
  sessionCheckLines.push('session check: run dev-availability.sh before the first developer run');
  process.stdout.write(`${sessionCheckLines.join('\n')}\n`);
} catch {
  process.stdout.write('session check: skipped (a check failed)\n');
}