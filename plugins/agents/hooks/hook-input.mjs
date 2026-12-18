import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

const claudeAndJunieWriteToolNames = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'apply_patch']);
const antigravityWriteToolNames = new Set(['edit_file', 'write_file', 'write_to_file', 'replace_file_content', 'multi_replace_file_content']);

export function readHookInput() {
  let payload;
  let inputError;
  try {
    payload = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch (error) {
    inputError = error;
  }

  const isPayloadObject = payload !== null && typeof payload === 'object' && !Array.isArray(payload);
  const antigravityPayload = isPayloadObject && Object.hasOwn(payload, 'toolCall');
  const toolCall = antigravityPayload && payload.toolCall && typeof payload.toolCall === 'object' ? payload.toolCall : {};
  const toolInput = isPayloadObject && payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : {};
  const applyPatchPayload = !antigravityPayload && payload?.tool_name === 'apply_patch';
  const reportedToolName = antigravityPayload ? toolCall.name : payload?.tool_name;
  const toolName = applyPatchPayload ? 'Edit' : reportedToolName;
  const patchPathMatches = applyPatchPayload && typeof toolInput.patch === 'string'
    ? toolInput.patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): ([^\r\n]+)$/gm)
    : [];
  const patchTargetPaths = [...patchPathMatches].map(([, targetPath]) => targetPath);
  const projectPath = typeof payload?.project_path === 'string' && payload.project_path
    ? payload.project_path
    : undefined;
  const cwd = typeof payload?.cwd === 'string' && payload.cwd ? payload.cwd : undefined;
  const workspacePath = isPayloadObject && Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : undefined;
  const workspaceWorkingDirectory = typeof workspacePath === 'string' && workspacePath ? workspacePath : process.cwd();
  const requestedWorkingDirectory = projectPath ?? cwd ?? workspaceWorkingDirectory;
  const sharedTargetPath = toolInput.file_path ?? toolInput.notebook_path ?? toolInput.file;
  const antigravityTargetPath = [toolCall.args?.Path, toolCall.args?.TargetFile, toolCall.args?.AbsolutePath]
    .find(targetPath => typeof targetPath === 'string' && targetPath);
  const targetPaths = antigravityPayload
    ? [antigravityTargetPath]
    : [sharedTargetPath, ...(Array.isArray(toolInput.edits) ? toolInput.edits.map(edit => edit?.file_path ?? sharedTargetPath) : []), ...patchTargetPaths];
  const isWriteTool = antigravityPayload
    ? antigravityWriteToolNames.has(reportedToolName)
    : claudeAndJunieWriteToolNames.has(reportedToolName);

  return {
    antigravityPayload,
    command: antigravityPayload ? toolCall.args?.CommandLine : toolInput.command,
    eventName: payload?.hook_event_name ?? payload?.hookEventName,
    inputError,
    isWriteTool,
    isPayloadObject,
    payload,
    sessionId: typeof payload?.session_id === 'string' && payload.session_id
      ? payload.session_id
      : typeof payload?.conversationId === 'string' && payload.conversationId
        ? payload.conversationId
        : undefined,
    source: payload?.source,
    targetPaths: [...new Set(targetPaths.filter(targetPath => typeof targetPath === 'string' && targetPath))],
    toolName,
    workingDirectory: path.resolve(requestedWorkingDirectory),
  };
}

export function developerRunContext(hookInput) {
  const markerDirectories = [process.env.AGENTS_DEVELOPER_WORKTREE, hookInput.workingDirectory]
    .filter(directory => typeof directory === 'string' && directory);
  for (const directory of new Set(markerDirectories)) {
    const developerRun = developerRunAt(directory);
    if (developerRun) return developerRun;
  }
  return undefined;
}

function developerRunAt(directory) {
  const gitPaths = spawnSync('git', [
    '-C', directory,
    'rev-parse',
    '--path-format=absolute',
    '--show-toplevel',
    '--git-path',
    'agents-developer-run',
  ], {encoding: 'utf8'});
  const [worktreeRoot, developerRunMarker] = gitPaths.stdout?.trimEnd().split(/\r?\n/) ?? [];
  if (gitPaths.error || gitPaths.status !== 0 || !worktreeRoot || !developerRunMarker) return undefined;

  let markerContents;
  try {
    markerContents = fs.readFileSync(developerRunMarker, 'utf8').trim();
  } catch {
    return undefined;
  }
  if (!/^[1-9]\d*$/.test(markerContents)) return undefined;

  const markerPid = Number(markerContents);
  if (!Number.isSafeInteger(markerPid)) return undefined;
  try {
    process.kill(markerPid, 0);
  } catch (error) {
    if (error.code !== 'EPERM') return undefined;
  }
  return {worktreeRoot};
}