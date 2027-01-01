import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import type { Page } from '../components/Sidebar';
import { api, nativeAvailable } from '../lib/api';
import { normalizeBootstrap } from '../lib/bootstrap';
import { windowThread } from '../lib/threadWindow';
import type { Bootstrap, Message, VoiceStateSnapshot, WorkspaceIndex } from '../lib/types';

interface AppEventActions {
  activeId: () => string | null;
  setData: (data: Bootstrap) => void;
  setWorkspaceIndex: (index: WorkspaceIndex) => void;
  setMessages: Dispatch<SetStateAction<Message[]>>;
  setError: (message: string) => void;
  navigate: (page: Page) => void;
  openThread: (id: string, messageId?: string) => void;
  /** Scrolls this thread window to one of its messages. */
  revealMessage: (messageId: string) => void;
  updateReady: (version: string) => void;
  restoreAttachments: (id: string, edited: { conversationId: string; messageId: string }) => void;
}

/** Follows what the backend and the other windows report: voice, scheduled
 * tasks and requests to show a thread. Returns the state of the voice agent. */
export function useAppEvents(actions: AppEventActions) {
  const [voiceState, setVoiceState] = useState<VoiceStateSnapshot | null>(null);
  const latest = useRef(actions);
  latest.current = actions;

  useEffect(() => {
    if (!nativeAvailable) return;
    let disposed = false;
    const cleanups: Array<() => void> = [];

    if (typeof api.voiceAgentGetState === 'function') {
      void api.voiceAgentGetState()
        .then(state => { if (!disposed) setVoiceState(state); })
        .catch(() => {});
    }
    if (typeof api.onVoiceState === 'function') {
      void api.onVoiceState(next => { if (!disposed) setVoiceState(next); })
        .then(stop => { if (disposed) stop(); else cleanups.push(stop); })
        .catch(() => {});
    }
    if (api.onScheduler) {
      let revision=0;
      const refresh = ()=>{
        const request=++revision;
        void Promise.all([api.bootstrap(),api.workspaceIndex()]).then(([next,index])=>{
          if (!disposed && revision===request){latest.current.setData(normalizeBootstrap(next));latest.current.setWorkspaceIndex(index);}
        }).catch(()=>{});
      };
      void api.onScheduler(refresh,e=>{if(!disposed)latest.current.setError(e);}).then(stop=>{if(disposed)stop();else cleanups.push(stop);}).catch(()=>{});
      // A paired device can start threads too.
      if (api.onThreadsChanged) void api.onThreadsChanged(refresh).then(stop=>{if(disposed)stop();else cleanups.push(stop);}).catch(()=>{});
      // The daily tidying may have moved threads to Trash.
      if (api.onMaintenanceDone) void api.onMaintenanceDone(refresh).then(stop=>{if(disposed)stop();else cleanups.push(stop);}).catch(()=>{});
    }
    if (api.onUpdateAvailable) void api.onUpdateAvailable(view => { if (!disposed && view.update) latest.current.updateReady(view.update.version); })
      .then(stop => { if (disposed) stop(); else cleanups.push(stop); }).catch(() => {});
    if (typeof api.onVoiceAgentUpdated === 'function') {
      void api.onVoiceAgentUpdated(update => {
        if (disposed) return;
        if (typeof api.bootstrap === 'function') {
          void api.bootstrap()
            .then(next => { if (!disposed) latest.current.setData(normalizeBootstrap(next)); })
            .catch(() => {});
        }
        if (typeof api.workspaceIndex === 'function') {
          void api.workspaceIndex()
            .then(idx => { if (!disposed) latest.current.setWorkspaceIndex(idx); })
            .catch(() => {});
        }
        if (update.conversationId && latest.current.activeId() === update.conversationId && typeof api.messages === 'function') {
          void api.messages(update.conversationId)
            .then(saved => {
              if (!disposed && latest.current.activeId() === update.conversationId) {
                latest.current.setMessages(saved);
              }
            })
            .catch(() => {});
        }
      })
        .then(stop => { if (disposed) stop(); else cleanups.push(stop); })
        .catch(() => {});
    }
    if (!windowThread && api.onMainNavigate) {
      void api.onMainNavigate(({ conversationId, messageId, page: target, edited }) => {
        if (disposed) return;
        if (conversationId) latest.current.openThread(conversationId, messageId ?? undefined);
        if (conversationId && edited) latest.current.restoreAttachments(conversationId, edited);
        else if (target) latest.current.navigate(target as Page);
      }).then(stop => { if (disposed) stop(); else cleanups.push(stop); }).catch(() => {});
    }
    if (windowThread && api.onRevealMessage) {
      void api.onRevealMessage(messageId => { if (!disposed) latest.current.revealMessage(messageId); })
        .then(stop => { if (disposed) stop(); else cleanups.push(stop); }).catch(() => {});
    }
    if (!windowThread && typeof api.onOpenConversation === 'function') {
      void api.onOpenConversation(conversationId => {
        if (disposed) return;
        latest.current.openThread(conversationId);
      })
        .then(stop => { if (disposed) stop(); else cleanups.push(stop); })
        .catch(() => {});
    }
    if (!windowThread && typeof api.onOpenSettings === 'function') {
      void api.onOpenSettings(targetPage => {
        if (!disposed && targetPage === 'voice-agent') {
          latest.current.navigate('voice-agent');
        }
      })
        .then(stop => { if (disposed) stop(); else cleanups.push(stop); })
        .catch(() => {});
    }

    return () => {
      disposed = true;
      for (const stop of cleanups) stop();
    };
  }, [nativeAvailable]);

  return voiceState;
}
