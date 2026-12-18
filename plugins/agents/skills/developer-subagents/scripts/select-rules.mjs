#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const skillsDirectory = path.resolve(scriptDirectory, '..', '..');
const skillNames = fs.readdirSync(skillsDirectory, {withFileTypes: true})
  .filter(entry => entry.isDirectory())
  .map(entry => entry.name)
  .sort();
const knownSkills = new Set(skillNames);

function readSkillRules(skill) {
  const skillPath = path.join(skillsDirectory, skill, 'SKILL.md');
  const skillText = fs.readFileSync(skillPath, 'utf8');
  const body = skillText.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
  const lines = body.split(/\r?\n/);
  const rulesIndex = lines.findIndex(line => /^## Rules\s*$/.test(line));
  if (rulesIndex < 0) return body.trim();

  const nextSectionIndex = lines.findIndex((line, index) => index > rulesIndex && /^#{1,2} /.test(line));
  return lines.slice(rulesIndex + 1, nextSectionIndex < 0 ? undefined : nextSectionIndex).join('\n').trim();
}

function globToRegExp(glob) {
  let source = '^';
  for (let index = 0; index < glob.length; index++) {
    const character = glob[index];
    if (character === '*' && glob[index + 1] === '*') {
      if (glob[index + 2] === '/') {
        source += '(?:.*/)?';
        index += 2;
      } else {
        source += '.*';
        index++;
      }
    } else if (character === '*') {
      source += '[^/]*';
    } else if (character === '?') {
      source += '[^/]';
    } else {
      source += character.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`${source}$`);
}

function requiredFileExistsInPathAncestors(projectRoot, requestedPath, requiredFile) {
  const absoluteRequestedPath = path.resolve(projectRoot, requestedPath);
  const relativeRequestedPath = path.relative(projectRoot, absoluteRequestedPath);
  const requestedPathIsOutsideProject = relativeRequestedPath === '..' ||
    relativeRequestedPath.startsWith(`..${path.sep}`) || path.isAbsolute(relativeRequestedPath);
  if (requestedPathIsOutsideProject) return false;

  let currentDirectory = absoluteRequestedPath === projectRoot ? projectRoot : path.dirname(absoluteRequestedPath);
  while (true) {
    if (fs.existsSync(path.resolve(currentDirectory, requiredFile))) return true;
    if (currentDirectory === projectRoot) return false;
    currentDirectory = path.dirname(currentDirectory);
  }
}

function guidelineAppliesToRequestedPaths(guideline, requestedPaths, projectRoot) {
  const pathPatterns = guideline.paths.map(globToRegExp);
  return requestedPaths.some(requestedPath => {
    if (!pathPatterns.some(pattern => pattern.test(requestedPath))) return false;
    return (guideline.requires ?? []).every(requiredFile =>
      requiredFileExistsInPathAncestors(projectRoot, requestedPath, requiredFile));
  });
}

function isWithinDirectory(directory, target) {
  const relativePath = path.relative(directory, target);
  return relativePath === '' || (relativePath !== '..' && !relativePath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativePath));
}

function readProjectGuidelines(manifestPath, projectRoot) {
  let manifestStat;
  try {
    manifestStat = fs.lstatSync(manifestPath);
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw new Error(`Invalid project guideline manifest ${manifestPath}: cannot inspect manifest: ${error.message}`);
  }

  let realProjectRoot;
  let realManifestPath;
  try {
    realProjectRoot = fs.realpathSync(projectRoot);
    realManifestPath = fs.realpathSync(manifestPath);
  } catch (error) {
    throw new Error(`Invalid project guideline manifest ${manifestPath}: cannot resolve manifest: ${error.message}`);
  }
  const manifestIsSymlink = manifestStat.isSymbolicLink();
  if (!isWithinDirectory(realProjectRoot, realManifestPath)) {
    const manifestType = manifestIsSymlink ? 'manifest symlink' : 'manifest';
    throw new Error(`Invalid project guideline manifest ${manifestPath}: ${manifestType} resolves outside the project`);
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(realManifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`Invalid project guideline manifest ${manifestPath}: ${error.message}`);
  }

  if (!Array.isArray(manifest?.guidelines)) {
    throw new Error(`Invalid project guideline manifest ${manifestPath}: guidelines must be an array`);
  }
  for (const [index, guideline] of manifest.guidelines.entries()) {
    const hasSource = typeof guideline?.source === 'string' && guideline.source.length > 0;
    const hasPaths = Array.isArray(guideline?.paths) && guideline.paths.every(pathGlob => typeof pathGlob === 'string');
    const hasValidRequires = guideline?.requires === undefined ||
      (Array.isArray(guideline.requires) && guideline.requires.every(requiredFile => typeof requiredFile === 'string'));
    if (!hasSource || !hasPaths || !hasValidRequires) {
      throw new Error(`Invalid project guideline manifest ${manifestPath}: guideline ${index + 1} must have a source, paths, and optional requires array`);
    }

    const source = guideline.source;
    if (path.isAbsolute(source) || /[\s\p{Cc}]/u.test(source)) {
      throw new Error(`Invalid project guideline manifest ${manifestPath}: guideline ${index + 1} source must be relative and contain no whitespace or control characters`);
    }

    let realSourcePath;
    try {
      realSourcePath = fs.realpathSync(path.resolve(projectRoot, source));
    } catch (error) {
      throw new Error(`Invalid project guideline manifest ${manifestPath}: guideline ${index + 1} source cannot be resolved: ${error.message}`);
    }
    if (!isWithinDirectory(realProjectRoot, realSourcePath)) {
      throw new Error(`Invalid project guideline manifest ${manifestPath}: guideline ${index + 1} source resolves outside the project`);
    }
    let sourceIsFile;
    try {
      sourceIsFile = fs.statSync(realSourcePath).isFile();
    } catch (error) {
      throw new Error(`Invalid project guideline manifest ${manifestPath}: guideline ${index + 1} source cannot be inspected: ${error.message}`);
    }
    if (!sourceIsFile) {
      throw new Error(`Invalid project guideline manifest ${manifestPath}: guideline ${index + 1} source is not a regular file`);
    }
  }
  return manifest.guidelines;
}

const commandArguments = process.argv.slice(2);
const rulesOnly = commandArguments[0] === '--rules-only';
const argumentOffset = rulesOnly ? 1 : 0;
const selectorArguments = commandArguments.slice(argumentOffset);
const separatorIndex = selectorArguments.indexOf('--');
const pathArguments = selectorArguments[0] === '--paths';
const pathsFromArguments = selectorArguments[0] === '--paths-from';
const pathSelectionArguments = pathArguments || pathsFromArguments;
const misplacedPathsFlag = selectorArguments.slice(1).some(argument => argument === '--paths' || argument === '--paths-from');
const skillsBeforeSeparatorWithoutPaths = !pathSelectionArguments && separatorIndex > 0;
const invalidPathsFromArguments = pathsFromArguments && (
  !selectorArguments[1] || selectorArguments[1] === '--' ||
  (separatorIndex >= 0 && separatorIndex !== 2) ||
  (separatorIndex < 0 && selectorArguments.length !== 2)
);
if (misplacedPathsFlag || skillsBeforeSeparatorWithoutPaths || invalidPathsFromArguments) {
  process.stderr.write('usage: select-rules.mjs [--rules-only] [--paths <path>... -- | --paths-from <file> [-- <skill>...]] [<skill>...]\n');
  process.exit(2);
}
const pathFileContents = pathsFromArguments ? fs.readFileSync(selectorArguments[1], 'utf8') : '';
const pathFileDelimiter = pathFileContents.includes('\0') ? '\0' : /\r?\n/;
const pathsFromFile = pathsFromArguments ? pathFileContents.split(pathFileDelimiter).filter(Boolean) : [];
const requestedPathValues = pathsFromArguments
  ? pathsFromFile
  : pathArguments
    ? selectorArguments.slice(1, separatorIndex < 0 ? undefined : separatorIndex)
    : [];
const requestedPaths = requestedPathValues.map(requestedPath => requestedPath.replace(/^\.\//, ''));
const requestedSkills = pathSelectionArguments
  ? (separatorIndex < 0 ? [] : selectorArguments.slice(separatorIndex + 1))
  : (separatorIndex < 0 ? selectorArguments : selectorArguments.slice(separatorIndex + 1));
const pathSelectedSkills = [];
let selectedProjectGuidelineSources;
if (pathSelectionArguments) {
  const projectRoot = process.cwd();
  if (requestedPaths.length) {
    const guidelinesPath = path.resolve(skillsDirectory, '..', 'guidelines.json');
    const guidelines = JSON.parse(fs.readFileSync(guidelinesPath, 'utf8')).guidelines;
    for (const guideline of guidelines) {
      if (guidelineAppliesToRequestedPaths(guideline, requestedPaths, projectRoot)) pathSelectedSkills.push(guideline.skill);
    }
  }

  const projectGuidelinesPath = path.join(projectRoot, '.agents/guidelines.json');
  let projectGuidelines;
  try {
    projectGuidelines = readProjectGuidelines(projectGuidelinesPath, projectRoot);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(2);
  }
  if (projectGuidelines !== undefined) {
    const matchingProjectGuidelines = projectGuidelines.filter(guideline =>
      guidelineAppliesToRequestedPaths(guideline, requestedPaths, projectRoot));
    selectedProjectGuidelineSources = [...new Set(matchingProjectGuidelines.map(guideline => guideline.source))];
  }
}

const selectedSkills = [...new Set([...pathSelectedSkills, ...requestedSkills])];
const unknownSkills = requestedSkills.filter(skill => !knownSkills.has(skill));
if (unknownSkills.length) {
  process.stderr.write(`Unknown skill: ${unknownSkills.join(', ')}\nKnown skills: ${skillNames.join(', ')}\n`);
  process.exitCode = 1;
} else {
  const developerRulesPath = path.resolve(scriptDirectory, '..', 'developer-rules.md');
  const developerRules = fs.readFileSync(developerRulesPath, 'utf8');
  process.stderr.write(`select-rules: ${selectedSkills.join(' ')}\n`);
  if (selectedProjectGuidelineSources !== undefined) {
    process.stderr.write(`project-guidelines: ${selectedProjectGuidelineSources.join(' ')}\n`);
  }
  if (rulesOnly) {
    const output = selectedSkills.map(readSkillRules).join('\n\n');
    if (output) process.stdout.write(`${output}\n`);
  } else if (!selectedSkills.length) {
    process.stdout.write(developerRules);
  } else {
    const output = [developerRules.trimEnd()];
    for (const skill of selectedSkills) output.push(`# Rules from ${skill}\n${readSkillRules(skill)}`);
    process.stdout.write(`${output.join('\n\n')}\n`);
  }
}