import { Loader, Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage } from '../lib/api';
import { readGitPreferences } from '../lib/gitPreferences';
import { loadThreadSettings } from '../lib/threadSettings';
import './DraftText.css';

/** Writes a first version of a commit message or pull request. The person changes it and sends it. */
export function DraftText({ kind, root, base, template, hint, disabled, onDraft, onError }: {
  kind: 'commit' | 'pull'; root: string; base?: string;
  /** What the repository wants filled in. */
  template?: string;
  /** What is already typed. The draft keeps to it. */
  hint: string; disabled?: boolean; onDraft: (draft: { title: string; body: string }) => void; onError: (message: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const latest = useRef(root);
  latest.current = root;
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const what = kind === 'commit' ? 'a commit message from the staged changes' : 'a title and description from the commits';
  async function write() {
    setBusy(true);
    const { commitInstructions, pullInstructions } = readGitPreferences();
    const model = loadThreadSettings().defaults.textGenerationModel;
    try {
      const draft = await api.draftChangeText(root, kind, {
        hint, base, template, instructions: kind === 'commit' ? commitInstructions : pullInstructions,
        model: model?.providerId && model.modelId ? { providerId: model.providerId, modelId: model.modelId } : undefined,
      });
      // Another project may be open by now.
      if (alive.current && latest.current === root) onDraft(draft);
    } catch (e) { if (alive.current && latest.current === root) onError(errorMessage(e)); }
    finally { if (alive.current) setBusy(false); }
  }
  return <button type="button" className="draft-text" disabled={disabled || busy} aria-label={`Write ${what}`} title={busy ? 'Writing…' : `Write ${what}`} onClick={() => void write()}>
    {busy ? <Loader size={14} className="spinning" aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />}{busy ? 'Writing…' : 'Write'}</button>;
}
