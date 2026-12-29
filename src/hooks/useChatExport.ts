import { useState } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { api, errorMessage } from '../lib/api';
import { bookmarks } from '../components/MessageBookmark';

export function useChatExport(setError: (message: string) => void) {
  const [exporting, setExporting] = useState(false);
  const [exportedPath, setExportedPath] = useState('');
  async function runExport(activeId: string | null, scope: string | null, kind: 'chat' | 'bookmarks' | 'project' = 'chat') {
    if (exporting) return;
    const target = kind === 'project' ? scope : activeId;
    if (!target) return;
    const selected = kind === 'bookmarks' ? bookmarks(target).map(item => item.id) : undefined;
    if (selected && !selected.length) return;
    setExporting(true); setError(''); setExportedPath('');
    try {
      const path = await save({ title: kind === 'project' ? 'Export project threads and tool history' : kind === 'bookmarks' ? 'Export bookmarked messages' : 'Export thread', defaultPath: `${kind === 'chat' ? 'conversation' : kind}-${target.slice(0, 8)}.md`, filters: [
        { name: 'Markdown', extensions: ['md'] }, { name: 'JSON (complete thread data)', extensions: ['json'] },
      ] });
      if (path) {
        if (kind === 'project') await api.exportProject(target, path);
        else if (selected) await api.exportConversation(target, path, selected);
        else await api.exportConversation(target, path);
        setExportedPath(path);
      }
    } catch (e) { setError(errorMessage(e)); }
    finally { setExporting(false); }
  }
  return { exporting, exportedPath, setExportedPath, runExport };
}
