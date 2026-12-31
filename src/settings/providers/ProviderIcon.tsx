import { useId } from 'react';
import { Bot, Cloud, Sparkles } from 'lucide-react';
import { ChatMark } from '../../components/ChatMark';
import type { ProviderDriverKind } from '../../lib/types';
import './ProviderIcon.css';

function renderBrandMark(driver: string, size: number, gradId: string) {
  switch (driver) {
    case 'codex':
    case 'openai':
    case 'chatgpt':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-codex"
        >
          <path d="M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364l2.0201-1.1638a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z" />
        </svg>
      );

    case 'grok':
    case 'xai':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-grok"
        >
          <path d="M5.9 15.8A7.2 7.2 0 0 1 16.4 6.3" />
          <path d="M18.4 8.6A7.2 7.2 0 0 1 7.9 17.9" />
          <path d="M3.8 20.2 20.5 3.5" strokeWidth="2.2" />
        </svg>
      );

    case 'antigravity':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-antigravity"
        >
          <defs>
            <linearGradient id={gradId} x1="14%" y1="90%" x2="86%" y2="30%">
              <stop offset="0%" stopColor="var(--brand-ag-blue)" />
              <stop offset="35%" stopColor="var(--brand-ag-green)" />
              <stop offset="68%" stopColor="var(--brand-ag-yellow)" />
              <stop offset="100%" stopColor="var(--brand-ag-red)" />
            </linearGradient>
          </defs>
          <path
            d="M4.2 19.8C3.1 19.8 2.6 18.7 3.1 17.5C5.2 12.6 7.7 5.2 10.2 3.8C11.3 3.2 12.7 3.2 13.8 4.0C16.2 5.7 18.8 12.8 20.9 17.6C21.4 18.7 20.8 19.8 19.6 19.8C18.2 19.8 17.0 18.6 15.7 16.5C14.4 14.4 13.3 13.0 12.0 13.0C10.7 13.0 9.6 14.4 8.3 16.5C7.0 18.6 5.6 19.8 4.2 19.8Z"
            fill={`url(#${gradId})`}
          />
        </svg>
      );

    case 'claude-code':
    case 'claude':
    case 'anthropic':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-claude"
        >
          <path d="M12 2.2c.48 0 .88.36.94.84l.56 4.78 2.94-3.78a.94.94 0 0 1 1.48 1.15l-2.82 3.92 4.44-1.8a.94.94 0 0 1 .7 1.74l-4.4 1.9 4.78.56a.94.94 0 0 1 0 1.88l-4.78.56 4.4 1.9a.94.94 0 0 1-.7 1.74l-4.44-1.8 2.82 3.92a.94.94 0 0 1-1.48 1.15l-2.94-3.78-.56 4.78a.94.94 0 0 1-1.88 0l-.56-4.78-2.94 3.78a.94.94 0 0 1-1.48-1.15l2.82-3.92-4.44 1.8a.94.94 0 0 1-.7-1.74l4.4-1.9-4.78-.56a.94.94 0 0 1 0-1.88l4.78-.56-4.4-1.9a.94.94 0 0 1 .7-1.74l4.44 1.8-2.82-3.92a.94.94 0 0 1 1.48-1.15l2.94 3.78.56-4.78c.06-.48.46-.84.94-.84Z" />
        </svg>
      );

    case 'gemini':
    case 'google':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-gemini"
        >
          <defs>
            <linearGradient id={gradId} x1="15%" y1="15%" x2="85%" y2="85%">
              <stop offset="0%" stopColor="var(--brand-gemini-start)" />
              <stop offset="100%" stopColor="var(--brand-gemini-end)" />
            </linearGradient>
          </defs>
          <path
            d="M12 2C12.35 7.55 16.45 11.65 22 12C16.45 12.35 12.35 16.45 12 22C11.65 16.45 7.55 12.35 2 12C7.55 11.65 11.65 7.55 12 2Z"
            fill={`url(#${gradId})`}
          />
        </svg>
      );

    case 'opencode':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-opencode"
        >
          <path
            fillRule="evenodd"
            clipRule="evenodd"
            d="M4.5 3.5h15a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1h-15a1 1 0 0 1-1-1v-15a1 1 0 0 1 1-1Zm3.2 3.2v10.6h8.6V6.7H7.7Z"
          />
          <rect x="9.6" y="10.2" width="4.8" height="7.1" opacity="0.42" />
        </svg>
      );

    case 'copilot':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-copilot"
        >
          <rect x="4.5" y="4" width="6.5" height="6.5" rx="2.4" />
          <rect x="13" y="4" width="6.5" height="6.5" rx="2.4" />
          <path d="M4.6 9.5C3.4 10.6 3 12 3 14v2c2.2 2.6 5.4 4 9 4s6.8-1.4 9-4v-2c0-2-.4-3.4-1.6-4.5" />
          <path d="M9.5 14v2M14.5 14v2" />
        </svg>
      );

    case 'cursor':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-cursor"
        >
          <path fillRule="evenodd" d="M12 2 21 7.1v9.8L12 22 3 16.900V7.100ZM5.3 8.1 12 12v7.700l6.7-11.600Z" />
        </svg>
      );

    case 'kiro':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-kiro"
        >
          <path fillRule="evenodd" d="M12 3C8.1 3 5.6 5.9 5.4 9.800c-.1 2.6-.6 4.3-1.5 6-.7 1.3.3 2.4 1.8 2 .7 1.9 2.6 3.2 4.7 3.2 1.4 0 2.5-.5 3.3-1.3.6.5 1.4.7 2.1.5 2.3-.6 3.2-4.6 3.2-9C19 6.1 16.2 3 12 3Zm-.6 5.200c.7 0 1.2.8 1.2 1.800s-.5 1.8-1.2 1.8-1.2-.8-1.2-1.8.5-1.8 1.2-1.800Zm4.2 0c.7 0 1.2.8 1.2 1.800s-.5 1.8-1.2 1.8-1.2-.8-1.2-1.8.5-1.8 1.2-1.800Z" />
        </svg>
      );

    case 'fx':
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
          className="ph-driver-icon ph-driver-fx"
        >
          <path d="M12 4.300c-2.7-.7-4.2.8-4.7 3.500L5.5 17.900c-.3 1.6-1.1 2.3-2.7 1.9" />
          <path d="M4.3 10h6.800M12.8 10l7.4 9.500M20.7 10l-8.9 9.5" />
        </svg>
      );

    case 'muse':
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
          className="ph-driver-icon ph-driver-muse"
        >
          <path d="M3.3 15.800c0-5 2.2-9.3 5.1-9.3 2.4 0 3.9 2.4 5.7 5.7 1.7 3 2.9 5.3 4.7 5.3 1.3 0 1.9-1.2 1.9-3.2 0-4.2-1.9-7.8-4.5-7.8-2.2 0-3.7 2.2-5.4 5.2-1.7 3-2.8 5.8-4.8 5.8-1.7 0-2.7-.6-2.7-1.700Z" />
        </svg>
      );

    case 'pi':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-pi"
        >
          <path fillRule="evenodd" d="M3 3h13.500v9H12v4.500H7.500V21H3ZM7.5 7.500V12H12V7.500Z" />
          <path d="M16.5 12H21v9h-4.500Z" />
        </svg>
      );

    case 'openrouter':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.95"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-openrouter"
        >
          <path d="M3.5 12h4.2c1.6 0 2.7-.8 3.7-2.2l1.2-1.7c.9-1.2 2-1.8 3.5-1.8h4" />
          <path d="m17.5 3.8 2.8 2.5-2.8 2.5" />
          <path d="M7.7 12c1.6 0 2.7.8 3.7 2.2l1.2 1.7c.9 1.2 2 1.8 3.5 1.8h4" />
          <path d="m17.5 15.2 2.8 2.5-2.8 2.5" />
        </svg>
      );

    case 'groq':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-groq"
        >
          <path d="M19.5 12a7.5 7.5 0 1 0-2.6 5.7" />
          <path d="M12.5 12h7v6.5" />
        </svg>
      );

    case 'deepseek':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-deepseek"
        >
          <path d="M20.8 9.2c-1.5.5-2.7 1.3-3.5 2.4-.5-3-2.9-5.3-6.2-5.6-3.7-.3-7 2.4-7.4 6.1-.4 3.8 2.5 7.1 6.4 7.4 3.4.3 6.3-1.4 7.7-4.2.5-1 1.4-2 2.8-2.6.6-.3.9-.9.7-1.6-.2-.7-.8-1.1-1.5-.9Zm-11 4.1a1.3 1.3 0 1 1 0-2.6 1.3 1.3 0 0 1 0 2.6Z" />
        </svg>
      );

    case 'mistral':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-mistral"
        >
          <path d="M3 4h3.6v3.2H3V4Zm14.4 0H21v3.2h-3.6V4ZM3 7.2h7.2v3.2H3V7.2Zm10.8 0H21v3.2h-7.2V7.2ZM3 10.4h18v3.2H3v-3.2Zm0 3.2h3.6v3.2H3v-3.2Zm7.2 0h3.6v3.2h-3.6v-3.2Zm7.2 0H21v3.2h-3.6v-3.2ZM3 16.8h6.2V20H3v-3.2Zm11.8 0H21V20h-6.2v-3.2Z" />
        </svg>
      );

    case 'together':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-together"
        >
          <circle cx="8" cy="8" r="3" />
          <circle cx="16" cy="8" r="3" opacity="0.65" />
          <circle cx="8" cy="16" r="3" opacity="0.65" />
          <circle cx="16" cy="16" r="3" />
        </svg>
      );

    case 'ollama':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className="ph-driver-icon ph-driver-ollama"
        >
          <path d="M8.5 9.5V5.2c0-1 .8-1.7 1.7-1.5.7.2 1.3.9 1.3 1.8v2.7h1V5.5c0-.9.6-1.6 1.3-1.8.9-.2 1.7.5 1.7 1.5v4.3" />
          <path d="M7 11.5c0-1.9 2.2-3 5-3s5 1.1 5 3v2.7c0 3.1-2.2 5.3-5 5.3s-5-2.2-5-5.3v-2.7Z" />
          <circle cx="10" cy="13" r="0.8" fill="currentColor" stroke="none" />
          <circle cx="14" cy="13" r="0.8" fill="currentColor" stroke="none" />
          <path d="M11 15.8c.6.4 1.4.4 2 0" />
        </svg>
      );

    case 'lm-studio':
    case 'lmstudio':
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
          className="ph-driver-icon ph-driver-lmstudio"
        >
          <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
          <path d="M8 9.5 11 12l-3 2.5" />
          <path d="M13 14.5h3.5" />
        </svg>
      );

    case 'lmcode':
      return <ChatMark size={size} className="ph-driver-icon ph-driver-local" />;

    case 'api':
      return <Cloud size={size} aria-hidden="true" className="ph-driver-icon ph-driver-api" />;

    default:
      return driver ? (
        <Sparkles size={size} aria-hidden="true" className="ph-driver-icon" />
      ) : (
        <Bot size={size} aria-hidden="true" className="ph-driver-icon" />
      );
  }
}

export function ProviderIcon({
  driver,
  size = 18,
  badge,
}: {
  driver: ProviderDriverKind | string;
  size?: number;
  badge?: string | null;
}) {
  const gradId = useId();
  const normalized = (driver || '').toLowerCase();
  const mark = renderBrandMark(normalized, size, gradId);

  if (!badge) return mark;

  return (
    <span
      className={`ph-icon-wrap${size <= 18 ? ' is-sm' : ''}`}
      style={{ width: size, height: size }}
    >
      {mark}
      <span className="ph-icon-badge" aria-hidden="true">
        {badge}
      </span>
    </span>
  );
}
