import { agentCall } from './agentCalls';
import { changeWords, editKind } from './fileChange';
import { commandLooks, displayCommand, type Look } from './shellCommand';
import { toolKindOf, type ChangedFile, type ToolKind } from './toolActivity';

type Args = Record<string, unknown>;

/** What a row says about one call. Drafts, running calls, finished calls and
 * groups all read this, so a step keeps its wording from start to finish. */
export interface ToolWords {
  kind: ToolKind;
  /** Requested, running and finished. Empty when the target says it all. */
  ask: string;
  live: string;
  done: string;
  target: string;
  /** The target is code, shown in the code font. */
  mono?: boolean;
  /** What the call looked at, when looking is all it did. */
  looks?: Look[];
}

type Entry = [kind: ToolKind, ask: string, live: string, done: string, target?: (args: Args) => string | undefined];

const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const first = (...values: unknown[]) => values.map(value => Array.isArray(value) && value.every(entry => typeof entry === 'string') ? value.join(' · ') : value).map(text).find(Boolean);
const list = (value: unknown, key?: string) => (Array.isArray(value) ? value : [])
  .flatMap(entry => text(key && entry && typeof entry === 'object' ? (entry as Args)[key] : entry) ?? []);
/** get_issue and getIssue both read as "get issue". */
const spaced = (value: string) => value.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase();

const pathOf = (args: Args) => first(args.path, args.file_path, args.filePath, args.notebook_path, args.AbsolutePath, args.TargetFile, args.DirectoryPath, args.SearchDirectory);
const pathsOf = (args: Args) => {
  const paths = [...list(args.paths), ...list(args.files, 'path'), ...list(args.files), ...list(args.changes, 'path')];
  return paths.length ? paths : pathOf(args) ? [pathOf(args)!] : [];
};
const several = (paths: string[], noun = 'files') => paths.length > 1 ? `${paths.length} ${noun}` : paths[0];
const queryOf = (args: Args) => first(args.query, args.Query, args.question, args.pattern, args.Pattern, args.queries, args.regex, args.term,
  (args.action as Args | null)?.query, (args.action as Args | null)?.queries);
const folderOf = (args: Args) => { const path = pathOf(args); return !path || path === '.' || path === './' ? 'the project folder' : path; };

/** example.com/docs rather than the whole address. */
function address(args: Args) {
  const value = first(args.url, args.Url, args.uri, (args.action as Args | null)?.url, args.urls);
  if (!value) return;
  try {
    const url = new URL(value);
    return url.hostname.replace(/^www\./, '') + (url.pathname === '/' ? '' : decodeURI(url.pathname));
  } catch { return value; }
}

const read = (target = pathOf): Entry => ['read', 'Read', 'Reading', 'Read', target];
const search: Entry = ['search', 'Search for', 'Searching for', 'Searched for', queryOf];
const glob: Entry = ['search', 'Find files matching', 'Finding files matching', 'Found files matching', queryOf];
const folder: Entry = ['folder', 'List', 'Listing', 'Listed', folderOf];
const webSearch: Entry = ['web', 'Search the web', 'Searching the web', 'Searched the web', queryOf];
const webOpen: Entry = ['web', 'Open', 'Opening', 'Opened', args => address(args) ?? queryOf(args)];
const output: Entry = ['command', 'Read process output', 'Reading process output', 'Read process output'];
const stop: Entry = ['command', 'Stop the process', 'Stopping the process', 'Stopped the process'];
const code: Entry = ['command', 'Run code', 'Running code', 'Ran code', args => first(args.language)];
const agent: Entry = ['agent', 'Start an agent', 'Running an agent', 'Ran an agent', args => first(args.label, args.description, args.taskName, args.prompt, args.Prompt)];
const tasks: Entry = ['task', 'Update the tasks', 'Updating the tasks', 'Updated the tasks', args => first(args.title, args.subject)];
const plan: Entry = ['task', 'Propose a plan', 'Writing a plan', 'Proposed a plan', args => first(args.summary)];
const question: Entry = ['question', 'Ask you', 'Asking you', 'Asked you', args => first(args.question, list(args.questions, 'question')[0])];
const skill: Entry = ['skill', 'Load a skill', 'Loading a skill', 'Loaded a skill', args => first(args.skill_id, args.skill, args.name, args.command)];
const screenshot: Entry = ['image', 'Take a screenshot', 'Taking a screenshot', 'Took a screenshot'];
const toolSearch: Entry = ['tool', 'Look for a tool', 'Looking for a tool', 'Looked for a tool', queryOf];

