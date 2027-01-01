import { useSyncExternalStore } from 'react';
import { approvalPreview } from './approvalPreview';
import type { PermissionRuleView, ToolApproval } from './types';

/**
 * A rule somebody may want after a request. It is only written down here. It
 * counts once the person has read it on the rules page and saved it there.
 */
export interface RuleSuggestion { rule: PermissionRuleView; /** What asked, in words. */ from: string }

const SCRIPTS = /^(?:test|t|start|lint|build|check|format|typecheck|ci|ls|outdated|run|run-script)$/;
/** What a wildcard may stand behind: work that is done again and again with other
 * arguments. Everything else is offered as the exact line. */
const REPEATED: Record<string, RegExp> = {
  git: /^(?:status|log|diff|show|blame|fetch|add|commit|grep|rev-parse|ls-files)$/,
  npm: SCRIPTS, pnpm: SCRIPTS, yarn: SCRIPTS, bun: SCRIPTS, deno: /^(?:test|check|lint|fmt|task)$/,
  cargo: /^(?:test|check|build|clippy|fmt|run|doc|tree|bench|nextest)$/, go: /^(?:test|build|vet|fmt|list)$/, dotnet: /^(?:test|build|format)$/,
  mvn: /^(?:test|compile|verify)$/, gradle: /^(?:test|build|check)$/, './gradlew': /^(?:test|build|check)$/, make: /^[\w-]+$/, just: /^[\w-]+$/,
};
const TOOLS = /^(?:ls|pwd|wc|which|tsc|eslint|prettier|biome|vitest|jest|pytest|ruff|mypy|black|rspec|phpunit)$/;

/** `npm test -- cart` becomes `npm test *`. Unusual lines stay as they are. */
export function commandPattern(command: string): string {
  const line = command.trim(), words = line.split(/\s+/);
  if (/[;&|<>$`(){}\n*?]/.test(line)) return line;
  if (TOOLS.test(words[0])) return `${words[0]} *`;
  if (!REPEATED[words[0]]?.test(words[1] ?? '')) return line;
  // A script is named by the word after `run`.
  if (/^(?:run|run-script|task)$/.test(words[1]) && words[0] !== 'cargo') return words[2] && !words[2].startsWith('-') ? `${words.slice(0, 3).join(' ')} *` : line;
  return `${words[0]} ${words[1]} *`;
}

/** The rule that fits what a request is about, or nothing when it is about several things. */
export function suggestRule(request: ToolApproval, options: { root?: string; fromAgent?: boolean } = {}): RuleSuggestion | null {
  if ((request.kind ?? 'tool') !== 'tool') return null;
  const preview = approvalPreview(request, options);
  const from = preview.title;
  if (preview.command) return { rule: { action: 'command', resource: commandPattern(preview.command).slice(0, 1024), effect: 'allow' }, from };
  if (preview.source) return null;
  if (preview.changes.length === 1) return { rule: { action: 'path', resource: preview.changes[0].destination ?? preview.changes[0].path, effect: 'allow' }, from };
  if (preview.changes.length) {
    const folders = new Set(preview.changes.map(change => (change.path.includes('/') ? change.path.slice(0, change.path.lastIndexOf('/')) : '')));
    const [folder] = folders;
    return folders.size === 1 && folder ? { rule: { action: 'path', resource: `${folder}/**`, effect: 'allow' }, from } : null;
  }
  const url = ['url', 'Url'].map(key => request.arguments[key]).find((value): value is string => typeof value === 'string');
  try { if (url) return { rule: { action: 'host', resource: new URL(url).hostname, effect: 'allow' }, from }; } catch { /* Not an address. */ }
  return /^[\w.:-]+$/.test(request.name) ? { rule: { action: 'tool', resource: request.name, effect: 'allow' }, from } : null;
}

let pending: RuleSuggestion | null = null;
const listeners = new Set<() => void>();
export function setRuleSuggestion(next: RuleSuggestion | null) { pending = next; for (const listener of listeners) listener(); }
export function useRuleSuggestion() {
  return useSyncExternalStore(listener => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => pending);
}
