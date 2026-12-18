#!/usr/bin/env node
/* Ported from ecc 2.2.3 scripts/hooks/config-protection.js. */
import fs from 'node:fs';
import path from 'node:path';
import {developerRunContext, readHookInput} from './hook-input.mjs';

const protectedFiles = new Set([
  '.eslintrc',
  '.eslintrc.js',
  '.eslintrc.cjs',
  '.eslintrc.json',
  '.eslintrc.yml',
  '.eslintrc.yaml',
  'eslint.config.js',
  'eslint.config.mjs',
  'eslint.config.cjs',
  'eslint.config.ts',
  'eslint.config.mts',
  'eslint.config.cts',
  '.prettierrc',
  '.prettierrc.js',
  '.prettierrc.cjs',
  '.prettierrc.json',
  '.prettierrc.yml',
  '.prettierrc.yaml',
  'prettier.config.js',
  'prettier.config.cjs',
  'prettier.config.mjs',
  'biome.json',
  'biome.jsonc',
  '.biome.json',
  '.biome.jsonc',
  '.ruff.toml',
  'ruff.toml',
  '.shellcheckrc',
  '.stylelintrc',
  '.stylelintrc.json',
  '.stylelintrc.yml',
  '.stylelintrc.yaml',
  '.stylelintrc.js',
  '.stylelintrc.cjs',
  '.stylelintrc.mjs',
  'stylelint.config.js',
  'stylelint.config.cjs',
  'stylelint.config.mjs',
  'stylelint.config.ts',
  'stylelint.config.mts',
  'stylelint.config.cts',
  '.markdownlint.json',
  '.markdownlint.jsonc',
  '.markdownlint.yaml',
  '.markdownlint.yml',
  '.markdownlint.cjs',
  '.markdownlint.mjs',
  '.markdownlintrc',
  '.markdownlint-cli2.jsonc',
  '.markdownlint-cli2.yaml',
  '.markdownlint-cli2.cjs',
  '.markdownlint-cli2.mjs',
  '.eslintignore',
  '.prettierignore',
  '.stylelintignore',
  '.markdownlintignore',
  '.golangci.yml',
  '.golangci.yaml',
  '.golangci.toml',
]);

const protectedPatterns = [
  /^(eslint|prettier|stylelint|commitlint|oxlint)\.config(\.[A-Za-z0-9_-]+)*\.(js|mjs|cjs|ts|mts|cts)$/i,
  /^\.(eslintrc|prettierrc|stylelintrc|markdownlintrc)(\.[A-Za-z0-9_-]+)*\.(js|cjs|mjs|ts|mts|cts|json|jsonc|json5|yml|yaml|toml)$/i,
  /^\.golangci\.(yml|yaml|toml)$/i,
  /^\.markdownlint.*$/i,
];

const hookInput = readHookInput();
if (hookInput.inputError || !hookInput.isPayloadObject) process.exit(0);

const writeToolNames = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
const antigravityWriteToolNames = new Set(['write_to_file', 'replace_file_content', 'multi_replace_file_content']);
const isWriteTool = hookInput.antigravityPayload
  ? antigravityWriteToolNames.has(hookInput.toolName)
  : writeToolNames.has(hookInput.toolName);
if (!isWriteTool) process.exit(0);

const developerRun = developerRunContext(hookInput);

function isProtectedName(basename) {
  const lowercaseBasename = basename.toLowerCase();
  return protectedFiles.has(lowercaseBasename) || protectedPatterns.some(pattern => pattern.test(basename));
}

function existingPath(targetPath) {
  try {
    fs.lstatSync(targetPath);
    return true;
  } catch (error) {
    return error.code !== 'ENOENT';
  }
}

function deny(reason) {
  if (hookInput.antigravityPayload) {
    process.stdout.write(`${JSON.stringify({decision: 'deny', reason})}\n`);
  } else {
    process.stderr.write(`${reason}\n`);
    process.exitCode = 2;
  }
}

function ask(reason) {
  process.stdout.write(`${JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: reason,
    },
  })}\n`);
}

for (const requestedPath of hookInput.targetPaths) {
  const targetPath = path.resolve(hookInput.workingDirectory, requestedPath);
  const basename = path.basename(targetPath);
  if (!isProtectedName(basename) || !existingPath(targetPath)) continue;

  const reason = `Modifying existing ${basename} requires owner approval; fix the source instead of weakening the linter or formatter configuration.`;
  if (developerRun) {
    deny(reason);
    if (!hookInput.antigravityPayload) process.exit(2);
  } else if (!hookInput.antigravityPayload) {
    ask(reason);
  }
  process.exit(0);
}