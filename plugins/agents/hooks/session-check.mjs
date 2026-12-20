#!/usr/bin/env node
import {spawnSync} from 'node:child_process';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {developerRunContext, readHookInput} from './hook-input.mjs';

const hookInput = readHookInput();
if (hookInput.eventName !== 'SessionStart' || hookInput.source !== 'startup' || developerRunContext(hookInput)) process.exit(0);

const sessionCheckLines = [];
const minimumMemoryGiB = 3;
const minimumMemoryBytes = minimumMemoryGiB * 1024 ** 3;
const minimumDiskGiB = 5;
const minimumDiskBytes = minimumDiskGiB * 1024 ** 3;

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
  const memoryWarning = memoryAvailableBytes < minimumMemoryBytes ? ` (warn < ${minimumMemoryGiB} GiB)` : '';
  sessionCheckLines.push(`session check: memory available ${(memoryAvailableBytes / 1024 ** 3).toFixed(1)} GiB${memoryWarning}`);
} catch {
  sessionCheckLines.push('session check: memory skipped (check failed)');
}

try {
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
  const diskWarning = diskAvailableBytes < minimumDiskBytes ? ` (warn < ${minimumDiskGiB} GiB)` : '';
  sessionCheckLines.push(`session check: disk available ${(diskAvailableBytes / 1024 ** 3).toFixed(1)} GiB${diskWarning}`);
} catch {
  sessionCheckLines.push('session check: disk skipped (check failed)');
}

const authorEnvPath = process.env.AGENTS_AUTHOR_ENV ?? join(homedir(), '.agents/author.env');
const authorNameResult = spawnSync('bash', [
  '-c', 'set -a; . "$1" >/dev/null 2>&1; printf "%s" "${GIT_AUTHOR_NAME:-}"', '_', authorEnvPath,
], {
  cwd: hookInput.workingDirectory,
  encoding: 'utf8',
  env: {},
  timeout: 500,
  maxBuffer: 1024,
});
const authorName = authorNameResult.error || authorNameResult.status !== 0 ? '' : authorNameResult.stdout;
const appName = authorName.endsWith('[bot]') ? authorName.slice(0, -'[bot]'.length).trim() : '';
if (!appName) {
  sessionCheckLines.push('session check: open app PRs skipped (no bot identity)');
} else {
  try {
    const pullRequestResult = spawnSync('gh', [
      'pr', 'list', '--state', 'open', '--app', appName,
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
      const pullRequestLines = [];
      for (const pullRequest of pullRequests) {
        if (!Number.isSafeInteger(pullRequest.number) || pullRequest.number < 1 ||
            typeof pullRequest.title !== 'string' || typeof pullRequest.url !== 'string') {
          throw new Error();
        }
        const reviewDecision = ['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(pullRequest.reviewDecision)
          ? pullRequest.reviewDecision
          : 'PENDING';
        const cleanedPullRequestTitle = pullRequest.title.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
        pullRequestLines.push(`session check: PR #${pullRequest.number} ${reviewDecision} ${cleanedPullRequestTitle} ${pullRequest.url}`);
      }
      sessionCheckLines.push(...pullRequestLines);
    }
  } catch {
    sessionCheckLines.push('session check: open app PRs skipped (gh failed)');
  }
}

sessionCheckLines.push('session check: run dev-availability.sh before the first developer run');
process.stdout.write(`${sessionCheckLines.join('\n')}\n`);