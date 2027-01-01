import { Fragment, type Ref } from 'react';
import { BarChart3, Brain, CircleDot, FileSearch, FileText, GitFork, GitPullRequest, Hash, HelpCircle, History, Layers, LineChart, ListTodo, MessageCircle, Minimize2, Network, Palette, PenTool, Play, Shapes, Sparkles, SquareSlash, Target, Workflow } from 'lucide-react';
import type { MentionItem } from '../hooks/useComposerSuggestions';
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

const LISTS = { '@': 'Files and threads', $: 'Skills', '#': 'Issues and pull requests' };
const GROUPS: Partial<Record<MentionItem['kind'], string>> = { file: 'Files', thread: 'Threads', pull: 'Pull requests', issue: 'Issues' };

function MentionIcon({ item }: { item: MentionItem }) {
  if (item.kind === 'file') return <FileTypeIcon path={item.key} size={14} />;
  const Icon = { skill: Sparkles, thread: MessageCircle, pull: GitPullRequest, issue: CircleDot, number: Hash }[item.kind];
  return <span className="kw-slash-icon" aria-hidden="true"><Icon size={14} strokeWidth={1.75} /></span>;
}

/** Files and threads for @, skills for $, issues and pull requests for #. */
export function MentionSuggestions({ ref, trigger, items, active, onHover, onPick }: ListProps<MentionItem> & { trigger: keyof typeof LISTS }) {
  const mixed = new Set(items.map(item => item.kind)).size > 1;
  return (
    <div ref={ref} className="kw-slash-popover" role="listbox" aria-label={LISTS[trigger]}>
      {items.map((item, idx) => <Fragment key={item.key}>
        {mixed && GROUPS[item.kind] && item.kind !== items[idx - 1]?.kind && <div className="kw-slash-group" role="presentation">{GROUPS[item.kind]}</div>}
        <button
          id={`mention-opt-${idx}`}
          type="button"
          role="option"
          aria-selected={idx === active}
          className={`kw-slash-option${idx === active ? ' is-active' : ''}`}
          onMouseDown={e => e.preventDefault()}
          onMouseEnter={() => onHover(idx)}
          onClick={() => onPick(item)}
          title={item.kind === 'file' ? item.key : [item.label, item.detail].filter(Boolean).join(' · ')}
        >
          <MentionIcon item={item} />
          <span className="kw-slash-cmd">{item.label}</span>
          {item.detail && <span className="kw-slash-desc">{item.detail}</span>}
          {item.inChat && <span className="kw-slash-tag">In chat</span>}
        </button>
      </Fragment>)}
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
