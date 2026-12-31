import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { availableToConnectedAgents, KNOWLEDGE_SLASH_COMMANDS, matchSlashCommands } from '../knowledge/artifacts/slashCommands';
import { api, nativeAvailable } from '../lib/api';
import { extractFileMentions, findActiveMention, formatMentionPath, normalizeMentionPath, rankWorkspaceSuggestions } from '../lib/mentions';
import { matchAgentCommands } from '../lib/agentCommands';
import type { SkillView } from '../lib/types';
import type { AgentCommands } from './useAgentCommands';

function singleLineText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** The lists the composer opens while typing: commands and skills after "/",
 * files after "@" and skills after "$". A connected agent brings its own. */
export function useComposerSuggestions({ draft, setDraft, input, generating, loading, projectPath, knownFiles, connectedAgent, agentName, agentCommands, showSkills }: {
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

  const mentionSuggestions = useMemo<{ label: string; detail?: string; inChat?: boolean }[]>(() => {
    if (!mentionMatch) return [];
    if (mentionMatch.trigger === '@') {
      if (!projectPath) return [];
      return rankWorkspaceSuggestions(rawFilePaths, mentionMatch.query, knownFiles, 8).map(item => {
        const { dir } = formatMentionPath(item.path);
        return { label: item.path, detail: dir, inChat: item.inChat };
      });
    }
    if (connectedAgent) {
      return matchAgentCommands((agentCommands?.items ?? []).filter(item => item.invocation.startsWith('$')), mentionMatch.query)
        .map(item => ({ label: item.name, detail: singleLineText(item.description) }));
    }
    const q = mentionMatch.query.toLowerCase();
    return (skillCatalog ?? [])
      .filter(s => `${s.id} ${s.description}`.toLowerCase().includes(q))
      .slice(0, 8)
      .map(s => ({ label: s.id, detail: singleLineText(s.description) }));
  }, [mentionMatch, projectPath, rawFilePaths, knownFiles, skillCatalog, connectedAgent, agentCommands]);

  const showNoProjectMentionHint = !showSlashPopover && !loading && mentionMatch?.trigger === '@' && !projectPath && mentionDismissedFor !== draft;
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

  function insertShortcut(key: '@' | '$' | '/') {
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

  function applyMention(item: { label: string }) {
    if (!mentionMatch) return;
    const before = draft.slice(0, mentionMatch.start);
    const after = draft.slice(mentionMatch.end);
    const inserted = `${mentionMatch.trigger}${item.label}`;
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
    mentionMatch, mentionSuggestions, activeMentionIndex, showMentionPopover, showNoProjectMentionHint, mentionPopoverRef, setMentionIndex, setMentionDismissedFor,
    /** Files named in the draft. */
    mentionedFiles,
    setCaret, applyMention, insertShortcut,
  };
}
