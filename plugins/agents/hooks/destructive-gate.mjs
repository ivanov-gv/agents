#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {readHookInput} from './hook-input.mjs';

const hookInput = readHookInput();
const isShellTool = hookInput.antigravityPayload
  ? hookInput.toolName === 'run_command' || typeof hookInput.command === 'string'
  : hookInput.toolName === 'Bash';
if (!isShellTool || typeof hookInput.command !== 'string') process.exit(0);

const hasDestructiveCommand = findDestructiveCommands(hookInput.command, hookInput.workingDirectory);
if (!hasDestructiveCommand) process.exit(0);

const reason = 'Before this runs, state the targets, why they can go, and how to undo it; then run the same command again.';
if (!hookInput.sessionId || !consumeConfirmation(hookInput.sessionId, hookInput.command)) {
  if (hookInput.antigravityPayload) {
    process.stdout.write(`${JSON.stringify({decision: 'deny', reason})}\n`);
  } else {
    process.stderr.write(`${reason}\n`);
    process.exitCode = 2;
  }
}

// shortcut: checks direct shell segments, not nested interpreters; extend it if wrappers need gating.
function findDestructiveCommands(command, workingDirectory) {
  for (const segment of command.split(/&&|\|\||[;|&\n]/)) {
    const tokens = [...segment.matchAll(/"(?:\\.|[^"])*"|'[^']*'|[^\s]+/g)]
      .map(([token]) => token.replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, (_, doubleQuoted, singleQuoted) => doubleQuoted ?? singleQuoted));
    let commandIndex = 0;
    while (commandIndex < tokens.length && (tokens[commandIndex] === 'sudo' || tokens[commandIndex] === 'command' || tokens[commandIndex] === 'env' || /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[commandIndex]))) {
      commandIndex++;
    }
    const commandName = tokens[commandIndex];
    const argumentsList = tokens.slice(commandIndex + 1);

    if (commandName === 'rm' && removesOutsideAllowedPaths(argumentsList, workingDirectory)) return true;
    if (commandName === 'git' && isDestructiveGitCommand(argumentsList)) return true;
  }
  return false;
}

function removesOutsideAllowedPaths(argumentsList, workingDirectory) {
  let recursive = false;
  let targetsStarted = false;
  const targets = [];
  for (const argument of argumentsList) {
    if (argument === '--' && !targetsStarted) {
      targetsStarted = true;
    } else if (!targetsStarted && argument.startsWith('-')) {
      if (argument === '--recursive' || /^-[^-]*r/i.test(argument)) recursive = true;
    } else {
      targetsStarted = true;
      targets.push(argument);
    }
  }
  return recursive && targets.some(target => !isAllowedRemovalTarget(target, workingDirectory));
}

function isAllowedRemovalTarget(target, workingDirectory) {
  const absolutePath = path.resolve(workingDirectory, target);
  let existingParentPath = path.dirname(absolutePath);
  while (true) {
    try {
      fs.lstatSync(existingParentPath);
      break;
    } catch (error) {
      if (error.code !== 'ENOENT') return false;
      const parentPath = path.dirname(existingParentPath);
      if (parentPath === existingParentPath) return false;
      existingParentPath = parentPath;
    }
  }

  let realParentPath;
  try {
    realParentPath = fs.realpathSync(existingParentPath);
  } catch {
    return false;
  }
  const missingParentPath = path.relative(existingParentPath, path.dirname(absolutePath));
  const physicalPath = path.resolve(realParentPath, missingParentPath, path.basename(absolutePath));
  const relativeToTemporaryDirectory = path.relative('/tmp', physicalPath);
  const isWithinTemporaryDirectory = relativeToTemporaryDirectory === '' ||
    (relativeToTemporaryDirectory !== '..' && !relativeToTemporaryDirectory.startsWith(`..${path.sep}`) && !path.isAbsolute(relativeToTemporaryDirectory));
  return isWithinTemporaryDirectory || physicalPath.split(path.sep).includes('.build');
}

function isDestructiveGitCommand(argumentsList) {
  let argumentIndex = 0;
  while (argumentIndex < argumentsList.length) {
    const argument = argumentsList[argumentIndex];
    if (['-C', '--git-dir', '--work-tree', '-c'].includes(argument)) {
      argumentIndex += 2;
    } else if (argument === '--no-pager' || argument.startsWith('--git-dir=') || argument.startsWith('--work-tree=')) {
      argumentIndex++;
    } else {
      break;
    }
  }

  const subcommand = argumentsList[argumentIndex];
  const options = argumentsList.slice(argumentIndex + 1);
  if (subcommand === 'reset') return options.includes('--hard');
  if (subcommand === 'clean') return options.some(option => option === '--force' || /^-[^-]*f/i.test(option));
  if (subcommand === 'checkout') return options[0] === '--' && options[1] === '.';
  if (subcommand === 'restore') return options[0] === '.' || (options[0] === '--' && options[1] === '.');
  if (subcommand === 'branch') return options.some(option => option === '-D' || /^-[^-]*D/.test(option));
  return false;
}

function consumeConfirmation(sessionId, command) {
  let stateDirectory;
  try {
    const sessionDirectoryName = `agents-destructive-gate-${encodeURIComponent(sessionId)}`;
    stateDirectory = path.join(os.tmpdir(), sessionDirectoryName);
  } catch {
    return false;
  }
  const pendingCommandPath = path.join(stateDirectory, 'pending-command');
  try {
    try {
      fs.mkdirSync(stateDirectory, {mode: 0o700});
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    const directoryStat = fs.lstatSync(stateDirectory);
    if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) return false;

    let pendingCommand;
    try {
      const pendingCommandStat = fs.lstatSync(pendingCommandPath);
      if (!pendingCommandStat.isFile() || pendingCommandStat.isSymbolicLink()) return false;
      pendingCommand = fs.readFileSync(pendingCommandPath, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    if (pendingCommand === command) {
      fs.unlinkSync(pendingCommandPath);
      try { fs.rmdirSync(stateDirectory); } catch {}
      return true;
    }

    fs.writeFileSync(pendingCommandPath, command, {mode: 0o600});
    return false;
  } catch {
    return false;
  }
}