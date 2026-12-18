#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

let payload;
let inputError;
try {
  payload = JSON.parse(fs.readFileSync(0, 'utf8'));
} catch (error) {
  inputError = error;
}

const isPayloadObject = payload !== null && typeof payload === 'object' && !Array.isArray(payload);
const antigravityPayload = isPayloadObject && Object.hasOwn(payload, 'toolCall');
const workspacePath = isPayloadObject && Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : undefined;
let requestedWorkingDirectory = process.cwd();
if (isPayloadObject && typeof payload.cwd === 'string' && payload.cwd) {
  requestedWorkingDirectory = payload.cwd;
} else if (typeof workspacePath === 'string' && workspacePath) {
  requestedWorkingDirectory = workspacePath;
}
const workingDirectory = path.resolve(requestedWorkingDirectory);
const guardDirectory = path.dirname(fileURLToPath(import.meta.url));
const forbiddenCommandsFile = path.join(guardDirectory, 'forbidden-commands.ere');
const gitPaths = spawnSync('git', [
  '-C', workingDirectory,
  'rev-parse',
  '--path-format=absolute',
  '--show-toplevel',
  '--git-path',
  'agents-developer-run',
], {encoding: 'utf8'});
const [worktreeRoot, developerRunMarker] = gitPaths.stdout?.trimEnd().split(/\r?\n/) ?? [];
if (gitPaths.error || gitPaths.status !== 0 || !worktreeRoot || !developerRunMarker || !fs.existsSync(developerRunMarker)) {
  process.exit(0);
}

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
  const toolCall = antigravityPayload && payload.toolCall && typeof payload.toolCall === 'object' ? payload.toolCall : {};
  const command = antigravityPayload ? toolCall.args?.CommandLine : payload.tool_input?.command;
  const isShellTool = antigravityPayload
    ? toolCall.name === 'run_command' || typeof command === 'string'
    : payload.tool_name === 'Bash';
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
  const toolName = antigravityPayload ? toolCall.name : payload.tool_name;
  if (!isBlocked && (antigravityPayload ? antigravityWriteToolNames.has(toolName) : writeToolNames.has(toolName))) {
    const requestedPath = antigravityPayload
      ? toolCall.args?.TargetFile
      : payload.tool_input?.file_path ?? payload.tool_input?.notebook_path;
    if (typeof requestedPath !== 'string' || !requestedPath) {
      block('Unable to inspect write target.');
    } else {
      const targetPath = path.resolve(workingDirectory, requestedPath);
      const isWithin = directory => {
        const relativePath = path.relative(directory, targetPath);
        return relativePath === '' || (relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath));
      };
      if (!isWithin(worktreeRoot) && !isWithin('/tmp')) {
        block('Write target is outside the worktree and /tmp.');
      }
    }
  }
}