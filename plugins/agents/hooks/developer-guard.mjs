#!/usr/bin/env node
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {developerRunContext, readHookInput} from './hook-input.mjs';

const hookInput = readHookInput();
const {antigravityPayload, command, inputError, isPayloadObject, targetPaths, toolName, workingDirectory} = hookInput;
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

  const writeToolNames = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
  const antigravityWriteToolNames = new Set(['write_to_file', 'replace_file_content', 'multi_replace_file_content']);
  if (!isBlocked && (antigravityPayload ? antigravityWriteToolNames.has(toolName) : writeToolNames.has(toolName))) {
    if (targetPaths.length === 0) {
      block('Unable to inspect write target.');
    } else {
      const isWithin = (directory, targetPath) => {
        const relativePath = path.relative(directory, targetPath);
        return relativePath === '' || (relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath));
      };
      const hasOutsideTarget = targetPaths.some(requestedPath => {
        const targetPath = path.resolve(workingDirectory, requestedPath);
        return !isWithin(developerRun.worktreeRoot, targetPath) && !isWithin('/tmp', targetPath);
      });
      if (hasOutsideTarget) {
        block('Write target is outside the worktree and /tmp.');
      }
    }
  }
}