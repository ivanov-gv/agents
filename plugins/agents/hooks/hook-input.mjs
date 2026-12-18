import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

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
  const workspacePath = isPayloadObject && Array.isArray(payload.workspacePaths) ? payload.workspacePaths[0] : undefined;
  const requestedWorkingDirectory = typeof payload?.cwd === 'string' && payload.cwd
    ? payload.cwd
    : typeof workspacePath === 'string' && workspacePath
      ? workspacePath
      : process.cwd();
  const sharedTargetPath = toolInput.file_path ?? toolInput.notebook_path ?? toolInput.file;
  const targetPaths = antigravityPayload
    ? [toolCall.args?.TargetFile]
    : [sharedTargetPath, ...(Array.isArray(toolInput.edits) ? toolInput.edits.map(edit => edit?.file_path ?? sharedTargetPath) : [])];

  return {
    antigravityPayload,
    command: antigravityPayload ? toolCall.args?.CommandLine : toolInput.command,
    eventName: payload?.hook_event_name ?? payload?.hookEventName,
    inputError,
    isPayloadObject,
    payload,
    sessionId: typeof payload?.session_id === 'string' && payload.session_id
      ? payload.session_id
      : typeof payload?.conversationId === 'string' && payload.conversationId
        ? payload.conversationId
        : undefined,
    source: payload?.source,
    targetPaths: [...new Set(targetPaths.filter(targetPath => typeof targetPath === 'string' && targetPath))],
    toolName: antigravityPayload ? toolCall.name : payload?.tool_name,
    workingDirectory: path.resolve(requestedWorkingDirectory),
  };
}

export function developerRunContext(hookInput) {
  const gitPaths = spawnSync('git', [
    '-C', hookInput.workingDirectory,
    'rev-parse',
    '--path-format=absolute',
    '--show-toplevel',
    '--git-path',
    'agents-developer-run',
  ], {encoding: 'utf8'});
  const [worktreeRoot, developerRunMarker] = gitPaths.stdout?.trimEnd().split(/\r?\n/) ?? [];
  if (gitPaths.error || gitPaths.status !== 0 || !worktreeRoot || !developerRunMarker || !fs.existsSync(developerRunMarker)) return undefined;
  return {worktreeRoot};
}