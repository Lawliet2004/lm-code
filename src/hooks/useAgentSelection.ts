import { useEffect, useRef, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import type { ExternalHarnessConfig } from '../lib/types';

type Choice = { harness: string; model?: string | null; reasoningEffort?: string | null; approvalMode?: string | null };
type OwnedChoice = { owner: string; choice: Choice | null };

// A draft is a local choice until it gets a conversation ID. Only Settings
// changes the global default. Late reads must never replace another chat's choice.
export function useAgentSelection(id: string | null, owner: string, config: ExternalHarnessConfig | null, onError: (error: string) => void) {
  const [draft, setDraft] = useState<OwnedChoice>();
  const [saved, setSaved] = useState<OwnedChoice>();
  const [failedRead, setFailedRead] = useState<string>();
  const [saving, setSaving] = useState(false);
  const revision = useRef(0);
  const needsRead = id && nativeAvailable && typeof api.getConversationHarness === 'function';
  useEffect(() => {
    const version = ++revision.current;
    if (!id || !needsRead) return;
    setFailedRead(undefined);
    setDraft(undefined);
    void api.getConversationHarness(id).then(state => {
      if (revision.current !== version) return;
      setSaved({ owner: id, choice: state.overrideHarness ? {
        harness: state.overrideHarness, model: state.effectiveModel,
        reasoningEffort: state.effectiveReasoningEffort, approvalMode: state.effectiveApprovalMode,
      } : null });
    }).catch(e => {
      if (revision.current === version) {
        setFailedRead(id);
        onError(errorMessage(e));
      }
    });
    return () => { revision.current++; };
  }, [id, needsRead]);

  const pinned = id ? saved : draft;
  const selection = pinned?.owner === owner ? pinned.choice : null;
  const harness = selection?.harness ?? config?.defaultHarness ?? 'locallm';
  const defaults = config?.connectors[harness];
  const options = {
    model: selection?.model || defaults?.model || null,
    reasoningEffort: selection?.reasoningEffort ?? (defaults?.reasoningEffort || null),
    approvalMode: selection?.approvalMode || defaults?.approvalMode || 'default',
  };

  async function select(change: Choice) {
    if (!nativeAvailable) return;
    const choice = { ...(change.harness === harness ? options : {}), ...change };
    if (!id) {
      setDraft({ owner, choice });
      return;
    }
    const version = ++revision.current;
    setSaving(true);
    try {
      const { harness: account, ...fields } = choice;
      const state = await api.setConversationHarness(id, account, fields);
      if (version === revision.current) setSaved({ owner, choice: {
        harness: state.effectiveHarness, model: state.effectiveModel,
        reasoningEffort: state.effectiveReasoningEffort, approvalMode: state.effectiveApprovalMode,
      } });
    } catch (e) {
      onError(errorMessage(e));
      return false;
    } finally {
      setSaving(false);
    }
    return true;
  }

  return {
    harness, ...options, select,
    clearDraft: () => { if (!id) setDraft(undefined); },
    forNewChat: (model?: string) => harness === 'locallm' ? { harness } : { harness, ...options, model: model ?? options.model },
    pending: saving || Boolean(needsRead && saved?.owner !== owner && failedRead !== owner),
    readFailed: Boolean(id && failedRead === id && saved?.owner !== owner),
    async pin(conversationId: string, model?: string) {
      if (id === conversationId && (!selection || (model && !selection.model))) {
        if (!await select({ harness, model: model ?? options.model })) throw new Error('Could not save the account for this chat.');
      }
    },
  };
}