/** Names are compared without the `workspace_` prefix. Tools that change files
 * take their words from `fileChange.ts`, and commands show the command. */
const WORDS = new Map(Object.entries<Entry>({
  read_file: read(), file_read: read(), Read: read(), view_file: read(), open_file: read(), NotebookRead: read(), notebook_read: read(),
  read_files: read(args => several(pathsOf(args))),
  document_read: read(),
  media_inspect: ['read', 'Look at', 'Looking at', 'Looked at', pathOf],
  repositories_read: read(args => first(args.repository, args.tool)),
  outline: ['read', 'Outline', 'Outlining', 'Outlined', args => several(pathsOf(args))],
  file_info: ['read', 'Check', 'Checking', 'Checked', pathOf],
  document_inspect: ['read', 'Inspect', 'Inspecting', 'Inspected', pathOf],
  artifact_read: ['read', 'Read saved output', 'Reading saved output', 'Read saved output'],
  development_guide: ['read', 'Read the development guide', 'Reading the development guide', 'Read the development guide'],
  preset_guide: ['read', 'Read the preset guide', 'Reading the preset guide', 'Read the preset guide'],

  list_files: folder, list_tree: folder, list_directory: folder, list_dir: folder, browse_dir: folder, LS: folder, list: folder,
  project_inspect: ['folder', 'Inspect the project', 'Inspecting the project', 'Inspected the project'],

  search_content: search, search_files: search, file_search: search, grep_search: search, Grep: search, grep: search, find: search,
  glob_files: glob, find_by_name: glob, Glob: glob, glob: glob,
  semantic_search: ['search', 'Search the code for', 'Searching the code for', 'Searched the code for', queryOf],
  lsp_symbols: ['search', 'Look up symbols', 'Looking up symbols', 'Looked up symbols', args => queryOf(args) ?? pathOf(args)],
  lsp_references: ['search', 'Find references', 'Finding references', 'Found references', pathOf],
  lsp_definition: ['search', 'Find the definition', 'Finding the definition', 'Found the definition', pathOf],
  lsp_implementations: ['search', 'Find implementations', 'Finding implementations', 'Found implementations', pathOf],
  lsp_hover: ['search', 'Look up a type', 'Looking up a type', 'Looked up a type', pathOf],
  lsp_diagnostics: ['read', 'Check for problems', 'Checking for problems', 'Checked for problems', pathOf],
  lsp_code_actions: ['read', 'Look for quick fixes', 'Looking for quick fixes', 'Looked for quick fixes', pathOf],
  lsp_prepare_code_action: ['edit', 'Prepare a quick fix', 'Preparing a quick fix', 'Prepared a quick fix', pathOf],
  lsp_prepare_rename: ['edit', 'Prepare a rename', 'Preparing a rename', 'Prepared a rename', pathOf],
  lsp_rename: ['edit', 'Rename a symbol', 'Renaming a symbol', 'Renamed a symbol', args => first(args.new_name, args.newName) ?? pathOf(args)],
  lsp_apply_edit: ['edit', 'Apply an edit', 'Applying an edit', 'Applied an edit', pathOf],
  lsp_execute_command: ['command', 'Run a language server command', 'Running a language server command', 'Ran a language server command', args => first(args.command)],

  web_search: webSearch, WebSearch: webSearch, webSearch, web_search_call: webSearch, search_web: webSearch, search: webSearch,
  web_open: webOpen, web_fetch: webOpen, web_fetch_url: webOpen, WebFetch: webOpen, webfetch: webOpen, visit: webOpen, read_url_content: webOpen, view_content_chunk: webOpen,
  web_find: ['web', 'Find on the page', 'Finding on the page', 'Found on the page', args => first(args.term) ?? queryOf(args)],
  get_weather: ['web', 'Check the weather', 'Checking the weather', 'Checked the weather', args => first(args.location, args.city)],
  weather: ['web', 'Check the weather', 'Checking the weather', 'Checked the weather', args => first(args.location, args.city)],

  view_image: ['image', 'View', 'Viewing', 'Viewed', pathOf],
  imageView: ['image', 'View', 'Viewing', 'Viewed', pathOf],
  open_preview: ['web', 'Open a preview', 'Opening a preview', 'Opened a preview', pathOf],

  memory_recall: ['memory', 'Check memory', 'Checking memory', 'Checked memory'],
  memory_teach: ['memory', 'Save to memory', 'Saving to memory', 'Saved to memory', args => first(args.fact)],
  taste_recall: ['memory', 'Check your preferences', 'Checking your preferences', 'Checked your preferences'],
  taste_teach: ['memory', 'Save a preference', 'Saving a preference', 'Saved a preference', args => first(args.note)],
  organization_search: ['memory', 'Search your organization', 'Searching your organization', 'Searched your organization', queryOf],

  git_status: ['git', 'Check Git status', 'Checking Git status', 'Checked Git status'],
  git_diff: ['git', 'Review the diff', 'Reviewing the diff', 'Reviewed the diff', args => several(pathsOf(args))],
  git_history: ['git', 'Read the Git history', 'Reading the Git history', 'Read the Git history'],
  git_stage: ['git', 'Stage', 'Staging', 'Staged', args => several(pathsOf(args)) ?? 'changes'],
  git_unstage: ['git', 'Unstage', 'Unstaging', 'Unstaged', args => several(pathsOf(args)) ?? 'changes'],
  git_commit: ['git', 'Commit', 'Committing', 'Committed', args => first(args.message)?.split('\n')[0] ?? 'changes'],
  git_branch: ['git', 'Switch branch', 'Switching branch', 'Switched branch', args => first(args.name)],
  worktree_enter: ['git', 'Open a worktree', 'Opening a worktree', 'Opened a worktree', args => first(args.name)],
  worktree_exit: ['git', 'Leave the worktree', 'Leaving the worktree', 'Left the worktree'],
  worktree_list: ['git', 'List worktrees', 'Listing worktrees', 'Listed worktrees'],

  process_poll: output, BashOutput: output, TaskOutput: output, command_status: output, terminal_read: output,
  process_stop: stop, KillShell: stop, KillBash: stop, TaskStop: stop,
  process_write: ['command', 'Send input', 'Sending input', 'Sent input', args => first(args.input)],
  terminal_create: ['command', 'Open a terminal', 'Opening a terminal', 'Opened a terminal'],
  terminal_open: ['command', 'Open a terminal', 'Opening a terminal', 'Opened a terminal'],
  terminal_send: ['command', 'Send input', 'Sending input', 'Sent input', args => first(args.input)],
  terminal_close: ['command', 'Close the terminal', 'Closing the terminal', 'Closed the terminal'],
  check_run: ['command', 'Run checks', 'Running checks', 'Ran checks'],
  check_report: ['command', 'Check results', 'Waiting for the checks', 'Check results'],
  verification_run: ['command', 'Verify the changes', 'Verifying the changes', 'Verified the changes'],
  verification_report: ['command', 'Verification results', 'Waiting for the verification', 'Verification results'],
  verification_compare: ['command', 'Compare verification runs', 'Comparing verification runs', 'Compared verification runs'],
  run_code: code, local_run_code: code,
  ptc_run: ['command', 'Run several tools', 'Running several tools', 'Ran several tools'],
  install_package: ['command', 'Install', 'Installing', 'Installed', args => first(args.package)],
  local_install_package: ['command', 'Install', 'Installing', 'Installed', args => first(args.package)],

  subagent: agent, Task: agent, Agent: agent, collabAgentToolCall: agent,
  workflow_run: ['agent', 'Run a workflow', 'Running a workflow', 'Ran a workflow', args => several(list(args.steps, 'label'), 'agents')],
  ralph_run: ['agent', 'Work toward a goal', 'Working toward a goal', 'Worked toward a goal', args => first(args.objective)],
  delegate_task: ['agent', 'Give an agent a task', 'Working with another agent', 'Gave an agent a task', args => first(args.title, args.task)],
  wait_for_task: ['agent', 'Wait for an agent', 'Waiting for an agent', 'Heard back from an agent'],
  message_task: ['agent', 'Message an agent', 'Messaging an agent', 'Messaged an agent', args => first(args.message)],
  cancel_task: ['agent', 'Stop an agent', 'Stopping an agent', 'Stopped an agent'],
  read_thread: ['read', 'Read earlier messages', 'Reading earlier messages', 'Read earlier messages'],
  send_message: ['agent', 'Message an agent', 'Messaging an agent', 'Messaged an agent', args => first(args.message)],
  interrupt_agent: ['agent', 'Stop an agent', 'Stopping an agent', 'Stopped an agent'],
  list_agents: ['agent', 'Check on agents', 'Checking on agents', 'Checked on agents'],
  list_subagent_models: ['agent', 'List agent models', 'Listing agent models', 'Listed agent models'],

  plan_submit: plan, ExitPlanMode: plan,
  EnterPlanMode: ['task', 'Plan first', 'Planning first', 'Planned first'],
  ask_user: question, ask_question: question, AskUserQuestion: question,
  TodoWrite: ['task', 'Update the plan', 'Updating the plan', 'Updated the plan'],
  todowrite: ['task', 'Update the plan', 'Updating the plan', 'Updated the plan'],
  todo_write: ['task', 'Update the plan', 'Updating the plan', 'Updated the plan'],
  todo_add: ['task', 'Add to the plan', 'Adding to the plan', 'Added to the plan', args => first(args.text)],
  todo_update: ['task', 'Update the plan', 'Updating the plan', 'Updated the plan'],
  goal_set: ['task', 'Set the goal', 'Setting the goal', 'Set the goal', args => first(args.objective)],
  goal_clear: ['task', 'Clear the goal', 'Clearing the goal', 'Cleared the goal'],
  goal_status: ['task', 'Check the goal', 'Checking the goal', 'Checked the goal'],
  goal_update: ['task', 'Update the goal', 'Updating the goal', 'Updated the goal', args => first(args.note)],
  manage_task: tasks, task_create: tasks, task_update: tasks, task_delete: tasks, TaskCreate: tasks, TaskUpdate: tasks,
  task_get: ['task', 'Check the tasks', 'Checking the tasks', 'Checked the tasks'],
  task_list: ['task', 'Check the tasks', 'Checking the tasks', 'Checked the tasks'],
  TaskGet: ['task', 'Check the tasks', 'Checking the tasks', 'Checked the tasks'],
  TaskList: ['task', 'Check the tasks', 'Checking the tasks', 'Checked the tasks'],
  report_findings: ['task', 'Report findings', 'Reporting findings', 'Reported findings', args => several(list(args.findings, 'summary'), 'findings')],
  list_findings: ['task', 'List findings', 'Listing findings', 'Listed findings'],
  resolve_finding: ['task', 'Resolve a finding', 'Resolving a finding', 'Resolved a finding', args => first(args.note)],
  research_pause: ['task', 'Pause the research', 'Pausing the research', 'Paused the research'],
  research_resume: ['task', 'Resume the research', 'Resuming the research', 'Resumed the research'],
  research_cancel: ['task', 'Cancel the research', 'Cancelling the research', 'Cancelled the research'],
  research_progress: ['task', 'Check the research', 'Checking the research', 'Checked the research'],

  skill_list: ['skill', 'List skills', 'Listing skills', 'Listed skills'],
  skill_load: skill, Skill: skill, SlashCommand: skill,
  skills_read_file: ['skill', 'Read a skill file', 'Reading a skill file', 'Read a skill file', pathOf],
  tool_search: toolSearch, ToolSearch: toolSearch,
  tool_invoke: ['tool', 'Use a tool', 'Using a tool', 'Used a tool'],
  tool: ['tool', 'Echo', 'Echoing', 'Echoed', args => first(args.input)],
  models: ['tool', 'Look up models', 'Looking up models', 'Looked up models', queryOf],
  system_time: ['system', 'Check the time', 'Checking the time', 'Checked the time'],
  session_rename: ['system', 'Rename the thread', 'Renaming the thread', 'Renamed the thread', args => first(args.title)],
  session_move: ['system', 'Move the thread', 'Moving the thread', 'Moved the thread', args => first(args.directory)],
  compact_conversation: ['system', 'Summarize earlier work', 'Summarizing earlier work', 'Summarized earlier work'],

  browser_navigate: webOpen,
  browser_snapshot: ['web', 'Read the page', 'Reading the page', 'Read the page'],
  browser_click: ['web', 'Click', 'Clicking', 'Clicked', args => first(args.element, args.target)],
  browser_type: ['web', 'Type into', 'Typing into', 'Typed into', args => first(args.element, args.target)],
  browser_press_key: ['web', 'Press', 'Pressing', 'Pressed', args => first(args.key)],
  browser_scroll: ['web', 'Scroll the page', 'Scrolling the page', 'Scrolled the page'],
  browser_tabs: ['web', 'Check the browser tabs', 'Checking the browser tabs', 'Checked the browser tabs'],
  browser_take_screenshot: screenshot, computer_screenshot: screenshot, take_screenshot: screenshot,
  device_list: ['system', 'Look for devices', 'Looking for devices', 'Looked for devices'],
  device_screenshot: screenshot,
  device_read_screen: ['system', 'Read the screen of', 'Reading the screen of', 'Read the screen of', args => first(args.device)],
  device_tap: ['system', 'Tap on', 'Tapping on', 'Tapped on', args => first(args.device)],
  device_swipe: ['system', 'Swipe on', 'Swiping on', 'Swiped on', args => first(args.device)],
  device_type: ['system', 'Type on', 'Typing on', 'Typed on', args => first(args.device)],
  device_press: ['system', 'Press', 'Pressing', 'Pressed', args => first(args.key)],
  device_open_url: ['web', 'Open on a device', 'Opening on a device', 'Opened on a device', args => first(args.url)],
  browser_run_code_unsafe: ['web', 'Run a page script', 'Running a page script', 'Ran a page script'],
}));

