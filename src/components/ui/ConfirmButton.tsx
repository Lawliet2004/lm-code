import { useEffect, useState, type ReactNode } from 'react';

/** Asks once more on the same button instead of opening a dialog. */
export function ConfirmButton({ label, confirm, onConfirm, disabled, className = 'secondary', icon, title }: {
  label: string; confirm: string; onConfirm: () => void; disabled?: boolean; className?: string;
  /** Shown instead of the label until it asks. The label stays its name. */
  icon?: ReactNode; title?: string;
}) {
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setAsking(false), 5000);
    return () => clearTimeout(timer);
  }, [asking]);
  return <button type="button" className={`${className}${asking ? ' danger' : ''}`} disabled={disabled} onBlur={() => setAsking(false)}
    aria-label={icon && !asking ? label : undefined} title={asking ? undefined : title ?? (icon ? label : undefined)}
    onClick={() => { if (asking) onConfirm(); setAsking(!asking); }}>{asking ? confirm : icon ?? label}</button>;
}
