import { Check } from 'lucide-react';

export function MessageCopyIcon({ copied, size = 18 }: { copied: boolean; size?: number }) {
  if (copied) return <Check size={size} aria-hidden="true" />;
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="8" y="7.5" width="13" height="14" rx="3.5" />
    <path d="M16 4.75A3.5 3.5 0 0 0 12.75 2.5H6.5A3.5 3.5 0 0 0 3 6v7a3.5 3.5 0 0 0 2.25 3.27" />
  </svg>;
}

/** User prompt copy icon matching the front-bottom-left rounded square silhouette. */
export function UserMessageCopyIcon({ copied, size = 14 }: { copied: boolean; size?: number }) {
  if (copied) return <Check size={size} strokeWidth={1.9} aria-hidden="true" />;
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="4" y="8" width="12" height="12" rx="3" />
    <path d="M8 8V7a3 3 0 0 1 3-3h6a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-1" />
  </svg>;
}

/** User prompt edit icon: rounded diagonal pencil with an eraser band and no baseline. */
export function UserMessageEditIcon({ size = 14 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <g transform="rotate(45 12 12)">
      <path d="M8.75 15.25V6a2.75 2.75 0 0 1 2.75-2.75h1A2.75 2.75 0 0 1 15.25 6v9.25l-2.3 4.35a1.08 1.08 0 0 1-1.9 0l-2.3-4.35Z" />
      <path d="M8.75 8h6.5" />
    </g>
  </svg>;
}
