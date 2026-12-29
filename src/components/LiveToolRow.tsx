import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ToolKind } from '../lib/toolActivity';
import { ActivityLabel } from './ActivityIndicator';
import { TraceIcon } from './TraceIcon';

/** Past this length a label is usually clipped at the default window width. */
const CLIPPED = 60;

/** A step that has no result yet. There is nothing to open, so an arrow only
 * appears when it can reveal the rest of a long command. */
export function LiveToolRow({ kind, label, target = '', detail, active = true, announce = true }: {
  kind: ToolKind; label: string; target?: string; detail?: ReactNode; active?: boolean; announce?: boolean;
}) {
  const live = announce ? undefined : 'off';
  const row = <>
    <TraceIcon kind={kind} size={17} live={active && kind === 'command'} />
    <ActivityLabel active={active}>{label}{target && <> <code>{target}</code></>}</ActivityLabel>
    {detail && <small className="live-tool-detail">{detail}</small>}
  </>;
  return label.length + target.length > CLIPPED
    ? <details className="live-tool-details" aria-live={live}>
      <summary>{row}<ChevronRight size={14} aria-hidden="true" /></summary>
    </details>
    : <div className="live-tool-row" aria-live={live}>{row}</div>;
}
