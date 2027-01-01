import { open } from '@tauri-apps/plugin-dialog';
import { FolderOpen } from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import { errorMessage, nativeAvailable } from '../../lib/api';
import { TextField } from './Fields';

/** A folder or a file, typed or picked. Empty stands for the default. */
export function FolderField({ title, file, ...field }: Omit<ComponentProps<typeof TextField>, 'mono' | 'suffix'> & { title: string; file?: boolean }) {
  const [error, setError] = useState('');
  async function pick() {
    try {
      const folder = await open({ directory: !file, multiple: false, title });
      if (typeof folder === 'string') await field.onCommit(folder);
      setError('');
    } catch (reason) { setError(errorMessage(reason)); }
  }
  return <span className="ui-folder">
    <TextField {...field} mono wide suffix={nativeAvailable && <button type="button" className="ui-text-action" disabled={field.disabled}
      aria-label={title} title={title} onClick={() => void pick()}><FolderOpen size={14} aria-hidden="true" /></button>} />
    {error && <span role="alert" className="ui-text-error">{error}</span>}
  </span>;
}
