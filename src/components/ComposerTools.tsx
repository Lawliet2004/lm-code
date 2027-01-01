import { useEffect, useRef, useState } from 'react';
import { AtSign, AudioLines, BookmarkPlus, Camera, DollarSign, Hash, Library, Paperclip, Slash } from 'lucide-react';

interface ComposerToolsProps {
  disabled?: boolean;
  canAttach: boolean;
  onAttach: () => void;
  onScreenshot?: () => void;
  onLiveVoice?: () => void;
  onMention?: () => void;
  onWork?: () => void;
  onSkill?: () => void;
  onCommand?: () => void;
  onStash?: () => void;
  onOpenStash?: () => void;
}

export function ComposerTools({ disabled, canAttach, onAttach, onScreenshot, onLiveVoice, onMention, onWork, onSkill, onCommand, onStash, onOpenStash }: ComposerToolsProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLButtonElement>('[role="dialog"] button:enabled')?.focus();
    function dismiss(event: Event) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [open]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  const actions = [
    { label: 'Add files', Icon: Paperclip, run: onAttach, disabled: !canAttach },
    { label: 'Screenshot', Icon: Camera, run: onScreenshot, disabled: !canAttach },
    { label: 'Mention a file or thread', Icon: AtSign, run: onMention },
    { label: 'Mention an issue or pull request', Icon: Hash, run: onWork },
    { label: 'Skills', Icon: DollarSign, run: onSkill },
    { label: 'Commands', Icon: Slash, run: onCommand },
    { label: 'Stash prompt', Icon: BookmarkPlus, run: onStash, disabled: !canAttach },
    { label: 'Prompt stash', Icon: Library, run: onOpenStash, disabled: !canAttach },
    { label: 'Live voice', Icon: AudioLines, run: onLiveVoice },
  ];

  return (
    <div className="composer-tools" ref={root} onKeyDown={event => {
      if (open && event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    }}>
      <button ref={trigger} type="button" className="icon-button attach-button" disabled={disabled}
        aria-label="Add files and tools" title="Add files and tools" aria-expanded={open}
        aria-haspopup="dialog" onClick={() => setOpen(!open)}>
        <Paperclip size={18} strokeWidth={1.75} />
      </button>
      {open && <div role="dialog" aria-label="Files and tools" className="composer-tools-menu">
        {actions.map(({ label, Icon, run, disabled: unavailable }) => run && (
          <button key={label} type="button" disabled={unavailable} onClick={() => { close(); run(); }}>
            <Icon size={16} aria-hidden="true" />{label}
          </button>
        ))}
      </div>}
    </div>
  );
}
