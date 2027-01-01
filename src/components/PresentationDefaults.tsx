import { useEffect, useRef, useState } from 'react';
import { savePresentationDefault } from '../hooks/usePresentationMode';
import { api } from '../lib/api';
import type { PresentationMode } from '../lib/types';
import { SettingsRow } from '../settings/ui';
import { Select } from './ui/Select';

const MODES = [
  { value: 'auto', label: 'When asked', hint: 'Charts and diagrams on request' },
  { value: 'text', label: 'Text only', hint: 'No instructions for visuals are sent' },
  { value: 'visual', label: 'Visual', hint: 'Formats answers visually by itself' },
] as const;

/** How the built-in agent formats answers. Changed only here, never in the composer. */
export function PresentationDefaults() {
  const [mode, setMode] = useState<PresentationMode>('auto');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const revision = useRef(0);
  useEffect(() => {
    const token = ++revision.current;
    void api.getPresentationMode?.(null).then(value => { if (value && revision.current === token) setMode(value.defaultMode); }).catch(() => {});
    return () => { revision.current++; };
  }, []);
  async function choose(next: PresentationMode) {
    if (saving) return;
    const token = ++revision.current;
    setSaving(true);
    try {
      await savePresentationDefault(next);
      if (revision.current === token) { setMode(next); setError(''); }
    } catch { if (revision.current === token) setError('Could not save response presentation.'); }
    finally { if (revision.current === token) setSaving(false); }
  }
  return <SettingsRow title="Response presentation" description={error ? <span role="alert">{error}</span> : 'For API models.'}
    onReset={mode !== 'auto' && !saving ? () => void choose('auto') : undefined}
    control={id => <Select id={id} label="Response presentation" value={mode} options={MODES} disabled={saving} onChange={next => void choose(next)} />} />;
}
