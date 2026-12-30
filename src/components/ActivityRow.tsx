import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ToolKind } from '../lib/toolActivity';
import { ActivityLabel } from './ActivityIndicator';
import { TraceIcon } from './TraceIcon';

const PATH = /^(?!\/\/)(?:[^\s<>|]*[\\/])([^\\/\s]+)$/;

/** The file name carries the meaning, so the folders before it step back. The
 * text stays in one piece for search, selection and screen readers. */
function Target({ text, mono, path }: { text: string; mono?: boolean; path?: boolean }) {
  const shown = text.length > 400 ? `${text.slice(0, 400)}…` : text;
  if (mono) return <code className="activity-target command-preview" title={text}>{shown}</code>;
  const name = path ? PATH.exec(shown)?.[1] : undefined;
  return <span className="activity-target" title={text} data-path={name ? true : undefined}>
    {name ? <><span className="activity-folder">{shown.slice(0, -name.length)}</span>{name}</> : shown}
  </span>;
}

/** The line every step shares: icon, words, results, arrow. `activity.css` is
 * the only owner of its geometry. */
export function ActivityRow({ kind, verb, target, mono, detail, meta, more, live = false, opens = false, icon }: {
  kind: ToolKind;
  verb?: string;
  target?: string;
  mono?: boolean;
  /** Quieter words after the label, such as the files a group read. */
  detail?: string;
  meta?: ReactNode;
  /** Controls and facts that only show on demand. They stand after the arrow. */
  more?: ReactNode;
  live?: boolean;
  opens?: boolean;
  icon?: ReactNode;
}) {
  return <>
    {icon ?? <TraceIcon kind={kind} size={16} live={live && kind === 'command'} />}
    <span className="activity-text" role={live ? 'status' : undefined} data-testid={live ? 'status-running' : undefined}>
      <ActivityLabel active={live}>
        {verb && <span className="activity-verb">{verb}</span>}
        {verb && target && ' '}
        {target && <Target text={target} mono={mono} path={kind === 'read' || kind === 'edit' || kind === 'folder' || kind === 'image'} />}
      </ActivityLabel>
      {detail && <span className="activity-detail">{detail}</span>}
    </span>
    {(meta || more || opens) && <span className="activity-end">
      {meta}
      {opens && <ChevronRight size={14} className="activity-chevron" aria-hidden="true" />}
      {more}
    </span>}
  </>;
}
