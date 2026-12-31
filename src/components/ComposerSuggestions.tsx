import { Fragment, type Ref } from 'react';
import { BarChart3, Brain, FileSearch, FileText, GitFork, HelpCircle, History, Layers, LineChart, ListTodo, Minimize2, Network, Palette, PenTool, Play, Shapes, Sparkles, SquareSlash, Target, Workflow } from 'lucide-react';
import { formatMentionPath } from '../lib/mentions';
import { FileTypeIcon } from './FileTypeIcon';

const SLASH_COMMAND_ICONS: Record<string, typeof FileText> = {
  '/goal': Target,
  '/plan': ListTodo,
  '/review': FileSearch,
  '/catchup': History,
  '/graphify': Network,
  '/ponytail': Minimize2,
  '/impeccable': Palette,
  '/sketch': PenTool,
  '/compact': Minimize2,
  '/diagram': Workflow,
  '/chart': BarChart3,
  '/flow': GitFork,
  '/mindmap': Brain,
  '/quiz': HelpCircle,
  '/flashcards': Layers,
  '/visual': Shapes,
  '/plot': LineChart,
  '/simulate': Play,
  '/summary': FileText,
};

interface ListProps<Item> {
  ref: Ref<HTMLDivElement>;
  items: Item[];
  active: number;
  onHover: (index: number) => void;
  onPick: (item: Item) => void;
}

/** Workspace files for @, skills for $. */
export function MentionSuggestions({ ref, trigger, items, active, onHover, onPick }: ListProps<{ label: string; detail?: string; inChat?: boolean }> & { trigger: string }) {
  return (
    <div ref={ref} className="kw-slash-popover" role="listbox" aria-label={trigger === '@' ? 'Workspace files' : 'Skills'}>
      {items.map((item, idx) => {
        const isFile = trigger === '@';
        const { name } = isFile ? formatMentionPath(item.label) : { name: `${trigger}${item.label}` };
        return (
          <button
            key={item.label}
            id={`mention-opt-${idx}`}
            type="button"
            role="option"
            aria-selected={idx === active}
            className={`kw-slash-option${idx === active ? ' is-active' : ''}`}
            onMouseDown={e => e.preventDefault()}
            onMouseEnter={() => onHover(idx)}
            onClick={() => onPick(item)}
            title={isFile ? item.label : item.detail || item.label}
          >
            {isFile
              ? <FileTypeIcon path={item.label} size={14} />
              : <span className="kw-slash-icon" aria-hidden="true"><Sparkles size={14} strokeWidth={1.75} /></span>}
            <span className="kw-slash-cmd">{isFile ? name : `${trigger}${item.label}`}</span>
            {item.detail && <span className="kw-slash-desc">{item.detail}</span>}
            {isFile && item.inChat && <span className="kw-slash-tag">In chat</span>}
          </button>
        );
      })}
    </div>
  );
}

export function SlashSuggestions<Item extends { kind: string; key: string; label: string; description?: string; tag?: string; group?: string }>({ ref, items, active, note, onHover, onPick }: ListProps<Item> & {
  /** Why the list is not complete. */
  note?: string;
}) {
  return (
    <div ref={ref} className="kw-slash-popover" role="listbox" aria-label="Chat shortcuts">
      {items.map((item, idx) => {
        const Icon = item.kind === 'skill' || item.tag === 'Skill' ? Sparkles
          : SLASH_COMMAND_ICONS[item.label] ?? (item.kind === 'agent' ? SquareSlash : FileText);
        return (
          <Fragment key={item.key}>
          {item.group && item.group !== items[idx - 1]?.group && <div className="kw-slash-group" role="presentation">{item.group}</div>}
          <button
            id={`kw-slash-opt-${idx}`}
            type="button"
            role="option"
            aria-selected={idx === active}
            className={`kw-slash-option${idx === active ? ' is-active' : ''}`}
            onMouseDown={e => e.preventDefault()}
            onMouseEnter={() => onHover(idx)}
            onClick={() => onPick(item)}
            title={item.description}
          >
            <span className="kw-slash-icon" aria-hidden="true"><Icon size={14} strokeWidth={1.75} /></span>
            <span className="kw-slash-cmd">{item.label}</span>
            {item.description && <span className="kw-slash-desc">{item.description}</span>}
            {item.tag && <span className="kw-slash-tag">{item.tag}</span>}
          </button>
          </Fragment>
        );
      })}
      {note && <div className="kw-slash-empty" role="status">{note}</div>}
    </div>
  );
}
