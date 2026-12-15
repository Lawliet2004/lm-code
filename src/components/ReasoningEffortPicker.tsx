import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { EFFORT_LABELS } from '../lib/providerHub';
import type { HarnessReasoningEffort } from '../lib/types';

const EFFORT_LEVEL_BARS: Record<string, number> = {
  '': 2,
  none: 0,
  minimal: 1,
  low: 1,
  medium: 2,
  high: 3,
  xhigh: 4,
  max: 4,
};

const EFFORT_DESCRIPTIONS: Record<string, string> = {
  '': 'Model default thinking depth',
  none: 'No extra reasoning',
  minimal: 'Minimal reasoning',
  low: 'Light reasoning',
  medium: 'Balanced speed and reasoning depth',
  high: 'Deeper analysis for complex tasks',
  xhigh: 'Extended multi-step reasoning budget',
  max: 'Maximum reasoning depth',
};

function EffortSignalIcon({ level }: { level: string }) {
  const filled = EFFORT_LEVEL_BARS[level] ?? 2;
  const heights = [4, 7, 10, 13];
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      aria-hidden="true"
      className={`effort-signal-icon effort-level-${level || 'default'}`}
    >
      {heights.map((height, index) => {
        const active = index < filled;
        return (
          <rect
            key={height}
            x={1 + index * 3.25}
            y={13.5 - height}
            width="2.1"
            height={height}
            rx="1"
            className={active ? 'effort-bar active' : 'effort-bar'}
          />
        );
      })}
    </svg>
  );
}

export function ReasoningEffortPicker({
  efforts,
  value,
  disabled = false,
  onChange,
}: {
  efforts: string[];
  value: string;
  disabled?: boolean;
  onChange: (effort: HarnessReasoningEffort) => void;
}) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const currentLabel = EFFORT_LABELS[value] ?? (value || 'Default');

  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    if (list) {
      const selected = list.querySelector<HTMLButtonElement>('[aria-selected="true"]');
      const first = list.querySelector<HTMLButtonElement>('[role="option"]');
      (selected ?? first)?.focus();
    }
    function handlePointerDown(event: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [open]);

  function closeAndFocusTrigger() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleOptionKeyDown(event: React.KeyboardEvent<HTMLButtonElement>, index: number) {
    const options = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]');
    if (!options || options.length === 0) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeAndFocusTrigger();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      options[(index + 1) % options.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      options[(index - 1 + options.length) % options.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      options[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      options[options.length - 1]?.focus();
    }
  }

  return (
    <div
      ref={containerRef}
      className={`composer-effort-wrap ${open ? 'is-open' : ''}`}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.preventDefault();
          event.stopPropagation();
          closeAndFocusTrigger();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        className={`composer-effort-trigger ${open ? 'is-open' : ''}`}
        aria-label={`Reasoning effort: ${currentLabel}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`Reasoning effort: ${currentLabel}`}
        disabled={disabled}
        onClick={() => {
          if (!disabled) setOpen(prev => !prev);
        }}
      >
        <EffortSignalIcon level={value} />
        <span className="composer-effort-label">{currentLabel}</span>
        <ChevronDown
          size={12}
          className={`composer-effort-chevron ${open ? 'open' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <div className="composer-effort-popover">
          <div className="composer-effort-popover-head">
            <span className="composer-effort-popover-title">Reasoning effort</span>
            <span className="composer-effort-popover-sub">Thinking depth for this model</span>
          </div>
          <div
            ref={listRef}
            className="composer-effort-list"
            role="listbox"
            aria-label="Reasoning effort"
          >
            {efforts.map((level, index) => {
              const selected = level === value;
              const label = EFFORT_LABELS[level] ?? level;
              const desc = EFFORT_DESCRIPTIONS[level] ?? 'Reasoning depth preset';
              return (
                <button
                  key={level}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`composer-effort-option ${selected ? 'selected' : ''}`}
                  onClick={() => {
                    onChange(level as HarnessReasoningEffort);
                    closeAndFocusTrigger();
                  }}
                  onKeyDown={event => handleOptionKeyDown(event, index)}
                >
                  <span className="composer-effort-option-icon" aria-hidden="true">
                    <EffortSignalIcon level={level} />
                  </span>
                  <span className="composer-effort-option-copy">
                    <strong>{label}</strong>
                    <small>{desc}</small>
                  </span>
                  {selected && (
                    <span className="composer-effort-check" aria-hidden="true">
                      <Check size={13} />
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