/** `mcp__linear__get_issue` and Codex's `mcpToolCall` name a server and a tool. */
function connectorCall(name: string, args: Args, connector?: string): [server: string | undefined, tool: string] | undefined {
  const parts = /^mcp__(.+?)__(.+)$/.exec(name);
  if (parts) return [parts[1], parts[2]];
  if (name === 'mcpToolCall' || name === 'dynamicToolCall') return [first(args.server, args.namespace), first(args.tool) ?? 'tool'];
  return connector ? [connector, name] : undefined;
}

const appOf = (args: Args) => first(args.app, args.appName, args.application, args.app_name);
const onScreen = (args: Args) => { const app = appOf(args); return app ? `in ${app}` : 'on the screen'; };
const click = (ask: string): Entry => ['tool', ask, `${ask}ing`, `${ask}ed`, onScreen];
const press: Entry = ['tool', 'Press', 'Pressing', 'Pressed', args => first(args.key, args.keys, args.text)];
const typing: Entry = ['tool', 'Type', 'Typing', 'Typed', args => appOf(args) ? onScreen(args) : 'text'];
const drag: Entry = ['tool', 'Drag', 'Dragging', 'Dragged', onScreen];
const apps: Entry = ['tool', 'Check the open apps', 'Checking the open apps', 'Checked the open apps'];
const desktopAny: Entry = ['tool', 'Use the computer', 'Using the computer', 'Used the computer', args => appOf(args) ? onScreen(args) : ''];

