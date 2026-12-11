import { Bot, Cpu, Sparkles, Terminal } from 'lucide-react';
import type { ProviderDriverKind } from '../../lib/types';

export function ProviderIcon({
  driver,
  size = 18,
}: {
  driver: ProviderDriverKind | string;
  size?: number;
}) {
  switch (driver) {
    case 'codex':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-codex"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 3a5 5 0 0 1 4.3 7.5L12 18" />
          <path d="M19.8 7.5a5 5 0 0 1-4.3 7.5H6.8" />
          <path d="M4.2 16.5A5 5 0 0 1 8.5 9h8.7" />
        </svg>
      );
    case 'claude-code':
    case 'claude':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-claude"
        >
          <line x1="12" y1="3" x2="12" y2="21" />
          <line x1="3" y1="12" x2="21" y2="12" />
          <line x1="5.6" y1="5.6" x2="18.4" y2="18.4" />
          <line x1="18.4" y1="5.6" x2="5.6" y2="18.4" />
        </svg>
      );
    case 'grok':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-grok"
        >
          <circle cx="12" cy="12" r="8.5" />
          <line x1="5.5" y1="18.5" x2="18.5" y2="5.5" />
        </svg>
      );
    case 'antigravity':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-antigravity"
        >
          <path d="M4.5 19.5 12 4.5l7.5 15" />
          <path d="M7.5 15.5c2.2-1.8 6.8-1.8 9 0" />
        </svg>
      );
    case 'opencode':
      return <Terminal size={size} aria-hidden="true" className="ph-driver-icon" />;
    case 'locallm':
      return <Cpu size={size} aria-hidden="true" className="ph-driver-icon" />;
    default:
      return driver ? (
        <Sparkles size={size} aria-hidden="true" className="ph-driver-icon" />
      ) : (
        <Bot size={size} aria-hidden="true" className="ph-driver-icon" />
      );
  }
}
