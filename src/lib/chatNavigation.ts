import { api } from './api';
import { initialTranscript } from '../hooks/useTranscriptPages';

export function automaticPromptTitle(prompt: string): string {
  return Array.from(prompt.trim()).slice(0, 64).join('');
}

export function loadConversation(id: string, hit?: string) {
  return Promise.all([
    initialTranscript(id, hit),
    api.conversationTools(id),
    api.getPreset ? api.getPreset(id).catch(() => null) : Promise.resolve(null),
  ]);
}
