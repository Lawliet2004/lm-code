import type { SettingsNavItem } from '../settings/registry';
import type { SavedBookmark } from './bookmarks';
import type { Conversation, Project, TaskMeta, WorkspaceIndex } from './types';
import { conversationProjectId } from './projects';
import { historyTitle } from './threadTitle';
import { labelFor } from './keybindings';

export interface PaletteCommand {
  id: string;
  label: string;
  keywords?: string;
  category?: string;
  /** Tells apart entries that share a label, such as a thread's project. */
  detail?: string;
  shortcut?: string;
  run: () => void;
  /** Why the command cannot run now. Shown on its row. */
  disabled?: string;
  /** Left out of the opening list, which would otherwise be too long to scan. */
  searchOnly?: boolean;
}

/** Rows rendered at once. A longer list is narrowed by typing. */
export const PALETTE_LIMIT = 100;
const RECENT_THREADS = 15;

export function matchCommands(commands: PaletteCommand[], query: string): PaletteCommand[] {
  const text = query.trim().toLowerCase();
  if (!text) return commands.filter(command => !command.searchOnly);
  const words = text.split(/\s+/);
  const ranked: { command: PaletteCommand; rank: number }[] = [];
  for (const command of commands) {
    const label = command.label.toLowerCase();
    const all = `${label} ${command.category ?? ''} ${command.detail ?? ''} ${command.keywords ?? ''}`.toLowerCase();
    if (!words.every(word => all.includes(word))) continue;
    ranked.push({ command, rank: label.startsWith(text) ? 0 : label.includes(text) ? 1 : words.every(word => label.includes(word)) ? 2 : 3 });
  }
  return ranked.sort((a, b) => a.rank - b.rank).map(item => item.command);
}

/** Threads a person can switch to or quote. Trash and side chats are neither, and
 * a delegated task is opened from the thread that gave it away. */
export function openThreads(threads: Conversation[], tasks: Record<string, TaskMeta>) {
  return threads.filter(thread => !tasks[thread.id]?.sideChat && !tasks[thread.id]?.parentThread && !tasks[thread.id]?.trashedAt);
}

export interface PaletteState {
  threads: Conversation[];
  workspace: WorkspaceIndex;
  projects: Project[];
  settings: SettingsNavItem[];
  /** Of every thread. */
  bookmarks: SavedBookmark[];
  activeId: string | null;
  scope: string | null;
  hasPrompt: boolean;
  /** The composer has text. */
  hasDraft: boolean;
  hasReply: boolean;
  onChatPage: boolean;
  native: boolean;
  connectedAgent: boolean;
  managed: boolean;
  /** This window shows a single thread. */
  threadWindow: boolean;
  generating: boolean;
  anyGenerating: boolean;
  loading: boolean;
  exporting: boolean;
  /** Any reason the open thread cannot be changed. */
  busy: boolean;
  /** Any reason another thread cannot be opened. */
  navigationBusy: boolean;
  globalBusy: boolean;
  planMode: boolean;
  projectHasTools: boolean;
  editorName?: string;
  projectPath?: string;
  dark: boolean;
  zoom: { canZoomIn: boolean; canZoomOut: boolean; isDefaultZoom: boolean };
}

export interface PaletteActions {
  togglePlan(): void;
  handoff(): void;
  copyPromptLink(): void;
  reviewLatestTurn(): void;
  privateValue(): void;
  addReference(id: string, title: string): void;
  openThread(id: string): void;
  openProject(id: string): void;
  openPage(page: SettingsNavItem['page']): void;
  newThread(): void;
  saveProjectTools(): void;
  resetProjectTools(): void;
  duplicateThread(): void;
  openBookmark(conversationId: string, messageId: string): void;
  browseBookmarks(): void;
  exportThread(kind?: 'bookmarks' | 'project'): void;
  moveThread(): void;
  shareWithGuest(): void;
  openThreadFile(): void;
  renameThread(): void;
  trashThread(): void;
  search(): void;
  find(): void;
  toggleSidebar(): void;
  toggleDetails(): void;
  openEditor(): void;
  cloneRepository(): void;
  openSideChat(): void;
  openMedia(): void;
  toggleVoice(): void;
  share(): void;
  openWindow(): void;
  zoomIn(): void;
  zoomOut(): void;
  zoomReset(): void;
  toggleTheme(): void;
}

const NO_THREAD = 'Open a thread first';
const NO_PROJECT = 'Open a project first';
const NOT_NATIVE = 'Only in the desktop app';
const AGENT = 'Not used with connected agents';

type Check = readonly [unknown, string];
/** The first reason that applies, so a row explains one thing to fix. */
const reason = (...checks: Check[]) => checks.find(([blocked]) => blocked)?.[1];

