import { readAgentRecord } from './agentCalls';
import type { Message } from './types';

export type ToolKind = 'web' | 'edit' | 'task' | 'command' | 'search' | 'folder' | 'explore' | 'image' | 'read' | 'tool' | 'thought' | 'system'
  | 'memory' | 'git' | 'agent' | 'skill' | 'question';
const records = new WeakMap<Message, Record<string, any>>();
/** Parse an immutable message once for every transcript consumer. */
export function toolRecord(message: Message): Record<string, any> {
  const cached = records.get(message);
  if (cached) return cached;
  let record: Record<string, any> = {};
  try { const value = JSON.parse(message.content); if (value && typeof value === 'object' && !Array.isArray(value)) record = readAgentRecord(value); } catch { /* Legacy text. */ }
  records.set(message, record);
  return record;
}
export function toolOperationId(callId: string, runId?: string | null, stepId?: string | null): string {
  return runId || stepId ? `tool-${JSON.stringify([runId ?? null, stepId ?? null, callId])}` : `tool-${callId}`;
}
/** A live tool and its saved audit row can have different message IDs. */
export function toolRowKey(message: Message): string {
  const request = toolRecord(message).request;
  return request?.runId && request?.callId
    ? toolOperationId(request.callId, request.runId, request.stepId)
    : message.id;
}
const web = new Set(['WebFetch', 'WebSearch', 'webSearch', 'web_search_call', 'search_web', 'read_url_content', 'view_content_chunk', 'search', 'visit', 'web_search', 'web_open', 'web_find', 'web_fetch', 'web_fetch_url', 'get_weather', 'weather']);
const edits = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit', 'fileChange', 'file_change', 'replace_file_content', 'multi_replace_file_content', 'write_to_file', 'file_write', 'write_file', 'create_file', 'append_file', 'edit_file', 'edit_lines', 'apply_patch', 'multi_edit', 'write_file_base64', 'copy_file', 'move_file', 'delete_file', 'create_directory', 'delete_directory', 'copy_directory', 'move_directory', 'notebook_edit', 'recover_patch', 'format_paths', 'lsp_rename', 'lsp_apply_edit', 'lsp_execute_command']);
const commands = new Set(['Bash', 'PowerShell', 'commandExecution', 'command_execution', 'run_command', 'command_status', 'shell_run', 'run_code', 'execute_command', 'local_run_code', 'local_execute_command', 'process_start', 'process_poll', 'process_write', 'process_stop', 'check_run', 'check_report', 'verification_run', 'verification_report', 'terminal_send', 'terminal_read', 'terminal_open', 'terminal_close']);
const reads = new Set(['Read', 'file_read', 'read_file', 'file_info', 'notebook_read', 'document_inspect', 'document_read', 'view_file', 'open_file']);
const searches = new Set(['Grep', 'Glob', 'grep_search', 'find_by_name', 'file_search', 'search_content', 'glob_files', 'search_files', 'grep', 'find', 'lsp_symbols', 'lsp_references']);
/** Explicit native aliases take precedence over generic argument hints. */
export function toolKindOf(name: string, args: Record<string, unknown> = {}, result: Record<string, unknown> = {}): ToolKind {
  if (typeof name !== 'string') return 'tool';
  const native = name.replace(/^workspace_/, '');
  if (web.has(name)) return 'web';
  // Reading a diff is not an edit, although its result carries one.
  if (/^(?:git|worktree)_/.test(native)) return 'git';
  if (edits.has(native) || typeof result.diff === 'string' || (Array.isArray(result.changes) && result.changes.length > 0)) return 'edit';
  if (['collabAgentToolCall', 'manage_task', 'plan_submit', 'todo_write', 'todo_read', 'subagent', 'workflow_run'].includes(name)) return 'task';
  if (commands.has(name)) return 'command';
  if (native === 'view_image' || native === 'imageView') return 'image';
  if (reads.has(native)) return 'read';
  if (['list_files', 'list_tree', 'list_directory', 'list_dir', 'browse_dir', 'project_inspect'].includes(native)) return 'folder';
  if (searches.has(native)) return 'search';
  switch (args?.acpKind) {
    case 'read': return 'read';
    case 'edit': case 'delete': case 'move': return 'edit';
    case 'fetch': return 'web';
    case 'search': return args?.Query || args?.url ? 'web' : 'search';
    case 'execute': return 'command';
  }
  if (args?.command || args?.CommandLine || args?.code) return 'command';
  // Unknown connector tools retain a neutral label rather than being declared
  // a read merely because they accept a path.
  return 'tool';
}
export function toolFailed(record: Record<string, any>): boolean {
  const result = record.result ?? {};
  return Boolean(result.error || result.isError || ['error', 'failed', 'failure', 'denied', 'interrupted', 'cancelled', 'unknown'].includes(result.status) || record.request?.decision === 'denied');
}
/** Connectors that are LM Code itself. Their tools read as actions, without an owner. */
const BUILT_IN = new Set(['Harness', 'Local', 'Workspace', 'Local execution', 'Skills', 'System', 'Browser', 'Computer', 'Daytona', 'Unavailable']);
/** The server a tool belongs to, when it is not one of LM Code's own. A live row
 * does not know its connector yet, and an agent's own tools need no owner. */
