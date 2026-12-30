import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { availableToConnectedAgents, matchSlashCommands } from '../knowledge/artifacts/slashCommands';
import { api, nativeAvailable } from '../lib/api';
import { extractFileMentions, findActiveMention, formatMentionPath, normalizeMentionPath, rankWorkspaceSuggestions } from '../lib/mentions';
import type { SkillView } from '../lib/types';

function singleLineText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** The lists the composer opens while typing: commands and skills after "/",
 * files after "@" and skills after "$". */
export function useComposerSuggestions({ draft, setDraft, input, generating, loading, projectPath, knownFiles, connectedAgent, showSkills }: {
  draft: string;
  setDraft: (draft: string) => void;
  input: RefObject<HTMLTextAreaElement | null>;
  generating: boolean;
  loading: boolean;
  projectPath?: string;
  /** Files the thread already mentions, by name. */
  knownFiles: Map<string, string>;
  connectedAgent: boolean;
  showSkills: boolean;
}) {
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
  const slashMatches = useMemo(() => matchSlashCommands(draft), [draft]);
  const slashSkillQuery = useMemo(() => {
    const trimmed = draft.trimStart();
    if (!showSkills || !trimmed.startsWith('/') || /\s/.test(trimmed)) return null;
    return trimmed.slice(1).toLowerCase();
  }, [showSkills, draft]);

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
    const wantsSkills = (mentionMatch?.trigger === '$' || slashSkillQuery !== null) && skillCatalog === null;
    if (!wantsSkills || !nativeAvailable || typeof api.listSkills !== 'function') return;
    let cancelled = false;
    void api.listSkills().then(list => {
      if (!cancelled) setSkillCatalog(Array.isArray(list) ? list : []);
    }).catch(() => { if (!cancelled) setSkillCatalog([]); });
    return () => { cancelled = true; };
  }, [mentionMatch?.trigger, slashSkillQuery, skillCatalog]);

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
    }));
    // LM Code's skills run in its own API loop. A connected agent has its own.
    if (slashSkillQuery === null || connectedAgent) return commands;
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
      }));
    return [...commands, ...skills];
  }, [slashMatches, slashSkillQuery, skillCatalog, connectedAgent]);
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
    if (connectedAgent) return [];
    const q = mentionMatch.query.toLowerCase();
    return (skillCatalog ?? [])
      .filter(s => `${s.id} ${s.description}`.toLowerCase().includes(q))
      .slice(0, 8)
      .map(s => ({ label: s.id, detail: singleLineText(s.description) }));
  }, [mentionMatch, projectPath, rawFilePaths, knownFiles, skillCatalog, connectedAgent]);

  const showNoProjectMentionHint = !showSlashPopover && !loading && mentionMatch?.trigger === '@' && !projectPath && mentionDismissedFor !== draft;
  const showMentionPopover = !showSlashPopover && !loading && Boolean(mentionMatch) && mentionSuggestions.length > 0 && mentionDismissedFor !== draft;
  const activeMentionIndex = mentionSuggestions.length ? Math.min(mentionIndex, mentionSuggestions.length - 1) : 0;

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
    slashItems, activeSlashIndex, showSlashPopover, slashPopoverRef, setSlashIndex, setSlashDismissedFor,
    mentionMatch, mentionSuggestions, activeMentionIndex, showMentionPopover, showNoProjectMentionHint, mentionPopoverRef, setMentionIndex, setMentionDismissedFor,
    /** Files named in the draft. */
    mentionedFiles,
    setCaret, applyMention, insertShortcut,
  };
}