export function paletteCommands(state: PaletteState, act: PaletteActions): PaletteCommand[] {
  const { activeId, scope, workspace } = state;
  const noThread: Check = [!activeId, NO_THREAD];
  const notNative: Check = [!state.native, NOT_NATIVE];
  const saving = state.exporting ? 'Wait for the export to finish' : 'Wait for the current change to be saved';
  const busy: Check = [state.busy, state.generating ? 'Wait for the response to finish'
    : state.loading ? 'Wait for the thread to open' : saving];
  const navigation: Check = [state.navigationBusy, saving];
  const threads = openThreads(state.threads, workspace.tasks);
  const threadTitles = new Map(threads.map(thread => [thread.id, historyTitle(thread.title)]));
  const ownBookmarks = state.bookmarks.filter(item => item.conversationId === activeId);
  const otherBookmarks = state.bookmarks.filter(item => item.conversationId !== activeId && threadTitles.has(item.conversationId));
  const projectName = (id: string) => {
    const project = conversationProjectId(workspace, id);
    return project ? workspace.projects.find(item => item.id === project)?.name : undefined;
  };

  const commands: PaletteCommand[] = [
    { id: 'plan', label: state.planMode ? 'Turn off plan before acting' : 'Plan before acting', category: 'Action', disabled: reason(busy), run: act.togglePlan },
    { id: 'agent-handoff', label: 'Prepare agent handoff in draft', category: 'Action', keywords: 'transfer switch agents context continue',
      disabled: reason(noThread, busy, [!state.hasPrompt && !state.hasReply, 'This thread has no messages yet']), run: act.handoff },
    { id: 'prompt-link', label: 'Copy the message as a prompt link', category: 'Action', keywords: 'share url address composer draft',
      disabled: reason([!state.hasDraft, 'Write a message first']), run: act.copyPromptLink },
    { id: 'review-latest-turn', label: 'Review what the latest turn changed', category: 'View', keywords: 'diff checkout shell files interrupted',
      disabled: reason(noThread, busy, [!state.hasPrompt, 'This thread has no messages yet']), run: act.reviewLatestTurn },
    { id: 'private-value', label: 'Give commands a private value…', category: 'Action', keywords: 'secret credential token password key environment',
      disabled: reason(noThread, [state.connectedAgent, AGENT]), run: act.privateValue },
    { id: 'operations', label: 'View operations and diagnostics', category: 'View', keywords: 'agents terminals queues approvals background tasks', run: () => act.openPage('diagnostics') },
    { id: 'new', label: 'New thread', category: 'Action', keywords: 'chat conversation start', shortcut: labelFor('thread.new'), disabled: reason(navigation), run: act.newThread },
    { id: 'find', label: 'Find in thread', category: 'View', keywords: 'search messages text current conversation chat', shortcut: labelFor('thread.find'),
      disabled: reason(noThread, [state.loading, 'Wait for the thread to open']), run: act.find },
    { id: 'project-tools', label: 'Use current tools for new threads in this project', category: 'Project',
      disabled: reason([!scope, NO_PROJECT], [state.connectedAgent, AGENT], busy), run: act.saveProjectTools },
    { id: 'project-tools-reset', label: 'Use global tool defaults in this project', category: 'Project',
      disabled: reason([!scope, NO_PROJECT], [!state.projectHasTools, 'This project already uses them']), run: act.resetProjectTools },
    { id: 'duplicate-chat', label: 'Duplicate thread through latest reply', category: 'Action', keywords: 'copy fork conversation chat',
      disabled: reason(noThread, busy, [!state.hasReply, 'This thread has no finished reply yet']), run: act.duplicateThread },
    { id: 'browse-bookmarks', label: 'Browse bookmarks…', category: 'View', keywords: 'saved messages manager search all threads projects', run: act.browseBookmarks },
    ...ownBookmarks.map(item => ({
      id: 'bookmark-' + item.id, category: 'Bookmark', label: item.name, disabled: reason(busy), run: () => act.openBookmark(item.conversationId, item.id),
    })),
    ...otherBookmarks.map(item => ({
      id: 'bookmark-' + item.id, category: 'Bookmark', label: item.name, detail: threadTitles.get(item.conversationId), searchOnly: true,
      disabled: reason(navigation), run: () => act.openBookmark(item.conversationId, item.id),
    })),
    { id: 'export-bookmarks', label: 'Export bookmarked messages…', category: 'Action',
      disabled: reason(noThread, [!ownBookmarks.length, 'This thread has no bookmarks'], busy), run: () => act.exportThread('bookmarks') },
    { id: 'export-project', label: 'Export project threads and tool history…', category: 'Project',
      disabled: reason([!scope, NO_PROJECT], [state.globalBusy, state.anyGenerating ? 'Wait for running responses to finish' : busy[1]]), run: () => act.exportThread('project') },
    { id: 'export-chat', label: 'Save a copy…', category: 'Action', keywords: 'export save thread conversation chat download', disabled: reason(noThread, busy), run: () => act.exportThread() },
    { id: 'guest-link', label: 'Share this thread with a guest…', category: 'Action', keywords: 'link invite collaborate show person', disabled: reason(noThread, [!state.native, NOT_NATIVE], [state.threadWindow, 'Use the main window']), run: act.shareWithGuest },
    { id: 'move-thread', label: 'Continue this thread on another computer…', category: 'Action', keywords: 'save file transfer move laptop machine code', disabled: reason(noThread, [!state.native, NOT_NATIVE], busy), run: act.moveThread },
    { id: 'open-thread-file', label: 'Open a thread from another computer…', category: 'Action', keywords: 'import file transfer lmthread', disabled: reason([!state.native, NOT_NATIVE], [state.threadWindow, 'Use the main window']), run: act.openThreadFile },
    { id: 'rename-chat', label: 'Rename thread', category: 'Action', keywords: 'edit title conversation chat task', disabled: reason(noThread, busy), run: act.renameThread },
    { id: 'delete-chat', label: 'Move thread to Trash', category: 'Action', keywords: 'remove delete conversation chat task',
      disabled: reason(noThread, [!state.onChatPage, 'Go back to the thread first'], busy), run: act.trashThread },
    { id: 'search', label: 'Search threads', category: 'Action', keywords: 'find messages conversations chats', shortcut: labelFor('threads.search'), run: act.search },
    { id: 'sidebar', label: 'Toggle sidebar', category: 'View', shortcut: labelFor('sidebar.toggle'), run: act.toggleSidebar },
    { id: 'thread-details', label: 'Toggle thread details', category: 'View', shortcut: labelFor('details.toggle'), run: act.toggleDetails },
    { id: 'open-external-editor', label: state.editorName ? `Open workspace in ${state.editorName}` : 'Open workspace in Files', category: 'Action', shortcut: labelFor('editor.open'),
      disabled: reason(notNative, [!state.projectPath, NO_PROJECT]), run: act.openEditor },
    { id: 'clone', label: 'Clone repository…', category: 'Project', keywords: 'git github gitlab bitbucket azure url copy download new project',
      disabled: reason(notNative, [state.threadWindow, 'Only in the main window'], navigation), run: act.cloneRepository },
    { id: 'side-chat', label: 'Open side chat', category: 'View', shortcut: labelFor('panel.sidechat'), run: act.openSideChat },
    { id: 'media', label: 'Open project media', category: 'View', shortcut: labelFor('panel.media'), keywords: 'pictures images videos sound audio library gallery',
      disabled: reason([!state.projectPath, NO_PROJECT]), run: act.openMedia },
    { id: 'voice-toggle', label: 'Toggle Live Voice', category: 'Action', shortcut: labelFor('voice.toggle'), disabled: reason(notNative), run: act.toggleVoice },
    ...threads.map((thread, index) => ({
      id: `conv-${thread.id}`, label: historyTitle(thread.title), category: workspace.tasks[thread.id]?.archived ? 'Archived' : 'Thread', detail: projectName(thread.id),
      keywords: 'thread conversation chat switch open', disabled: reason(navigation), searchOnly: index >= RECENT_THREADS, run: () => act.openThread(thread.id),
    })),
    ...state.projects.map(project => ({
      id: `proj-${project.id}`, label: project.name, category: 'Project', keywords: `project folder workspace ${project.path}`,
      disabled: reason(navigation), run: () => act.openProject(project.id),
    })),
    ...threads.filter(thread => thread.id !== activeId).map(thread => ({
      id: 'reference-' + thread.id, category: 'Reference', label: `Add excerpts from “${historyTitle(thread.title)}” to draft`, detail: projectName(thread.id),
      keywords: 'thread mention context', disabled: reason(notNative), searchOnly: true, run: () => act.addReference(thread.id, historyTitle(thread.title)),
    })),
    ...(state.managed ? [{ id: 'share-organization', label: 'Share with your organization…', category: 'Action', keywords: 'share thread conversation team colleagues',
      disabled: reason(noThread, busy), run: act.share }] : []),
    ...state.settings.map(item => ({ id: item.page, label: `Open ${item.label}`, category: 'Settings', keywords: item.keywords, run: () => act.openPage(item.page) })),
    { id: 'zoom-in', label: 'Zoom in', category: 'View', shortcut: labelFor('zoom.in'), keywords: 'zoom scale magnify', disabled: reason([!state.zoom.canZoomIn, 'Already at the largest size']), run: act.zoomIn },
    { id: 'zoom-out', label: 'Zoom out', category: 'View', shortcut: labelFor('zoom.out'), keywords: 'zoom scale shrink', disabled: reason([!state.zoom.canZoomOut, 'Already at the smallest size']), run: act.zoomOut },
    { id: 'zoom-reset', label: 'Reset zoom', category: 'View', shortcut: labelFor('zoom.reset'), keywords: 'zoom 100% actual size', disabled: reason([state.zoom.isDefaultZoom, 'Already at 100%']), run: act.zoomReset },
    { id: 'thread-window', label: 'Open thread in a new window', category: 'View', keywords: 'separate detach pop out second',
      disabled: reason(notNative, noThread, busy), run: act.openWindow },
    { id: 'theme', label: `Use ${state.dark ? 'light' : 'dark'} theme`, category: 'View', shortcut: labelFor('theme.toggle'), run: act.toggleTheme },
  ];
  return state.threadWindow
    ? commands.filter(item => !/^(sidebar$|voice-toggle$|thread-window$|project-|proj-)/.test(item.id)) : commands;
}
