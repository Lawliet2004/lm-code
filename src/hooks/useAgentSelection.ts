import { useEffect, useRef, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';
import { defaultApprovalModeForDriver } from '../lib/agentModes';
import type { ExternalHarnessConfig } from '../lib/types';

type Choice = { harness: string; model?: string | null; reasoningEffort?: string | null; approvalMode?: string | null };
type SavedDbState = {
  owner: string;
  overrideHarness: string | null;
  effectiveHarness: string;
  model: string | null;
  reasoningEffort: string | null;
  approvalMode: string;
};

// The active model selection stays sticky for the current app session across
// new chats, folder changes, and opening existing conversations, resetting to
// the configured default only on app restart (or explicit default change).
export function useAgentSelection(id: string | null, _owner: string, config: ExternalHarnessConfig | null, onError: (error: string) => void, projectDefault?: Choice) {
  const [sessionChoice, setSessionChoice] = useState<Choice | null>(null);
  const [savedDb, setSavedDb] = useState<SavedDbState>();
  const [failedRead, setFailedRead] = useState<string>();
  const [saving, setSaving] = useState(false);
  const revision = useRef(0);
  const needsRead = id && nativeAvailable && typeof api.getConversationHarness === 'function';
  useEffect(() => {
    const version = ++revision.current;
    if (!id || !needsRead) return;
    setFailedRead(undefined);
    void api.getConversationHarness(id).then(state => {
      if (revision.current !== version) return;
        const effectiveHarness = state.effectiveHarness ?? state.overrideHarness ?? config?.defaultHarness ?? 'lmcode';
        setSavedDb({
        owner: id,
        overrideHarness: state.overrideHarness ?? null,
        effectiveHarness,
        model: state.effectiveModel ?? null,
        reasoningEffort: state.effectiveReasoningEffort ?? null,
        approvalMode: state.effectiveApprovalMode || defaultApprovalModeForDriver(effectiveHarness),
      });
    }).catch(() => {
      if (revision.current === version) {
        setFailedRead(id);
      }
    });
    return () => { revision.current++; };
  }, [id, needsRead]);

  const choice = sessionChoice ?? projectDefault;
  const harness = choice?.harness ?? config?.defaultHarness ?? 'lmcode';
  const defaults = config?.connectors[harness];
  const options = {
    model: choice?.model || defaults?.model || null,
    reasoningEffort: choice?.reasoningEffort ?? (defaults?.reasoningEffort || null),
    approvalMode: choice?.approvalMode || defaults?.approvalMode || defaultApprovalModeForDriver(harness),
  };

  async function select(change: Choice) {
    if (!nativeAvailable) return;
    const choice = { ...(change.harness === harness ? options : {}), ...change };
    setSessionChoice(choice);
    if (!id) {
      return;
    }
    const version = ++revision.current;
    setSaving(true);
    try {
      const { harness: account, ...fields } = choice;
      const state = await api.setConversationHarness(id, account, fields);
      if (version === revision.current) {
        setSavedDb({
          owner: id,
          overrideHarness: state.overrideHarness ?? account,
          effectiveHarness: state.effectiveHarness,
          model: state.effectiveModel ?? null,
          reasoningEffort: state.effectiveReasoningEffort ?? null,
          approvalMode: state.effectiveApprovalMode || defaultApprovalModeForDriver(state.effectiveHarness),
        });
      }
    } catch (e) {
      if (version === revision.current && savedDb?.owner !== id) {
        setFailedRead(id);
      }
      onError(errorMessage(e));
      return false;
    } finally {
      setSaving(false);
    }
    return true;
  }

  return {
    harness, ...options, select,
    clearDraft: () => setSessionChoice(null),
    forNewChat: (model?: string) => harness === 'lmcode' ? { harness } : { harness, ...options, model: model ?? options.model },
    pending: saving || Boolean(needsRead && savedDb?.owner !== id && failedRead !== id),
    readFailed: false,
    async pin(conversationId: string, model?: string) {
      if (id !== conversationId) return;
      const targetModel = model ?? options.model ?? null;
      const targetEffort = options.reasoningEffort ?? null;
      const targetApproval = options.approvalMode ?? defaultApprovalModeForDriver(harness);
      const db = savedDb?.owner === conversationId ? savedDb : null;
      const matchesDb = Boolean(
        db &&
        db.effectiveHarness === harness &&
        (db.overrideHarness !== null || harness === 'lmcode') &&
        (db.model || null) === (targetModel || null) &&
        (db.reasoningEffort || null) === (targetEffort || null) &&
        db.approvalMode === targetApproval,
      );
      if (matchesDb) return;
      if (!db && harness === 'lmcode' && !sessionChoice && !targetModel) return;
      if (!await select({
        harness,
        model: targetModel,
        reasoningEffort: targetEffort,
        approvalMode: targetApproval,
      })) {
        throw new Error('Could not save the account for this thread.');
      }
    },
  };
}