/** What an agent's own computer use does. The text it types is not repeated in a
 * row, because it may be a password. */
const DESKTOP = new Map(Object.entries<Entry>({
  screenshot, get_screenshot: screenshot, zoom: ['image', 'Look closer', 'Looking closer', 'Looked closer', onScreen],
  get_app_state: ['image', 'Look at', 'Looking at', 'Looked at', args => appOf(args) ?? 'the screen'],
  click: click('Click'), left_click: click('Click'), double_click: click('Double-click'), triple_click: click('Triple-click'),
  right_click: click('Right-click'), middle_click: click('Middle-click'), left_click_drag: drag, drag,
  mouse_move: ['tool', 'Move the pointer', 'Moving the pointer', 'Moved the pointer'],
  scroll: ['tool', 'Scroll', 'Scrolling', 'Scrolled', onScreen],
  type: typing, type_text: typing, set_value: ['tool', 'Fill in a field', 'Filling in a field', 'Filled in a field', onScreen],
  key: press, press_key: press, hold_key: press,
  open_application: ['tool', 'Open', 'Opening', 'Opened', args => appOf(args) ?? 'an app'],
  request_access: ['question', 'Ask to use', 'Asking to use', 'Asked to use', args => first(args.apps, list(args.apps, 'displayName')) ?? 'the computer'],
  list_apps: apps, list_granted_applications: apps,
  read_clipboard: ['tool', 'Read the clipboard', 'Reading the clipboard', 'Read the clipboard'],
  write_clipboard: ['tool', 'Copy to the clipboard', 'Copying to the clipboard', 'Copied to the clipboard'],
  switch_display: ['tool', 'Switch the display', 'Switching the display', 'Switched the display'],
  wait: ['tool', 'Wait', 'Waiting', 'Waited'],
  computer_batch: ['tool', 'Use the computer', 'Using the computer', 'Used the computer',
    args => { const steps = Array.isArray(args.actions) ? args.actions.length : 0; return steps ? `for ${steps} ${steps === 1 ? 'step' : 'steps'}` : ''; }],
}));

