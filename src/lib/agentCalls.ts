type Args = Record<string, unknown>;

/** Connected agents that speak the Agent Client Protocol describe a call with a
 * sentence and a kind ("File /project/src/a.ts", `read`), and report the result
 * as text. This reads both back into the form LM Code's own tools have, so rows,
 * groups, counts and opened steps treat every agent alike. */

const text = (...values: unknown[]) => values.find((value): value is string => typeof value === 'string' && value.trim() !== '');
const whole = (...values: unknown[]) => values.find((value): value is number => typeof value === 'number' && Number.isInteger(value));
const present = (args: Args): Args => Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null && value !== undefined));

/** Fields that are renamed below, and settings of the agent's own tool that say
 * nothing about what was asked. */
const INTERNAL = new Set(['acpKind', 'cwd', 'Cwd', 'Path', 'AbsolutePath', 'TargetFile', 'DirectoryPath', 'path', 'StartLine', 'EndLine', 'Query', 'query', 'Url', 'url',
  'CommandLine', 'command', 'Content', 'Overwrite', 'Target', 'Replacement', 'toolSummary', 'toolAction', 'WaitMsBeforeAsync', 'NotificationTimeoutSeconds']);

/** The call in LM Code's own words, or nothing when it did not come from such an
 * agent or does not say enough. Reading a call twice changes nothing. */
export function agentCall(name: string, args: Args | undefined): { name: string; args: Args } | undefined {
  if (!args || !('acpKind' in args)) return;
  const path = text(args.path, args.Path, args.AbsolutePath, args.TargetFile, args.DirectoryPath);
  const query = text(args.query, args.Query);
  const url = text(args.url, args.Url);
  const command = text(args.command, args.CommandLine);
  const rest = present(Object.fromEntries(Object.entries(args).filter(([key]) => !INTERNAL.has(key))));
  const call = (canonical: string, values: Args) => ({ name: canonical, args: { ...present(values), ...rest } });
  switch (args.acpKind) {
    case 'read':
      if (path) return call(/^(?:Directory|Folder|List)/i.test(name) || name === 'list_directory' ? 'list_directory' : 'read_file',
        { path, start_line: whole(args.StartLine, args.start_line), end_line: whole(args.EndLine, args.end_line) });
      break;
    case 'edit': {
      if (!path) break;
      const content = text(args.Content, args.content);
      const edited = { path, content, old_text: text(args.Target, args.old_text), new_text: text(args.Replacement, args.new_text) };
      return call(content === undefined ? 'edit_file' : args.Overwrite === true || name === 'write_file' ? 'write_file' : 'create_file', edited);
    }
    case 'delete':
      if (path) return call('delete_file', { path });
      break;
    case 'move':
      if (path) return call('move_file', { path });
      break;
    case 'search':
      // Only a search of the web puts its place in the title.
      if (url || query && (args.Query || name === 'web_search' || /\bon (?:the )?web$/i.test(name))) return call('web_search', { query, url });
      if (query) return call('search_content', { query, path });
      break;
    case 'fetch':
      if (url) return call('web_fetch', { url });
      break;
    case 'execute':
      if (command) return call('run_command', { command, cwd: text(args.cwd, args.Cwd), description: text(args.description, args.toolSummary) });
      break;
    default: {
      const tool = /^Run (\w+)$/.exec(name)?.[1] ?? (/^\w+$/.test(name) ? name : undefined);
      if (tool === 'manage_task') return call(/kill|stop|cancel/i.test(String(args.Action)) ? 'process_stop' : 'command_status', {});
      if (tool) return call(tool, {});
    }
  }
}

/** "Command exited with code 1.", around what the command printed. */
const COMMAND = /^(?:Duration: (\d+(?:\.\d+)?)s\n)?Command exited with code (\d+)\.\n\n(?:Command output:\n|No output from the command\.\n?)/;
const SHORTENED = /^The tool's output was truncated[^\n]*\n+(?:Here is a preview[^\n]*\n)?/;
const LINES = /^Showing lines \d+-\d+ of (\d+)\n(?=\d+: )/;

/** Whether a result says nothing but that the call is over. */
export function isBlankResult(result: Args): boolean {
  return Object.entries(result).every(([key, value]) => key === 'durationMs' || value === null || value === '');
}

/** The result of `agentCall`. Exit codes and line counts the agent wrote into the
 * text become fields, and the text is what the tool itself returned. */
export function agentResult(name: string, args: Args, result: Args): Args {
  if (typeof result.stdout !== 'string' || !result.stdout) return result;
  const shortened = SHORTENED.test(result.stdout);
  const output = shortened ? result.stdout.replace(SHORTENED, '') : result.stdout;
  const more = shortened ? { shortened } : {};
  if (name === 'run_command') {
    const head = COMMAND.exec(output);
    if (!head) return { ...result, ...more, stdout: output };
    const exitCode = typeof result.exitCode === 'number' ? result.exitCode : Number(head[2]);
    return { ...result, ...more, stdout: output.slice(head[0].length), exitCode, ...(exitCode && { isError: true }) };
  }
  if (name === 'read_file' && !result.error && !result.isError) {
    const lines = LINES.exec(output);
    const { stdout: _stdout, ...others } = result;
    return { ...others, ...more, path: args.path, content: lines ? output.slice(lines[0].length) : output, ...(lines && { totalLines: Number(lines[1]) }) };
  }
  return { ...result, ...more, stdout: output };
}

/** A tool record with its call and result in LM Code's own form. */
export function readAgentRecord(record: Record<string, any>): Record<string, any> {
  const request = record.request;
  const call = request && typeof request === 'object' ? agentCall(String(request.name ?? ''), request.arguments) : undefined;
  if (!call) return record;
  const result = record.result;
  return { ...record, request: { ...request, name: call.name, arguments: call.args, title: request.title ?? request.name },
    ...(result && typeof result === 'object' && !Array.isArray(result) && { result: agentResult(call.name, call.args, result) }) };
}