export function toolOwner(request: Record<string, any>): string | undefined {
  if (typeof request.localServerName === 'string' && request.localServerName) return request.localServerName;
  return typeof request.connector !== 'string' || BUILT_IN.has(request.connector) || request.stepId === 'external_tool' ? undefined : request.connector;
}
/** A new or deleted file is often recorded as its text. Show it as the lines
 * that were added or removed, like every other change. */
function wholeFileDiff(path: string, text: string, kind: string): string {
  const removed = /^(?:delete|remove)/.test(kind);
  if (/^@@ /m.test(text) || !removed && !/^(?:create|add)/.test(kind) || !text) return text;
  const lines = text.replace(/\n$/, '').split('\n');
  const range = removed ? `@@ -1,${lines.length} +0,0 @@` : `@@ -0,0 +1,${lines.length} @@`;
  return [removed ? `--- a/${path}` : '--- /dev/null', removed ? '+++ /dev/null' : `+++ b/${path}`, range, ...lines.map(line => (removed ? '-' : '+') + line)].join('\n');
}
export interface ChangedFile { path: string; destination?: string; kind: string; beforeSha256?: string; sha256?: string; diff?: string }
const changed = new WeakMap<Message, ChangedFile[]>();
export function changedFiles(message: Message): ChangedFile[] {
  const cached = changed.get(message);
  if (cached) return cached;
  const files = readChanges(message);
  changed.set(message, files);
  return files;
}
function readChanges(message: Message): ChangedFile[] {
  const record = toolRecord(message), request = record.request ?? record, result = record.result ?? {}, data = result.data ?? result;
  if (message.status !== 'complete' || toolFailed(record) || toolKindOf(request.name ?? '', request.arguments, data) !== 'edit') return [];
  const raw = Array.isArray(data.changes) ? data.changes : [{ ...data, path: data.path ?? request.arguments?.path ?? request.arguments?.file_path ?? request.arguments?.TargetFile }];
  const creates = /^(?:workspace_)?create_file$|^file_write$/.test(request.name ?? '');
  return raw.flatMap((change: Record<string, unknown>) => {
    if (typeof change?.path !== 'string') return [];
    const named = change.kind && typeof change.kind === 'object' && 'type' in change.kind ? change.kind.type : change.kind;
    const kind = typeof named === 'string' ? named : creates ? 'create' : /create/.test(request.name ?? '') ? 'write' : 'edit';
    const body = typeof change.diff === 'string' ? change.diff : creates && !data.reformatted && !Array.isArray(data.changes) ? request.arguments?.content : undefined;
    return [{
      path: change.path, destination: typeof change.destination === 'string' ? change.destination : undefined, kind,
      beforeSha256: typeof change.beforeSha256 === 'string' ? change.beforeSha256 : undefined,
      sha256: typeof change.sha256 === 'string' ? change.sha256 : undefined,
      diff: typeof body === 'string' ? wholeFileDiff(change.path, body, kind) : undefined,
    }];
  });
}


export function imageArtifactIds(message: Message): string[] {
  const result = toolRecord(message).result;
  const ids: unknown = result?._screenshotArtifactIds ?? result?.data?._screenshotArtifactIds;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && /^art_[a-f0-9]{32}$/.test(id)).slice(0, 2) : [];
}