/** A call that sees or controls the desktop. Claude and Codex have a server for it,
 * others have one tool named `computer` with an action. */
function desktopCall(name: string, args: Args, connector?: string): ToolWords | undefined {
  const [server, tool] = connectorCall(name, args, connector) ?? [];
  const own = name === 'computer' && typeof args.action === 'string';
  if (!own && !/^(?:computer[-_ ]?use|cua(?:_repl)?)$/i.test(server ?? '') && !name.startsWith('cua_repl.')) return;
  const input = args.arguments && typeof args.arguments === 'object' ? args.arguments as Args : args;
  const [kind, ask, live, done, of] = DESKTOP.get(own ? args.action as string : tool ?? '') ?? desktopAny;
  return { kind, ask, live, done, target: of?.(input) ?? '' };
}

/** The backend announces a deferred tool by the wrapper that calls it, and some
 * agents name a call with a sentence. */
export function resolvedCall<T extends Args | undefined>(name: string, args: T): { name: string; args: T | Args } {
  return agentCall(name, args) ?? unwrappedCall(name, args);
}

/** Only the wrapper. A record keeps what an agent sent, to be read with its result. */
export function unwrappedCall<T extends Args | undefined>(name: string, args: T): { name: string; args: T | Args } {
  // LM Code's own tools reach a connected agent through a server.
  const [server, tool] = connectorCall(name, args ?? {}) ?? [];
  if (server === 'lmcode' && tool) return { name: tool, args: args?.arguments && typeof args.arguments === 'object' ? args.arguments as Args : args };
  if (name !== 'tool_invoke' || typeof args?.name !== 'string') return { name, args };
  return { name: args.name, args: args.arguments && typeof args.arguments === 'object' ? args.arguments as Args : {} };
}

