import { useId } from 'react';

interface JetBrainsBadgeSpec {
  initials: string;
  start: string;
  mid: string;
  end: string;
}

const JETBRAINS_SPECS: Record<string, JetBrainsBadgeSpec> = {
  'intellij-idea': { initials: 'IJ', start: '#FE315D', mid: '#FF318C', end: '#087CFA' },
  pycharm: { initials: 'PC', start: '#21D789', mid: '#FCF84A', end: '#07C3F2' },
  webstorm: { initials: 'WS', start: '#07C3F2', mid: '#087CFA', end: '#FCF84A' },
  clion: { initials: 'CL', start: '#21D789', mid: '#009AE5', end: '#21D789' },
  goland: { initials: 'GO', start: '#087CFA', mid: '#07C3F2', end: '#B74AF7' },
  rustrover: { initials: 'RR', start: '#FE315D', mid: '#FF6F00', end: '#21D789' },
  phpstorm: { initials: 'PS', start: '#B74AF7', mid: '#FE315D', end: '#765AF8' },
  rubymine: { initials: 'RM', start: '#FE2857', mid: '#FF318C', end: '#F97A12' },
  rider: { initials: 'RD', start: '#DD1265', mid: '#FE315D', end: '#FDB60D' },
  datagrip: { initials: 'DG', start: '#21D789', mid: '#07C3F2', end: '#9775FA' },
};

function renderJetBrainsBadge(
  spec: JetBrainsBadgeSpec,
  size: number,
  gradId: string,
  className: string,
) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={spec.start} />
          <stop offset="50%" stopColor={spec.mid} />
          <stop offset="100%" stopColor={spec.end} />
        </linearGradient>
      </defs>
      <rect x="2" y="2" width="20" height="20" rx="4.5" fill={`url(#${gradId})`} />
      <rect x="5" y="5" width="14" height="14" rx="2.5" fill="#18181B" />
      <text
        x="7.1"
        y="13.4"
        fill="#FFFFFF"
        fontSize="6.6"
        fontWeight="700"
        fontFamily="system-ui, -apple-system, sans-serif"
        letterSpacing="-0.4"
      >
        {spec.initials}
      </text>
      <rect x="7.2" y="15.8" width="6.2" height="1.4" rx="0.7" fill="#FFFFFF" />
    </svg>
  );
}

function renderFoldedRibbon(
  size: number,
  className: string,
  dark: string,
  mid: string,
  light: string,
) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <path
        d="M17.6 2.6 8.3 11.1 4.2 8 2.5 8.9v6.2L4.2 16l4.1-3.1 9.3 8.5 3.9-1.9V4.5l-3.9-1.9Z"
        fill={dark}
      />
      <path d="M17.6 2.6 8.3 11.1 17.6 15.8V2.6Z" fill={mid} opacity="0.92" />
      <path d="m17.6 21.4 3.9-1.9V4.5l-3.9-1.9v18.8Z" fill={light} />
      <path d="m4.2 8 13.4 13.4v-5.6L4.2 8Z" fill={mid} opacity="0.88" />
    </svg>
  );
}

