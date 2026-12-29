import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, ChevronRight, ListFilter } from 'lucide-react';
import { SessionRunIndicator } from './SessionRunIndicator';
import './ProjectViewMenu.css';

const choices = {
  'Group By': ['Project', 'Repo', 'Environment', 'Status', 'Thread group', 'None'],
  'Sort By': ['Recently Used', 'Last Updated', 'Title', 'Manual Order'],
  'Running Indicator': ['Match Chat', 'Orbit', 'Spinner', 'Four Dots', 'Off'],
  Filters: ['All', 'Unread', 'Pinned', 'Working', 'Input needed'],
  Subtitle: ['None', 'Model', 'Status'],
  Decorations: ['Time and pins', 'Time', 'Pins', 'None'],
} as const;
type Field = keyof typeof choices;
export type ProjectView = { [K in Field]: typeof choices[K][number] } & {
  archived: boolean;
  autoPin: boolean;
  order: string[];
  pinnedGroups: string[];
};
const defaults: ProjectView = {
  'Group By': 'None',
  'Sort By': 'Recently Used',
  'Running Indicator': 'Orbit',
  Filters: 'All',
  Subtitle: 'None',
  Decorations: 'Time and pins',
  archived: false,
  autoPin: false,
  order: [],
  pinnedGroups: [],
};
const key = 'lmcode-project-view-v2';
const legacyKey = 'lmcode-project-view-v1';

function parseStoredView(raw: string | null, isLegacy = false): ProjectView | null {
  if (!raw) return null;
  const data = JSON.parse(raw);
  if (!data || typeof data !== 'object') return null;
  const view = { ...defaults };
  for (const field of Object.keys(choices) as Field[]) {
    if ((choices[field] as readonly string[]).includes(data[field])) Object.assign(view, { [field]: data[field] });
  }
  // Older profiles persisted the default on mount. Apply Orbit once, respecting Off.
  if (!data.indicatorVersion && view['Running Indicator'] !== 'Off') {
    view['Running Indicator'] = defaults['Running Indicator'];
  }
  // Project folders used to be the default and were saved on mount. Move those
  // profiles to the single thread list once; choosing Project again is kept.
  if (!data.layoutVersion && view['Group By'] === 'Project') view['Group By'] = defaults['Group By'];
  view.archived = data.archived === true;
  view.autoPin = data.autoPin === true;
  if (Array.isArray(data.pinnedGroups)) view.pinnedGroups = data.pinnedGroups.filter((id: unknown) => typeof id === 'string');
  if (Array.isArray(data.order)) view.order = data.order.filter((id: unknown) => typeof id === 'string');
  // Legacy v1 defaulted to Manual Order with an empty order array; upgrade untouched
  // profiles to Recently Used so newly created/active folders move to the top.
  if (isLegacy && data['Sort By'] === 'Manual Order' && view.order.length === 0) {
    view['Sort By'] = 'Recently Used';
  }
  return view;
}

function readView(): ProjectView {
  try {
    return parseStoredView(localStorage.getItem(key))
      ?? parseStoredView(localStorage.getItem(legacyKey), true)
      ?? defaults;
  } catch { return defaults; }
}

export function useProjectView() {
  const [view, setView] = useState(readView);
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify({ ...view, indicatorVersion: 2, layoutVersion: 1 })); } catch { /* Session only. */ }
  }, [view]);
  return [view, (patch: Partial<ProjectView>) => setView(prev => ({ ...prev, ...patch }))] as const;
}

interface Props {
  view: ProjectView;
  change: (patch: Partial<ProjectView>) => void;
  markRead?: () => void;
}

