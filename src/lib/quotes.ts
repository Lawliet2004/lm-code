export interface QuotedSelection {
  id: string;
  text: string;
}

const MAX_QUOTE_CHARS = 8000;
const MAX_QUOTES_PER_DRAFT = 6;

export function normalizeQuotedText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_QUOTE_CHARS);
}

export function createQuote(raw: string): QuotedSelection | null {
  const text = normalizeQuotedText(raw);
  if (!text) return null;
  const id = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `quote-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  return { id, text };
}

export function appendQuote(current: QuotedSelection[], raw: string): QuotedSelection[] {
  const next = createQuote(raw);
  if (!next) return current;
  if (current.some(item => item.text === next.text)) return current;
  const trimmed = current.length >= MAX_QUOTES_PER_DRAFT
    ? current.slice(current.length - MAX_QUOTES_PER_DRAFT + 1)
    : current;
  return [...trimmed, next];
}

export function quotePreviewText(text: string, maxLength = 64): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= maxLength) return compact;
  return `${compact.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

export function formatQuotedBlock(quotes: QuotedSelection[]): string {
  return quotes
    .map(quote =>
      quote.text
        .split('\n')
        .map(line => (line.trim() ? `> ${line}` : '>'))
        .join('\n'),
    )
    .join('\n\n');
}

export function prependQuotesToDraft(draft: string, quotes: QuotedSelection[]): string {
  if (!quotes.length) return draft;
  const block = formatQuotedBlock(quotes);
  const body = draft.trim();
  return body ? `${block}\n\n${body}` : block;
}
