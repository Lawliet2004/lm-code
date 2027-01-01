import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { availableToConnectedAgents, KNOWLEDGE_SLASH_COMMANDS, matchSlashCommands } from '../knowledge/artifacts/slashCommands';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { extractFileMentions, findActiveMention, findThreads, formatMentionPath, normalizeMentionPath, rankWorkspaceSuggestions, type ThreadChoice } from '../lib/mentions';
import type { Reference, WorkReference } from '../lib/references';
import { matchAgentCommands } from '../lib/agentCommands';
import type { SkillView } from '../lib/types';
import type { AgentCommands } from './useAgentCommands';

/** One row of the list after `@`, `$` or `#`. */
export interface MentionItem {
  key: string;
  kind: 'file' | 'skill' | Reference['kind'];
  label: string;
  detail?: string;
  inChat?: boolean;
  /** What stands in the message for it. */
  text: string;
  /** Its text is attached to the message. */
  reference?: Reference;
}
const NO_THREADS: readonly ThreadChoice[] = [];

function singleLineText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** The lists the composer opens while typing: commands and skills after "/",
 * files and threads after "@", skills after "$", issues and pull requests after
 * "#". A connected agent brings its own commands. */
export function useComposerSuggestions({ draft, setDraft, input, generating, loading, projectPath, knownFiles, connectedAgent, agentName, agentCommands, showSkills, threads = NO_THREADS, onReference }: {
  draft: string;
  setDraft: (draft: string) => void;
  input: RefObject<HTMLTextAreaElement | null>;
  generating: boolean;
  loading: boolean;
  projectPath?: string;
  /** Files the thread already mentions, by name. */
  knownFiles: Map<string, string>;
  connectedAgent: boolean;
  agentName: string;
  agentCommands?: AgentCommands;
  showSkills: boolean;
  threads?: readonly ThreadChoice[];
  onReference?: (reference: Reference) => void;
}) {
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
  const slashMatches = useMemo(() => matchSlashCommands(draft), [draft]);
  const slashQuery = useMemo(() => {
    const trimmed = draft.trimStart();
    return trimmed.startsWith('/') && !/\s/.test(trimmed) ? trimmed.slice(1).toLowerCase() : null;
  }, [draft]);
  const slashSkillQuery = showSkills ? slashQuery : null;

  // @ file mention and $ skill mention autocomplete (cursor-aware)
  const [caret, setCaret] = useState<number>(draft.length);
  const pendingCaretRef = useRef<number | null>(null);
  const effectiveCaret = Math.min(draft.length, Math.max(0, caret));
  const mentionMatch = useMemo(
    () => findActiveMention(draft, effectiveCaret),
    [draft, effectiveCaret],
  );
  const mentionedFiles = useMemo(
    () => extractFileMentions(draft, knownFiles, 8),
    [draft, knownFiles],
  );
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissedFor, setMentionDismissedFor] = useState<string | null>(null);
  const [rawFilePaths, setRawFilePaths] = useState<string[]>([]);
  const [skillCatalog, setSkillCatalog] = useState<SkillView[] | null>(null);
  const [work, setWork] = useState<{ items: WorkReference[]; note: string }>({ items: [], note: '' });

  useEffect(() => {
    const pos = pendingCaretRef.current;
    if (pos === null || !input.current) return;
    pendingCaretRef.current = null;
    input.current.focus();
    try {
      input.current.setSelectionRange(pos, pos);
    } catch { /* Ignore in non-supporting environments. */ }
    setCaret(pos);
  }, [draft]);

  useEffect(() => {
    if (!mentionMatch || mentionMatch.trigger !== '@' || !nativeAvailable || !projectPath || typeof api.workspaceSearch !== 'function') {
      setRawFilePaths([]);
      return;
    }
    const query = normalizeMentionPath(mentionMatch.query);
    let cancelled = false;
    const timer = setTimeout(() => {
      void api.workspaceSearch(query || '.', projectPath).then(res => {
        if (cancelled) return;
        const files = (res?.results ?? [])
          .filter(item => item.kind !== 'directory')
          .map(item => item.path);
        setRawFilePaths(files);
      }).catch(() => { if (!cancelled) setRawFilePaths([]); });
    }, 100);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [mentionMatch?.trigger, mentionMatch?.query, projectPath]);

  const workQuery = mentionMatch?.trigger === '#' && projectPath && nativeAvailable && onReference ? mentionMatch.query : null;
  useEffect(() => {
    if (workQuery === null || !projectPath) { setWork({ items: [], note: '' }); return; }
    let cancelled = false;
    setWork(current => ({ ...current, note: current.items.length ? '' : 'Looking for issues and pull requests…' }));
    const timer = setTimeout(() => {
      void import('../lib/references').then(({ findWork }) => findWork(projectPath, workQuery))
        .then(items => { if (!cancelled) setWork({ items, note: '' }); })
        .catch(error => { if (!cancelled) setWork({ items: [], note: errorMessage(error) }); });
    }, 180);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [workQuery, projectPath]);

  useEffect(() => {
    const wantsSkills = !connectedAgent && (mentionMatch?.trigger === '$' || slashSkillQuery !== null) && skillCatalog === null;
    if (!wantsSkills || !nativeAvailable || typeof api.listSkills !== 'function') return;
    let cancelled = false;
    void api.listSkills().then(list => {
      if (!cancelled) setSkillCatalog(Array.isArray(list) ? list : []);
    }).catch(() => { if (!cancelled) setSkillCatalog([]); });
    return () => { cancelled = true; };
  }, [mentionMatch?.trigger, slashSkillQuery, skillCatalog, connectedAgent]);

  const agentMenuOpen = connectedAgent && !generating && !loading && (slashQuery !== null || mentionMatch?.trigger === '$');
  const loadAgentCommands = agentCommands?.load;
  // `load` asks once per account and folder, so every letter may call it.
  useEffect(() => { if (agentMenuOpen) loadAgentCommands?.(); }, [agentMenuOpen, draft, loadAgentCommands]);

  const slashPopoverRef = useRef<HTMLDivElement>(null);
  const mentionPopoverRef = useRef<HTMLDivElement>(null);
  const slashItems = useMemo(() => {
    const available = connectedAgent ? slashMatches.filter(availableToConnectedAgents) : slashMatches;
    const commands = available.map(command => ({
      kind: 'command' as const,
      key: command.command,
      command,
      label: command.command,
      tag: undefined as string | undefined,
      description: singleLineText(command.description),
      group: undefined as string | undefined,
    }));
    if (connectedAgent) {
      if (slashQuery === null || !agentCommands) return commands;
      // LM Code answers to its own names first, so an agent's command of the same name would never run.
      const taken = new Set(KNOWLEDGE_SLASH_COMMANDS.filter(availableToConnectedAgents).map(command => command.command));
      const own = matchAgentCommands(agentCommands.items, slashQuery)
        .filter(item => !taken.has(item.invocation) && (showSkills || item.kind !== 'skill'))
        .map(item => ({
          kind: 'agent' as const,
          key: `agent:${item.invocation}`,
          invocation: item.invocation,
          label: item.invocation,
          tag: item.kind === 'skill' ? 'Skill' : undefined,
          description: singleLineText(item.description),
          group: agentName as string | undefined,
        }));
      return [...own, ...commands.map(item => ({ ...item, group: own.length ? 'LM Code' : undefined }))];
    }
    // LM Code's skills run in its own API loop. A connected agent has its own.
    if (slashSkillQuery === null) return commands;
    const skills = (skillCatalog ?? [])
      .filter(s => `${s.id} ${s.description}`.toLowerCase().includes(slashSkillQuery))
      .slice(0, 6)
      .map(skill => ({
        kind: 'skill' as const,
        key: `skill:${skill.id}`,
        skillId: skill.id,
        label: `/${skill.id}`,
        tag: 'Skill',
        description: singleLineText(skill.description),
        group: undefined as string | undefined,
      }));
    return [...commands, ...skills];
  }, [slashMatches, slashQuery, slashSkillQuery, skillCatalog, connectedAgent, agentCommands, agentName, showSkills]);
  const showSlashPopover = !generating && !loading && slashItems.length > 0 && slashDismissedFor !== draft;
  const activeSlashIndex = slashItems.length ? Math.min(slashIndex, slashItems.length - 1) : 0;

  const mentionSuggestions = useMemo<MentionItem[]>(() => {
    if (!mentionMatch) return [];
    if (mentionMatch.trigger === '#') {
      return work.items.map(item => ({ key: `${item.kind}${item.number}`, kind: item.kind, label: item.name, detail: item.title, text: item.name.startsWith('#') ? item.name : `#${item.name}`, reference: item }));
    }
    if (mentionMatch.trigger === '@') {
      const files = projectPath ? rankWorkspaceSuggestions(rawFilePaths, mentionMatch.query, knownFiles, 8).map((item): MentionItem => {
        const { name, dir } = formatMentionPath(item.path);
        return { key: item.path, kind: 'file', label: name, detail: dir, inChat: item.inChat, text: `@${item.path}` };
      }) : [];
      const others = onReference ? findThreads(threads, mentionMatch.query, files.length ? 4 : 8).map((thread): MentionItem => ({
        key: `thread:${thread.id}`, kind: 'thread', label: thread.title, detail: thread.project, text: `“${thread.title}”`, reference: { kind: 'thread', id: thread.id, title: thread.title },
      })) : [];
      return [...files, ...others];
    }
    if (connectedAgent) {
      return matchAgentCommands((agentCommands?.items ?? []).filter(item => item.invocation.startsWith('$')), mentionMatch.query)
        .map(item => ({ key: item.name, kind: 'skill', label: `$${item.name}`, detail: singleLineText(item.description), text: `$${item.name}` }));
    }
    const q = mentionMatch.query.toLowerCase();
    return (skillCatalog ?? [])
      .filter(s => `${s.id} ${s.description}`.toLowerCase().includes(q))
      .slice(0, 8)
      .map(s => ({ key: s.id, kind: 'skill', label: `$${s.id}`, detail: singleLineText(s.description), text: `$${s.id}` }));
  }, [mentionMatch, projectPath, rawFilePaths, knownFiles, skillCatalog, connectedAgent, agentCommands, threads, work.items, onReference]);

  const mentionOpen = !showSlashPopover && !loading && mentionDismissedFor !== draft;
  /** Why the list is empty. */
  const mentionNote = !mentionOpen || mentionSuggestions.length || !mentionMatch ? ''
    : mentionMatch.trigger === '@' && !projectPath && !mentionMatch.query ? 'Open a project folder to mention its files with @.'
    : mentionMatch.trigger === '#' ? work.note : '';
  const showMentionPopover = !showSlashPopover && !loading && Boolean(mentionMatch) && mentionSuggestions.length > 0 && mentionDismissedFor !== draft;
  const activeMentionIndex = mentionSuggestions.length ? Math.min(mentionIndex, mentionSuggestions.length - 1) : 0;

  // The first list of an agent takes as long as the agent takes to start.
  const agentNote = agentMenuOpen && slashQuery !== null && slashDismissedFor !== draft
    ? agentCommands?.loading && !agentCommands.items.length ? `Loading the commands of ${agentName}…`
      : agentCommands?.error ? `Could not load the commands of ${agentName}: ${agentCommands.error}` : ''
    : '';

  useEffect(() => {
    if (!showSlashPopover) return;
    const active = slashPopoverRef.current?.querySelector<HTMLElement>('.kw-slash-option.is-active');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' });
    }
  }, [showSlashPopover, activeSlashIndex]);

  useEffect(() => {
    if (!showMentionPopover) return;
    const active = mentionPopoverRef.current?.querySelector<HTMLElement>('.kw-slash-option.is-active');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' });
    }
  }, [showMentionPopover, activeMentionIndex]);

  function insertShortcut(key: '@' | '$' | '/' | '#') {
    const el = input.current;
    const pos = el?.selectionStart ?? draft.length;
    const before = draft.slice(0, pos);
    const after = draft.slice(el?.selectionEnd ?? pos);
    const leadSpace = before && !/\s$/.test(before) ? ' ' : '';
    const next = `${before}${leadSpace}${key}${after}`;
    pendingCaretRef.current = before.length + leadSpace.length + key.length;
    setDraft(next);
    el?.focus();
  }

  function applyMention(item: MentionItem) {
    if (!mentionMatch) return;
    const before = draft.slice(0, mentionMatch.start);
    const after = draft.slice(mentionMatch.end);
    const inserted = item.text;
    if (item.reference) onReference?.(item.reference);
    const trailing = after && /^\s/.test(after) ? '' : ' ';
    const next = `${before}${inserted}${trailing}${after}`;
    pendingCaretRef.current = before.length + inserted.length + trailing.length;
    setDraft(next);
    input.current?.focus();
  }

  useEffect(() => {
    setSlashIndex(0);
    setMentionIndex(0);
    if (slashDismissedFor && slashDismissedFor !== draft) {
      setSlashDismissedFor(null);
    }
    if (mentionDismissedFor && mentionDismissedFor !== draft) {
      setMentionDismissedFor(null);
    }
  }, [draft, slashDismissedFor, mentionDismissedFor]);

  return {
    slashItems, activeSlashIndex, showSlashPopover, agentNote, slashPopoverRef, setSlashIndex, setSlashDismissedFor,
    mentionMatch, mentionSuggestions, activeMentionIndex, showMentionPopover, mentionNote, mentionPopoverRef, setMentionIndex, setMentionDismissedFor,
    /** Files named in the draft. */
    mentionedFiles,
    setCaret, applyMention, insertShortcut,
  };
}
