import type { Bootstrap } from './types';

export const initialData: Bootstrap = {
  conversations: [],
  preferences: { runtimePath: '', modelPath: '', projectorPath: '', temperature: 1, topP: 0.95, maxTokens: 2048, generativeUi: false, systemPrompt: 'You are LM Code, a coding assistant. Be clear and accurate. If you do not know something, say so.' },
  rememberedTools: { sources: [], tools: [] },
  providers: [], preferredModel: { providerId: null, modelId: '' },
};

export function normalizeBootstrap(value: Bootstrap): Bootstrap {
  return { ...value, providers: value.providers ?? [], preferredModel: value.preferredModel ?? { providerId: null, modelId: '' }, rememberedTools: value.rememberedTools ?? { sources: [], tools: [] } };
}

export function restoreRememberedSources(sources: string[], hasWorkspace: boolean) {
  return hasWorkspace ? [...sources] : sources.filter(source => source !== '__workspace' && source !== '__execution');
}

export function sourcesForNewConversation(sources: string[], hasWorkspace: boolean) {
  return hasWorkspace ? [...new Set([...sources, '__workspace', '__execution'])] : sources.filter(source => source !== '__workspace' && source !== '__execution');
}
