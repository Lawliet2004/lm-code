// Shared Work Mode state hook synchronized across Settings, Knowledge Work
// section, and mounted conversations (with localStorage mirror for preview/tests).

import { useCallback, useEffect, useState } from 'react';
import { api, nativeAvailable } from '../../lib/api';
import type { KnowledgeDomainProfile, WorkMode, WorkModeSettings } from '../../lib/types';

export const WORK_MODE_CHANGED_EVENT = 'locallm:work-mode-changed';
const STORAGE_KEY = 'locallm:work-mode';

const DEFAULT_SETTINGS: WorkModeSettings = {
  defaultMode: 'software_engineering',
  defaultProfile: 'general',
  overrideMode: null,
  overrideProfile: null,
  effectiveMode: 'software_engineering',
  effectiveProfile: 'general',
};

function readLocalFallback(): WorkModeSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WorkModeSettings>;
      const mode: WorkMode =
        parsed.defaultMode === 'knowledge_work' ? 'knowledge_work' : 'software_engineering';
      const profile: KnowledgeDomainProfile = parsed.defaultProfile ?? 'general';
      return {
        defaultMode: mode,
        defaultProfile: profile,
        overrideMode: null,
        overrideProfile: null,
        effectiveMode: mode,
        effectiveProfile: profile,
      };
    }
  } catch {
    /* ignore */
  }
  return DEFAULT_SETTINGS;
}

export async function updateWorkMode(
  conversationId: string | null,
  mode: WorkMode | null,
  profile: KnowledgeDomainProfile | null = null,
): Promise<WorkModeSettings> {
  let result: WorkModeSettings;
  if (nativeAvailable && api.setWorkMode) {
    result = await api.setWorkMode(conversationId, mode, profile);
  } else {
    const cur = readLocalFallback();
    const nextMode = mode ?? cur.defaultMode;
    const nextProfile = profile ?? cur.defaultProfile;
    result = {
      defaultMode: nextMode,
      defaultProfile: nextProfile,
      overrideMode: conversationId ? nextMode : null,
      overrideProfile: conversationId ? nextProfile : null,
      effectiveMode: nextMode,
      effectiveProfile: nextProfile,
    };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(result));
    } catch {
      /* ignore */
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(WORK_MODE_CHANGED_EVENT, { detail: result }));
  }
  return result;
}

export function useWorkMode(conversationId: string | null = null) {
  const [settings, setSettings] = useState<WorkModeSettings>(() => readLocalFallback());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    if (!nativeAvailable || !api.getWorkMode) {
      setSettings(readLocalFallback());
      return;
    }
    try {
      const next = await api.getWorkMode(conversationId);
      if (next) setSettings(next);
    } catch {
      /* Keep current state */
    }
  }, [conversationId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  useEffect(() => {
    const onChanged = () => void reload();
    window.addEventListener(WORK_MODE_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(WORK_MODE_CHANGED_EVENT, onChanged);
  }, [reload]);

  const setMode = useCallback(
    async (mode: WorkMode, profile?: KnowledgeDomainProfile, scope: 'global' | 'conversation' = settings.overrideMode ? 'conversation' : 'global') => {
      setSaving(true);
      setError('');
      try {
        const next = await updateWorkMode(
          scope === 'conversation' ? conversationId : null,
          mode,
          profile ?? null,
        );
        setSettings(next);
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not update work mode.');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [conversationId, settings.overrideMode],
  );

  const setProfile = useCallback(
    async (profile: KnowledgeDomainProfile, scope: 'global' | 'conversation' = settings.overrideMode ? 'conversation' : 'global') => {
      setSaving(true);
      setError('');
      try {
        const next = await updateWorkMode(
          scope === 'conversation' ? conversationId : null,
          settings.effectiveMode,
          profile,
        );
        setSettings(next);
        return true;
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not update domain profile.');
        return false;
      } finally {
        setSaving(false);
      }
    },
    [conversationId, settings.effectiveMode, settings.overrideMode],
  );

  return { settings, saving, error, setMode, setProfile, reload };
}
