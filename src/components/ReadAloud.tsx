import { Volume2, VolumeX } from 'lucide-react';
import { useState } from 'react';
import { errorMessage, nativeAvailable } from '../lib/api';
import { toggleReading, useReading } from '../lib/readAloud';

/** Reads a reply with the voice of the system. */
export function ReadAloud({ id, text }: { id: string; text: string }) {
  const reading = useReading(id);
  const [error, setError] = useState('');
  if (!nativeAvailable) return null;
  const label = reading ? 'Stop reading' : 'Read aloud';
  return <><button type="button" className="icon-button message-action-icon" aria-label={label} title={label} aria-pressed={reading}
    onClick={() => { setError(''); void toggleReading(id, text).catch(e => setError(errorMessage(e))); }}>{reading ? <VolumeX size={16} strokeWidth={1.75} aria-hidden="true" /> : <Volume2 size={16} strokeWidth={1.75} aria-hidden="true" />}</button>
    {error && <small role="alert">{error}</small>}</>;
}
