import { memo } from 'react';
import { registryIconKind, type FileIconKind } from '../lib/fileRegistry';

export type { FileIconKind };

export function fileIconKind(path: string): FileIconKind {
  return registryIconKind(path);
}

function BadgeSvg({
  kind,
  size,
  className,
  bg,
  fg,
  label,
}: {
  kind: FileIconKind;
  size: number;
  className?: string;
  bg: string;
  fg: string;
  label: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      data-file-icon={kind}
      className={className ? `file-type-icon ${className}` : 'file-type-icon'}
    >
      <rect x="1" y="1" width="14" height="14" rx="2.75" fill={bg} />
      <text
        x="8"
        y="11.2"
        textAnchor="middle"
        fill={fg}
        fontSize={label.length > 2 ? '6.4' : '7.4'}
        fontWeight="800"
        fontFamily="var(--font-sans)"
        letterSpacing="-0.03em"
      >
        {label}
      </text>
    </svg>
  );
}

export const FileTypeIcon = memo(function FileTypeIcon({
  path,
  size = 14,
  className,
}: {
  path: string;
  size?: number;
  className?: string;
}) {
  const kind = fileIconKind(path);
  const cls = className ? `file-type-icon ${className}` : 'file-type-icon';

  switch (kind) {
    case 'react':
    case 'react-test': {
      const color = kind === 'react-test' ? 'var(--file-icon-react-test)' : 'var(--file-icon-react)';
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color }}>
          <circle cx="8" cy="8" r="1.45" fill="currentColor" />
          <ellipse cx="8" cy="8" rx="6.4" ry="2.45" stroke="currentColor" strokeWidth="1.15" />
          <ellipse cx="8" cy="8" rx="6.4" ry="2.45" stroke="currentColor" strokeWidth="1.15" transform="rotate(60 8 8)" />
          <ellipse cx="8" cy="8" rx="6.4" ry="2.45" stroke="currentColor" strokeWidth="1.15" transform="rotate(120 8 8)" />
        </svg>
      );
    }
    case 'ts':
      return <BadgeSvg kind={kind} size={size} className={className} bg="var(--file-icon-ts-bg)" fg="var(--file-icon-ts-fg)" label="TS" />;
    case 'js':
      return <BadgeSvg kind={kind} size={size} className={className} bg="var(--file-icon-js-bg)" fg="var(--file-icon-js-fg)" label="JS" />;
    case 'html':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-html)' }}>
          <path d="M2.2 1.8h11.6l-1.05 10.6L8 14.2l-4.75-1.8L2.2 1.8Z" fill="currentColor" fillOpacity="0.16" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
          <path d="M6.2 6.1 4.6 8l1.6 1.9M9.8 6.1 11.4 8l-1.6 1.9" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'css':
    case 'scss': {
      const color = kind === 'scss' ? 'var(--file-icon-scss)' : 'var(--file-icon-css)';
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color }}>
          <path d="M5.8 3.2c-1.1 0-1.6.55-1.6 1.6v1.65c0 .75-.45 1.25-1.2 1.55.75.3 1.2.8 1.2 1.55v1.65c0 1.05.5 1.6 1.6 1.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M10.2 3.2c1.1 0 1.6.55 1.6 1.6v1.65c0 .75.45 1.25 1.2 1.55-.75.3-1.2.8-1.2 1.55v1.65c0 1.05-.5 1.6-1.6 1.6" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    }
    case 'json':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-json)' }}>
          <path d="M5.6 3.2c-1 0-1.5.5-1.5 1.5v1.8c0 .7-.4 1.2-1.1 1.5.7.3 1.1.8 1.1 1.5v1.8c0 1 .5 1.5 1.5 1.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M10.4 3.2c1 0 1.5.5 1.5 1.5v1.8c0 .7.4 1.2 1.1 1.5-.7.3-1.1.8-1.1 1.5v1.8c0 1-.5 1.5-1.5 1.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="8" cy="8" r="1" fill="currentColor" />
        </svg>
      );
    case 'rust':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-rust)' }}>
          <circle cx="8" cy="8" r="4.6" stroke="currentColor" strokeWidth="1.4" />
          <path d="M8 1.6v1.6M8 12.8v1.6M1.6 8h1.6M12.8 8h1.6M3.5 3.5l1.1 1.1M11.4 11.4l1.1 1.1M12.5 3.5l-1.1 1.1M4.6 11.4l-1.1 1.1" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
          <circle cx="8" cy="8" r="1.4" fill="currentColor" />
        </svg>
      );
    case 'python':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls}>
          <path d="M7.9 2C5.7 2 5.9 3 5.9 3v1.6h3.2v.6H4.6S2.5 5 2.5 7.5s1.8 2.4 1.8 2.4h1.1V8.6s-.1-1.6 1.6-1.6h2.7s1.5 0 1.5-1.5V3.4S11.4 2 7.9 2Zm-1.1.9a.55.55 0 1 1 0 1.1.55.55 0 0 1 0-1.1Z" fill="var(--file-icon-python)" />
          <path d="M8.1 14c2.2 0 2-1 2-1v-1.6H6.9v-.6h4.5s2.1.2 2.1-2.3-1.8-2.4-1.8-2.4h-1.1v1.3s.1 1.6-1.6 1.6H6.3s-1.5 0-1.5 1.5v2.1S4.6 14 8.1 14Zm1.1-.9a.55.55 0 1 1 0-1.1.55.55 0 0 1 0 1.1Z" fill="var(--file-icon-python-accent)" />
        </svg>
      );
    case 'markdown':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-md)' }}>
          <rect x="1.5" y="3" width="13" height="10" rx="1.8" stroke="currentColor" strokeWidth="1.25" />
          <path d="M3.8 10.2V5.8l2 2.4 2-2.4v4.4M11.2 5.8v4.2m0 0-1.4-1.5m1.4 1.5 1.4-1.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'shell':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-shell)' }}>
          <rect x="1.5" y="2.5" width="13" height="11" rx="2" stroke="currentColor" strokeWidth="1.25" />
          <path d="m4.5 6.2 2.3 1.8-2.3 1.8M8.2 10h3.3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'yaml':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-yaml)' }}>
          <path d="M3 4h4M3 8h7M3 12h5M9.5 4h3.5M10.5 12H13" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
        </svg>
      );
    case 'toml':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-toml)' }}>
          <path d="M4.5 3H2.8v10h1.7M11.5 3h1.7v10h-1.7M5.7 5.5h4.6M8 5.5v5.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'sql':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-sql)' }}>
          <ellipse cx="8" cy="4.2" rx="4.8" ry="1.8" stroke="currentColor" strokeWidth="1.25" />
          <path d="M3.2 4.2v7.6c0 1 2.15 1.8 4.8 1.8s4.8-.8 4.8-1.8V4.2M3.2 8c0 1 2.15 1.8 4.8 1.8s4.8-.8 4.8-1.8" stroke="currentColor" strokeWidth="1.25" />
        </svg>
      );
    case 'vue':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-vue)' }}>
          <path d="M2 3h2.6L8 9.2 11.4 3H14l-6 10.5L2 3Z" fill="currentColor" fillOpacity="0.22" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
        </svg>
      );
    case 'svelte':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-svelte)' }}>
          <path d="M10.8 4.4c-1-1.3-2.9-1.5-4.2-.6L4.5 5.2c-1.1.7-1.4 2.1-.7 3.2.3.5.8.9 1.4 1l2.7.7c.7.2 1.1.9.9 1.6-.1.4-.4.7-.7.9l-2.1 1.4c-1.3.9-3.2.7-4.2-.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
        </svg>
      );
    case 'go':
      return <BadgeSvg kind={kind} size={size} className={className} bg="var(--file-icon-go)" fg="var(--file-icon-ts-fg)" label="GO" />;
    case 'java':
      return <BadgeSvg kind={kind} size={size} className={className} bg="var(--file-icon-java)" fg="var(--file-icon-ts-fg)" label="JV" />;
    case 'cpp':
      return <BadgeSvg kind={kind} size={size} className={className} bg="var(--file-icon-cpp)" fg="var(--file-icon-ts-fg)" label="C+" />;
    case 'ruby':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-ruby)' }}>
          <path d="M4.5 3h7l2.5 3.5L8 13.5 2 6.5 4.5 3Z" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
        </svg>
      );
    case 'php':
      return <BadgeSvg kind={kind} size={size} className={className} bg="var(--file-icon-php)" fg="var(--file-icon-ts-fg)" label="PHP" />;
    case 'docker':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-docker)' }}>
          <rect x="3" y="6.5" width="2.4" height="2.2" rx="0.3" fill="currentColor" />
          <rect x="6.1" y="6.5" width="2.4" height="2.2" rx="0.3" fill="currentColor" />
          <rect x="9.2" y="6.5" width="2.4" height="2.2" rx="0.3" fill="currentColor" />
          <rect x="6.1" y="3.8" width="2.4" height="2.2" rx="0.3" fill="currentColor" />
          <path d="M2 9.8h10.8c.8 0 1.4-.4 1.7-1.1-.4.1-1.1.1-1.5-.2-.1 2.5-2.1 4.4-5.2 4.4-3.1 0-5.4-1.2-5.8-3.1Z" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
        </svg>
      );
    case 'image':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-image)' }}>
          <rect x="2" y="2.5" width="12" height="11" rx="1.8" stroke="currentColor" strokeWidth="1.25" />
          <circle cx="5.7" cy="5.8" r="1.1" fill="currentColor" />
          <path d="m2.5 11.5 3.3-3.2 2.4 2.2 2-1.8 3.3 2.8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'pdf':
      return <BadgeSvg kind={kind} size={size} className={className} bg="var(--file-icon-pdf)" fg="var(--file-icon-ts-fg)" label="PDF" />;
    case 'word':
      return <BadgeSvg kind={kind} size={size} className={className} bg="var(--file-icon-word)" fg="var(--file-icon-ts-fg)" label="DOC" />;
    case 'excel':
      return <BadgeSvg kind={kind} size={size} className={className} bg="var(--file-icon-excel)" fg="var(--file-icon-ts-fg)" label="XLS" />;
    case 'powerpoint':
      return <BadgeSvg kind={kind} size={size} className={className} bg="var(--file-icon-ppt)" fg="var(--file-icon-ts-fg)" label="PPT" />;
    case 'csv':
      return <BadgeSvg kind={kind} size={size} className={className} bg="var(--file-icon-csv)" fg="var(--file-icon-ts-fg)" label="CSV" />;
    case 'archive':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-archive)' }}>
          <rect x="2.2" y="2.5" width="11.6" height="11" rx="1.8" stroke="currentColor" strokeWidth="1.25" />
          <path d="M8 2.5v2.2M8 6.2v1.6M6.8 9.2h2.4v2.3H6.8z" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'audio':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-audio)' }}>
          <path d="M6.4 11.4V4.2l6.2-1.4v7.2" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="4.7" cy="11.5" r="1.7" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="10.9" cy="10.1" r="1.7" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      );
    case 'video':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-video)' }}>
          <rect x="1.8" y="3.2" width="12.4" height="9.6" rx="1.8" stroke="currentColor" strokeWidth="1.25" />
          <path d="M6.7 5.8 10.7 8l-4 2.2V5.8Z" fill="currentColor" />
        </svg>
      );
    case 'text':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-text)' }}>
          <path d="M3.5 2h6L12.5 5v9h-9V2Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
          <path d="M5.5 7.2h5M5.5 9.6h5M5.5 11.8h3.2" stroke="currentColor" strokeWidth="1.15" strokeLinecap="round" />
        </svg>
      );
    case 'binary':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-binary)' }}>
          <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="1.8" stroke="currentColor" strokeWidth="1.25" />
          <path d="M5.5 5.4h1.4v5.2H5.5M9.2 5.4h1.6v5.2H9.2z" stroke="currentColor" strokeWidth="1.15" strokeLinejoin="round" />
        </svg>
      );
    case 'xml':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-html)' }}>
          <path d="M5.2 4.5 2.2 8l3 3.5M10.8 4.5 13.8 8l-3 3.5M8.9 3.6l-1.8 8.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'config':
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon={kind} className={cls} style={{ color: 'var(--file-icon-config)' }}>
          <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.3" />
          <path d="M8 2.2v1.6M8 12.2v1.6M2.2 8h1.6M12.2 8h1.6M3.9 3.9l1.1 1.1M11 11l1.1 1.1M12.1 3.9 11 5M5 11l-1.1 1.1" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
        </svg>
      );
    default:
      return (
        <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" data-file-icon="file" className={cls} style={{ color: 'var(--muted)' }}>
          <path d="M4 2h5.3L12.5 5.2V14H4V2Z" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
          <path d="M9 2v3.5h3.5" stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round" />
        </svg>
      );
  }
});
