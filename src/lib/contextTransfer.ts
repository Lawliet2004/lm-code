import { userMessageParts } from './attachments';
import type { Message } from './types';

// Redact before the textarea's change handler can save a draft. Detection is best effort.
const token = /\b(?:sk-(?:ant-|proj-|or-v1-)?[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[\w]{24,}|AIza[\w-]{30,}|xox[baprs]-[\w-]{16,})/g;
const assignment = /^(\s*(?:export\s+)?[\w.-]*(?:API_KEY|ACCESS_TOKEN|AUTH_TOKEN|SECRET_KEY|CLIENT_SECRET|PASSWORD)\s*=\s*)(?!\$)[^\r\n]{8,}$/gim;

export function maskSecrets(text: string) {
  return text.replace(assignment, '$1[redacted]').replace(token, '[redacted]');
}

export function protectPaste(event: React.ClipboardEvent, insert: (text: string) => void, warn: (message: string) => void) {
  const field = event.target;
  if (!(field instanceof HTMLTextAreaElement)) return;
  const text = event.clipboardData?.getData?.('text/plain') ?? '';
  const safe = maskSecrets(text);
  if (text === safe) return;
  event.preventDefault();
  event.stopPropagation();
  const start = field.selectionStart;
  insert(field.value.slice(0, start) + safe + field.value.slice(field.selectionEnd));
  warn('Possible credentials were replaced with [redacted]. Review the draft before sending. To give shell commands a value privately, use “Give commands a private value” in the command palette.');
  requestAnimationFrame(() => { if (field.isConnected) field.setSelectionRange(start + safe.length, start + safe.length); });
}

// Only visible text, never reasoning, attachment bodies, tool calls or protocol state.
export function handoffDraft(messages: Pick<Message, 'role' | 'content'>[]) {
  const visible = messages.filter(m => m.role !== 'tool' && m.content.trim());
  if (!visible.length) return '';
  const excerpt = (m: Pick<Message, 'role' | 'content'>, limit: number) => {
    const content = m.role === 'user'
      ? userMessageParts(m.content).text.split('\n\nAttached files (reference data;')[0] : m.content;
    const safe = maskSecrets(content);
    return (m.role === 'user' ? 'User' : 'Assistant') + '\n' + (safe.length > limit ? safe.slice(0, limit) + '…' : safe);
  };
  return ['Thread excerpts for reference', excerpt(visible[0], 2000),
    ...visible.slice(1).slice(-4).map(m => excerpt(m, 1400))].join('\n\n');
}