/** Crisp built-in brand icon for detected code editors, with a generic fallback mark. */
export function EditorIcon({
  editorId,
  size = 15,
  className = '',
}: {
  editorId: string;
  size?: number;
  className?: string;
}) {
  const gradId = useId();
  const normalized = editorId.trim().toLowerCase();
  const classes = `editor-brand-icon editor-brand-${normalized || 'default'}${className ? ` ${className}` : ''}`;

  const jetbrains = JETBRAINS_SPECS[normalized];
  if (jetbrains) {
    return renderJetBrainsBadge(jetbrains, size, gradId, classes);
  }

  switch (normalized) {
    case 'vscode':
      return renderFoldedRibbon(size, classes, '#0065A9', '#007ACC', '#1F9CF0');

    case 'vscode-insiders':
      return renderFoldedRibbon(size, classes, '#0A6C5C', '#128C76', '#24BFA5');

    case 'vscodium':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <path d="M17.5 3 7.8 11.4 4.1 8.5 2.5 9.4v5.2l1.6.9 3.7-2.9L17.5 21l4-1.9V4.9L17.5 3Z" fill="#2F80ED" />
          <path d="m17.5 3-6.6 5.9 6.6 4.7V3Z" fill="#56CCF2" />
          <path d="M17.5 21V10.4l-6.6 4.7L17.5 21Z" fill="#1B5EC4" opacity="0.9" />
        </svg>
      );

    case 'cursor':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <path d="M12 2.2 20.6 7.1v9.8L12 21.8 3.4 16.9V7.1L12 2.2Z" fill="currentColor" opacity="0.14" />
          <path d="M12 2.2 20.6 7.1 12 12 3.4 7.1 12 2.2Z" fill="currentColor" opacity="0.45" />
          <path d="M12 12v9.8l8.6-4.9V7.1L12 12Z" fill="currentColor" opacity="0.88" />
          <path d="M12 12 3.4 7.1v9.8L12 21.8V12Z" fill="currentColor" opacity="0.62" />
          <path d="M12 2.2 20.6 7.1v9.8L12 21.8 3.4 16.9V7.1L12 2.2Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
        </svg>
      );

    case 'windsurf':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <defs>
            <linearGradient id={gradId} x1="10%" y1="15%" x2="90%" y2="85%">
              <stop offset="0%" stopColor="#09B6A2" />
              <stop offset="100%" stopColor="#0EA5E9" />
            </linearGradient>
          </defs>
          <path d="M3.5 7.2c4.2-2.2 8.2-1.8 11.4.8l5.6 4.5c-3.8 1-7.4.5-10.8-1.5L3.5 7.2Z" fill={`url(#${gradId})`} />
          <path d="M3.5 12.6c4.2-2.1 8.1-1.7 11.3.8l4.9 3.9c-3.6 1-7.1.5-10.3-1.4l-5.9-3.3Z" fill={`url(#${gradId})`} opacity="0.82" />
          <path d="M4.5 17.5c3.4-1.5 6.6-1.2 9.4.7l3.1 2.2c-2.9.6-5.7.3-8.4-1l-4.1-1.9Z" fill={`url(#${gradId})`} opacity="0.62" />
        </svg>
      );

    case 'kiro':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <defs>
            <linearGradient id={gradId} x1="15%" y1="10%" x2="85%" y2="90%">
              <stop offset="0%" stopColor="#A855F7" />
              <stop offset="100%" stopColor="#6D28D9" />
            </linearGradient>
          </defs>
          <path
            d="M12 2.6c-4.7 0-8 3.4-8 8.3v7.2c0 1.4 1.4 2.3 2.7 1.6l1.9-1.1 2.2 1.8c.7.6 1.7.6 2.4 0l2.2-1.8 1.9 1.1c1.3.7 2.7-.2 2.7-1.6v-7.2c0-4.9-3.3-8.3-8-8.3Z"
            fill={`url(#${gradId})`}
          />
          <rect x="8.6" y="8.8" width="2.2" height="3.6" rx="1.1" fill="#FFFFFF" />
          <rect x="13.2" y="8.8" width="2.2" height="3.6" rx="1.1" fill="#FFFFFF" />
        </svg>
      );

    case 'zed':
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
          className={classes}
        >
          <path d="M4.5 19.5V5.8c0-.7.6-1.3 1.3-1.3h13.7" />
          <path d="M19.5 4.5v13.7c0 .7-.6 1.3-1.3 1.3H4.5" />
          <path d="M4.5 19.5 19.5 4.5" />
          <path d="M8.5 8.5h6.2l-6.2 7h7" />
        </svg>
      );

    case 'trae':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#10B981" />
          <path d="M6.8 8.2h10.4v2.7h-3.8v6.9h-2.8v-6.9H6.8V8.2Z" fill="#0B1310" />
        </svg>
      );

    case 'void':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <circle cx="12" cy="12" r="8.8" stroke="currentColor" strokeWidth="2.1" />
          <path d="M14.8 5.2a7.2 7.2 0 1 0 0 13.6 6.2 6.2 0 1 1 0-13.6Z" fill="currentColor" />
        </svg>
      );

    case 'positron':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <polygon points="12,2.5 20.2,7.2 20.2,16.8 12,21.5 3.8,16.8 3.8,7.2" fill="#2563EB" />
          <circle cx="12" cy="12" r="3.4" fill="#FFFFFF" />
          <circle cx="12" cy="12" r="6.2" stroke="#93C5FD" strokeWidth="1.4" />
        </svg>
      );

    case 'pearai':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <path d="M12.2 3.2c1.6 0 2.6.9 2.9 2.2-1.5.3-2.5-.5-2.9-2.2Z" fill="#15803D" />
          <path
            d="M12 6.4c-2.1 0-3.2 1.6-3.7 3.8-.5 2-1.8 3.2-1.8 5.5 0 3 2.4 5.3 5.5 5.3s5.5-2.3 5.5-5.3c0-2.3-1.3-3.5-1.8-5.5-.5-2.2-1.6-3.8-3.7-3.8Z"
            fill="#22C55E"
          />
        </svg>
      );

    case 'qoder':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#4F46E5" />
          <circle cx="11.5" cy="11.5" r="4.8" stroke="#FFFFFF" strokeWidth="2.2" />
          <path d="m14.2 14.2 3.3 3.3" stroke="#38BDF8" strokeWidth="2.3" strokeLinecap="round" />
        </svg>
      );

    case 'android-studio':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#1E293B" />
          <path d="M12 5.2 6.6 18.2h2.4l1.2-3h3.6l1.2 3h2.4L12 5.2Zm-1.1 7.8 1.1-2.8 1.1 2.8h-2.2Z" fill="#3DDC84" />
          <circle cx="12" cy="12" r="6.8" stroke="#60A5FA" strokeWidth="1.2" opacity="0.65" />
        </svg>
      );

    case 'fleet':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <defs>
            <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#6B57FF" />
              <stop offset="55%" stopColor="#FF318C" />
              <stop offset="100%" stopColor="#087CFA" />
            </linearGradient>
          </defs>
          <path d="M4.2 12.2a7.8 7.8 0 0 1 13.7-5.1l-4.2 4.2a2.6 2.6 0 1 0 3.7 3.7l4.2-4.2A7.8 7.8 0 1 1 4.2 12.2Z" fill={`url(#${gradId})`} />
        </svg>
      );

    case 'sublime-text':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#FF9800" />
          <path d="m7.2 8.2 9.6-2.9v3.3l-9.6 2.9V8.2Z" fill="#FFFFFF" />
          <path d="m7.2 12.8 9.6 2.8v-3.2L7.2 9.6v3.2Z" fill="#FFE0B2" />
          <path d="m7.2 15.8 9.6-2.9v3.3l-9.6 2.9v-3.3Z" fill="#FFFFFF" />
        </svg>
      );

    case 'xcode':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <rect x="2.5" y="2.5" width="19" height="19" rx="5" fill="#147EFB" />
          <path d="m14.8 6.4 2.8 2.8-1.5 1.5-2.8-2.8 1.5-1.5Zm-1.9 2.3L7.2 14.4l2.4 2.4 5.7-5.7-2.4-2.4Z" fill="#FFFFFF" />
          <path d="M6.4 17.6h11.2" stroke="#BFDBFE" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      );

    case 'visual-studio':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <path d="M17.5 3.2 8.9 11.4 4.8 8.3 2.5 9.4v5.2l2.3 1.1 4.1-3.1 8.6 8.2 4-1.8V5l-4-1.8Z" fill="#8661C5" />
          <path d="m17.5 3.2-6.1 5.8 6.1 4.8V3.2Z" fill="#A88CE2" />
          <path d="M17.5 20.8v-10l-6.1 4.6 6.1 5.4Z" fill="#6843AD" />
        </svg>
      );

    case 'lapce':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <path d="M5 4v16h13.5l-3.2-3.4H8.6V7.4L5 4Z" fill="#3B82F6" />
          <path d="M11 8.5v5.6h6.8L11 8.5Z" fill="#60A5FA" />
        </svg>
      );

    case 'neovide':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <path d="M4.2 5.4 8.4 3v18l-4.2-2.4V5.4Z" fill="#57A143" />
          <path d="M19.8 5.4 15.6 3v18l4.2-2.4V5.4Z" fill="#1D78C1" />
          <path d="M8.4 3 19.8 18.6l-4.2 2.4L4.2 5.4 8.4 3Z" fill="#6BBF59" opacity="0.92" />
        </svg>
      );

    case 'nova':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <circle cx="12" cy="12" r="5.5" fill="#7C3AED" />
          <ellipse cx="12" cy="12" rx="9.5" ry="3.4" transform="rotate(-24 12 12)" stroke="#38BDF8" strokeWidth="1.8" />
        </svg>
      );

    case 'eclipse':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <circle cx="13" cy="12" r="7.5" fill="#2C2255" />
          <path d="M9.4 4.8a7.5 7.5 0 0 0 0 14.4 8.2 8.2 0 0 1 0-14.4Z" fill="#F7941E" />
          <path d="M7 9.6h13.2M6.4 12h14.1M7 14.4h13.2" stroke="#FFFFFF" strokeWidth="1.15" opacity="0.85" />
        </svg>
      );

    case 'textmate':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <rect x="2.8" y="2.8" width="18.4" height="18.4" rx="4.5" fill="#6366F1" />
          <circle cx="12" cy="12" r="4.2" fill="#FFFFFF" />
          <circle cx="12" cy="7.2" r="2.1" fill="#C7D2FE" />
          <circle cx="12" cy="16.8" r="2.1" fill="#C7D2FE" />
          <circle cx="7.2" cy="12" r="2.1" fill="#C7D2FE" />
          <circle cx="16.8" cy="12" r="2.1" fill="#C7D2FE" />
        </svg>
      );

    case 'bbedit':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#334155" />
          <text
            x="5.5"
            y="15.2"
            fill="#FFFFFF"
            fontSize="9"
            fontWeight="700"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            BB
          </text>
        </svg>
      );

    case 'pulsar':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <circle cx="12" cy="12" r="2.5" fill="#0EA5E9" />
          <ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(30 12 12)" stroke="#38BDF8" strokeWidth="1.6" />
          <ellipse cx="12" cy="12" rx="9" ry="3.8" transform="rotate(-30 12 12)" stroke="#8B5CF6" strokeWidth="1.6" />
        </svg>
      );

    case 'kdevelop':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <circle cx="12" cy="12" r="9" fill="#1D99F3" />
          <path d="M8.5 7v10M8.5 12l6-5M11.2 10.2 15.5 17" stroke="#FFFFFF" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    case 'qtcreator':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <path d="M5 4h11l4 4v12H8l-3-3V4Z" fill="#41CD52" />
          <text
            x="6.7"
            y="15"
            fill="#FFFFFF"
            fontSize="8.2"
            fontWeight="700"
            fontFamily="system-ui, -apple-system, sans-serif"
          >
            Qt
          </text>
        </svg>
      );

    case 'geany':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <rect x="2.8" y="2.8" width="18.4" height="18.4" rx="4.5" fill="#F59E0B" />
          <path d="M7.5 14.5c0-3.2 2-5.5 4.5-5.5s4.5 2.3 4.5 5.5H7.5Z" fill="#FFFFFF" />
          <circle cx="12" cy="6.8" r="1.4" fill="#FEF3C7" />
        </svg>
      );

    case 'lite-xl':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={classes}>
          <rect x="2.5" y="2.5" width="19" height="19" rx="4.5" fill="#EA580C" />
          <path d="M8.5 6.8v9.8h7.2" stroke="#FFFFFF" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );

    default:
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
          className={classes}
        >
          <rect x="3" y="4" width="18" height="16" rx="2.5" />
          <path d="m9 10-2.5 2L9 14" />
          <path d="m15 10 2.5 2L15 14" />
          <path d="m13 9-2 6" />
        </svg>
      );
  }
}