/** Codex says what its shell commands were for. */
function recordedLooks(actions: unknown): Look[] | undefined {
  if (!Array.isArray(actions) || !actions.length) return;
  const looks = actions.map((action: Args | null): Look | undefined => {
    if (action?.type === 'read') return { kind: 'read', target: first(action.path, action.name) ?? 'a file' };
    if (action?.type === 'search') return { kind: 'search', target: first(action.query, action.path) ?? '' };
    if (action?.type === 'listFiles') return { kind: 'folder', target: first(action.path) ?? '.' };
  });
  return looks.every(look => look !== undefined) ? looks as Look[] : undefined;
}

export interface DescribeOptions {
  /** Project folder. Paths inside it are shown relative to it. */
  root?: string;
  /** Changes the result recorded. They say more than the request. */
  changes?: readonly ChangedFile[];
  /** The connector or local server that owns the tool, when it is not built in. */
  connector?: string;
}

export function describeTool(toolName: string, toolArgs: Args = {}, { root, changes = [], connector }: DescribeOptions = {}): ToolWords {
  const { name, args } = resolvedCall(toolName, toolArgs ?? {} as Args);
  const short = (value: string) => relativePath(value, root);
  const command = first(args.command, args.CommandLine);
  const native = name.replace(/^workspace_/, '');
  const kind = toolKindOf(name, args, { changes });

  const desktop = desktopCall(name, args, connector);
  if (desktop) return desktop;

  // A server's `read_file` reads a file like any other. A bare `search` could be
  // anything, so it is shown with the server that runs it.
  const familiar = connector && /_/.test(native) && (WORDS.has(native) || kind === 'edit');
  const owner = connectorCall(name, args, familiar ? undefined : connector);
  if (owner && !command) {
    const [server, tool] = owner;
    const named = server && /^[a-z]+$/.test(server) ? server.charAt(0).toUpperCase() + server.slice(1) : server;
    return { kind: 'tool', ask: 'Use', live: 'Using', done: 'Used', target: [named, spaced(tool)].filter(Boolean).join(' · ') };
  }

  if (kind === 'edit' && !/^lsp_|^format_paths$/.test(native)) {
    const change = editKind(name, args, changes);
    const words = changeWords(change);
    const paths = changes.length ? changes.map(entry => entry.destination || entry.path) : pathsOf(args);
    const destination = change === 'move' || change === 'copy' ? first(args.destination) : undefined;
    return { kind, ask: words.ask, live: words.live, done: words.done,
      target: destination && pathOf(args) ? `${short(pathOf(args)!)} → ${short(destination)}` : several([...new Set(paths)].map(short)) ?? 'a file' };
  }
  if (native === 'format_paths') return { kind: 'edit', ask: 'Format', live: 'Formatting', done: 'Formatted', target: several(pathsOf(args).map(short)) ?? 'files' };

  const entry = WORDS.get(native);
  if (command && kind === 'command' && native !== 'lsp_execute_command') {
    const looks = recordedLooks(args.commandActions) ?? commandLooks(displayCommand(command, root));
    const only = looks?.length === 1 ? looks[0] : undefined;
    if (only && only.kind !== 'git' && only.target) {
      const words = only.kind === 'read' ? read() : only.kind === 'search' ? search : folder;
      return { kind: only.kind === 'page' ? 'web' : only.kind, ask: words[1], live: words[2], done: words[3], looks,
        target: only.kind === 'search' ? only.target : only.target === '.' ? 'the project folder' : short(only.target) };
    }
    return { kind: looks?.every(look => look.kind === 'git') ? 'git' : 'command', ask: '', live: '', done: '', target: displayCommand(command, root), mono: true, looks };
  }

  if (entry) {
    const [entryKind, ask, live, done, of] = entry;
    const target = of?.(args) ?? '';
    // A command without its text falls back to what the agent called it.
    const title = !target && entryKind === 'command' ? first(args.toolSummary, args.description, args.Description) ?? '' : '';
    const words: ToolWords = { kind: entryKind, ask, live, done, target: entryKind === 'search' || entryKind === 'memory' || /^\d+ /.test(target) ? target : short(target) || title };
    if (['read', 'search', 'folder', 'web', 'image'].includes(entryKind) || ['git_status', 'git_diff', 'git_history'].includes(native)) {
      const targets = entryKind === 'read' ? pathsOf(args) : [];
      const looked = entryKind === 'web' && entry !== webSearch ? 'page' : entryKind as Look['kind'];
      words.looks = (targets.length ? targets.map(short) : [words.target]).map(value => ({ kind: looked, target: value }));
    }
    return words;
  }

  // Agents that speak ACP name a call with a sentence, not an identifier.
  const title = first(args.toolSummary, args.taskName, args.toolAction, args.Description, args.description);
  if (/\s/.test(name)) return { kind, ask: '', live: '', done: '', target: name.replace(/`/g, '') };
  if (kind === 'command') return { kind, ask: 'Run a command', live: 'Running a command', done: 'Ran a command', target: title ?? '' };
  if (kind !== 'tool') {
    const words = kind === 'read' ? read() : kind === 'search' ? search : kind === 'folder' ? folder : kind === 'web' ? (address(args) ? webOpen : webSearch) : undefined;
    if (words) {
      const target = words[4]!(args) ?? title ?? '';
      const shown = kind === 'search' || kind === 'web' ? target : short(target);
      return { kind, ask: words[1], live: words[2], done: words[3], target: shown, looks: [{ kind: words === webOpen ? 'page' : kind as Look['kind'], target: shown }] };
    }
  }
  return { kind, ask: 'Use', live: 'Using', done: 'Used', target: title ? `${spaced(name)} · ${title}` : spaced(name) || 'a tool' };
}

export function relativePath(path: string, root?: string): string {
  if (!root || !path) return path;
  const base = root.replace(/[\\/]+$/, '');
  if (path === base) return 'the project folder';
  return path.startsWith(base) && /[\\/]/.test(path[base.length] ?? '') ? path.slice(base.length + 1) : path;
}

const UNITS: Record<Look['kind'], [verb: string, live: string, one: string, many: string]> = {
  read: ['Read', 'Reading', 'file', 'files'],
  search: ['Ran', 'Running', 'search', 'searches'],
  folder: ['Listed', 'Listing', 'folder', 'folders'],
  web: ['Ran', 'Running', 'web search', 'web searches'],
  page: ['Opened', 'Opening', 'web page', 'web pages'],
  image: ['Viewed', 'Viewing', 'image', 'images'],
  git: ['Checked Git', 'Checking Git', 'time', 'times'],
};

/** "Read 3 files" when every step did the same thing, otherwise
 * "Explored 3 files, 1 search". Reading one file twice counts once. */
export function lookSummary(looks: readonly Look[], live = false): string {
  const counts = new Map<Look['kind'], Set<string> | number>();
  for (const look of looks) {
    if (look.kind === 'read' || look.kind === 'folder' || look.kind === 'image') {
      const seen = counts.get(look.kind) as Set<string> | undefined ?? new Set<string>();
      seen.add(look.target);
      counts.set(look.kind, seen);
    } else counts.set(look.kind, (counts.get(look.kind) as number | undefined ?? 0) + 1);
  }
  const amounts = [...counts].map(([kind, value]) => [kind, typeof value === 'number' ? value : value.size] as const);
  const unit = (kind: Look['kind'], count: number) => `${count} ${UNITS[kind][count === 1 ? 2 : 3]}`;
  if (amounts.length === 1) return `${UNITS[amounts[0][0]][live ? 1 : 0]} ${unit(...amounts[0])}`;
  return `${live ? 'Exploring' : 'Explored'} ${amounts.map(([kind, count]) => kind === 'git' ? `${count} Git ${count === 1 ? 'check' : 'checks'}` : unit(kind, count)).join(', ')}`;
}

/** The short names a folded group lists beside its count. */
export function lookTargets(looks: readonly Look[]): string {
  const names = looks.filter(look => look.kind !== 'git' && look.target).map(look => look.kind === 'read' || look.kind === 'image' ? look.target.split(/[\\/]/).pop()! : look.target);
  return [...new Set(names)].join(', ');
}

/** Phases every run passes through. They are worth a word only when they drag on. */
const ROUTINE = /^(Preparing request|Response running)[….]*$/;
const SILENT = /^(?:Approval decision recorded|Question closed)[….]*$/;

/** What the status line can say about an activity: a sentence, a routine phase,
 * or nothing when it only names a tool. Tools have rows of their own, and
 * identifiers are never shown. */
export function statusWords(activity = ''): { label?: string; phase?: string } {
  const value = activity.trim();
  const phase = ROUTINE.exec(value)?.[1];
  if (phase) return { phase };
  const named = value.replace(/^(?:Executing|Running|Finished|Blocked)\s+/, '');
  return !named || /^\S+$/.test(named) || /^(?:tool[….]*|Awaiting approval: \S+)$/i.test(named) || SILENT.test(value) ? {} : { label: named };
}