export function ProjectViewMenu({ view, change, markRead }: Props) {
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const flyout = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [advanced, setAdvanced] = useState(true);
  const [field, setField] = useState<Field | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function close() {
    clearTimeout(timer.current);
    setField(null);
    setOpen(false);
  }
  function dismiss() {
    close();
    trigger.current?.focus();
  }
  useLayoutEffect(() => {
    if (!open) return;
    const root = panel.current!;
    let frame: number | null = null;
    const runPlace = () => {
      const rect = trigger.current!.getBoundingClientRect();
      const rootW = root.offsetWidth;
      const rootH = root.offsetHeight;
      const left = Math.max(8, Math.min(rect.left - 4, innerWidth - rootW - 8));
      const top = Math.max(8, Math.min(rect.bottom + 3, innerHeight - rootH - 8));
      const sub = flyout.current;
      let subLeft = 0;
      let subTop = 0;
      if (sub && anchor.current) {
        const subW = sub.offsetWidth;
        const subH = sub.offsetHeight;
        const anchorTop = anchor.current.getBoundingClientRect().top;
        const right = left + rootW - 1;
        const x = right + subW <= innerWidth - 8 ? right :
          left >= subW + 8 ? left - subW + 1 : innerWidth - subW - 8;
        subLeft = Math.max(8, x);
        subTop = Math.max(8, Math.min(anchorTop - 5, innerHeight - subH - 8));
      }
      root.style.left = left + 'px';
      root.style.top = top + 'px';
      if (sub && anchor.current) {
        sub.style.left = subLeft + 'px';
        sub.style.top = subTop + 'px';
      }
    };
    const place = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        runPlace();
      });
    };
    runPlace();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null;
    observer?.observe(root);
    window.addEventListener('resize', place);
    root.addEventListener('scroll', place, { passive: true });
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener('resize', place);
      root.removeEventListener('scroll', place);
    };
  }, [open, field, advanced]);

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector('button')?.focus();
    function outside(e: Event) {
      const target = e.target as Node;
      if (![trigger, panel, flyout].some(ref => ref.current?.contains(target))) close();
    }
    document.addEventListener('mousedown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      clearTimeout(timer.current);
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  function back() {
    clearTimeout(timer.current);
    setField(null);
    anchor.current?.focus();
  }
  function keyboard(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === 'Escape' || (field && e.key === 'ArrowLeft')) {
      e.stopPropagation();
      if (field) back(); else dismiss();
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')).filter(item => !item.closest('[inert]'));
      const i = items.indexOf(e.target as HTMLButtonElement);
      items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
    }
  }
  function hover(next: Field | null, button?: HTMLButtonElement) {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (button) anchor.current = button;
      setField(next);
    }, field ? 170 : 85);
  }
  function row(name: Field) {
    function show(button: HTMLButtonElement) {
      clearTimeout(timer.current);
      anchor.current = button;
      setField(name);
      requestAnimationFrame(() => flyout.current?.querySelector('button')?.focus());
    }
    return <button aria-expanded={field === name} aria-haspopup="menu"
      onMouseEnter={e => hover(name, e.currentTarget)}
      onMouseLeave={() => clearTimeout(timer.current)}
      onKeyDown={e => { if (e.key === 'ArrowRight') show(e.currentTarget); }}
      onClick={e => show(e.currentTarget)}>
      {name}
      <span className="pv-value">
        {name === 'Running Indicator' && <SessionRunIndicator style={view[name]} />}
        {view[name]}
      </span>
      <ChevronRight size={14}/>
    </button>;
  }
  function toggle(name: 'archived' | 'autoPin', label: string) {
    return <button role="switch" aria-label={label} aria-checked={view[name]} onMouseEnter={() => hover(null)}
      onClick={() => { clearTimeout(timer.current); setField(null); change({ [name]: !view[name] }); }}>
      <span>{label}{name === 'autoPin' && <small>Show active threads in Pinned until they finish.</small>}</span>
      <span className="pv-track"/>
    </button>;
  }

  return <>
    <button ref={trigger} className="add-project-btn pv-trigger" aria-label="Project view options"
      title="Customize sidebar" aria-expanded={open} onClick={() => open ? close() : setOpen(true)}>
      <ListFilter size={16}/>
    </button>
    {open && createPortal(<>
      <div ref={panel} role="group" aria-label="Project view options" className="pv-panel" onKeyDown={keyboard}>
        <div className="pv-title">Customize sidebar</div>
        {row('Group By')}{row('Sort By')}{row('Running Indicator')}{toggle('archived', 'Archived Only')}
        <button className="pv-advanced" aria-expanded={advanced} onMouseEnter={() => hover(null)}
          onClick={() => { clearTimeout(timer.current); setField(null); setAdvanced(!advanced); }}>Advanced<ChevronDown size={14}/></button>
        <div className="pv-details" aria-hidden={!advanced} inert={!advanced}>
          <div>
            {row('Filters')}{row('Subtitle')}{row('Decorations')}{toggle('autoPin', 'Pin Running')}
            <button disabled={!markRead} onMouseEnter={() => hover(null)} onClick={() => { markRead?.(); dismiss(); }}>Mark All as Read</button>
          </div>
        </div>
      </div>
      {field && <div key={field} ref={flyout} className="pv-panel pv-sub" role="menu" aria-label={field}
        onMouseEnter={() => clearTimeout(timer.current)} onKeyDown={keyboard}>
        {choices[field].map(option => <button key={option} role="menuitemradio" aria-checked={view[field] === option}
          onClick={() => { change({ [field]: option }); back(); }}>
          {field === 'Running Indicator' && <SessionRunIndicator style={option as ProjectView['Running Indicator']} />}
          {option}{view[field] === option && <Check className="pv-check" size={15}/>}
        </button>)}
      </div>}
    </>, document.body)}
  </>;
}
