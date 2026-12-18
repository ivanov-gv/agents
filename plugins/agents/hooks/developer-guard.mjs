#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {developerRunContext, readHookInput} from './hook-input.mjs';

const hookInput = readHookInput();
const {antigravityPayload, command, inputError, isPayloadObject, isWriteTool, targetPaths, toolName, workingDirectory} = hookInput;
const guardDirectory = path.dirname(fileURLToPath(import.meta.url));
const forbiddenCommandsFile = path.join(guardDirectory, 'forbidden-commands.ere');
const developerRun = developerRunContext(hookInput);
if (!developerRun) process.exit(0);

let isBlocked = false;
const block = reason => {
  isBlocked = true;
  if (antigravityPayload) {
    process.stdout.write(`${JSON.stringify({decision: 'deny', reason})}\n`);
  } else {
    process.stderr.write(`${reason}\n`);
    process.exitCode = 2;
  }
};

if (inputError || !isPayloadObject) {
  block('Unable to read or parse pre-tool input.');
} else {
  const isShellTool = antigravityPayload
    ? toolName === 'run_command' || typeof command === 'string'
    : toolName === 'Bash';
  if (isShellTool) {
    if (typeof command !== 'string') {
      block('Unable to inspect shell command.');
    } else {
      const match = spawnSync('grep', ['-E', '-q', '-f', forbiddenCommandsFile], {input: command, encoding: 'utf8'});
      if (match.error || (match.status !== 0 && match.status !== 1)) {
        block('Unable to check shell command against forbidden list.');
      } else if (match.status === 0) {
        block('Forbidden shell command in developer run.');
      }
    }
  }

  if (!isBlocked && isWriteTool) {
    if (targetPaths.length === 0) {
      block('Unable to inspect write target.');
    } else {
      const isWithin = (directory, targetPath) => {
        const relativePath = path.relative(directory, targetPath);
        return relativePath === '' || (relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath));
      };
      const physicalWorktreeRoot = resolveRealPathWithMissingParents(developerRun.worktreeRoot);
      const physicalTemporaryDirectory = resolveRealPathWithMissingParents('/tmp');
      const hasOutsideTarget = targetPaths.some(requestedPath => {
        const targetPath = path.resolve(workingDirectory, requestedPath);
        const physicalTargetPath = resolveRealPathWithMissingParents(targetPath);
        return !physicalTargetPath || !physicalWorktreeRoot || !physicalTemporaryDirectory ||
          (!isWithin(physicalWorktreeRoot, physicalTargetPath) && !isWithin(physicalTemporaryDirectory, physicalTargetPath));
      });
      if (hasOutsideTarget) {
        block('Write target is outside the worktree and /tmp.');
      }
    }
  }
}

function resolveRealPathWithMissingParents(targetPath) {
  let existingPath = path.resolve(targetPath);
  const missingPathParts = [];
  while (true) {
    try {
      fs.lstatSync(existingPath);
    } catch (error) {
      if (error.code !== 'ENOENT') return undefined;
      const parentPath = path.dirname(existingPath);
      if (parentPath === existingPath) return undefined;
      missingPathParts.push(path.basename(existingPath));
      existingPath = parentPath;
      continue;
    }

    let realExistingPath;
    try {
      realExistingPath = fs.realpathSync(existingPath);
    } catch {
      return undefined;
    }
    return path.resolve(realExistingPath, ...missingPathParts.reverse());
  }
}