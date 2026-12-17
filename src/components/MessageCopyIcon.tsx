import { Check } from 'lucide-react';

export function MessageCopyIcon({ copied, size = 18 }: { copied: boolean; size?: number }) {
  if (copied) return <Check size={size} aria-hidden="true" />;
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="8" y="7.5" width="13" height="14" rx="3.5" />
    <path d="M16 4.75A3.5 3.5 0 0 0 12.75 2.5H6.5A3.5 3.5 0 0 0 3 6v7a3.5 3.5 0 0 0 2.25 3.27" />
  </svg>;
}
