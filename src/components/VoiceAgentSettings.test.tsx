import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceAgentSettings } from './VoiceAgentSettings';
import type { VoiceAgentConfig, VoiceDiagnostics } from '../lib/types';

const mocks = vi.hoisted(() => ({
  getVoiceAgentConfig: vi.fn(),
  saveVoiceAgentConfig: vi.fn(),
  voiceAgentDiagnostics: vi.fn(),
  listAudioInputs: vi.fn(),
  testMicrophone: vi.fn(),
  resetVoiceConversation: vi.fn(),
  installVoiceShortcut: vi.fn(),
  voiceAgentSubmitText: vi.fn(),
  voiceAgentToggle: vi.fn(),
}));

vi.mock('../lib/api', () => ({
  nativeAvailable: true,
  errorMessage: (e: unknown) => (e instanceof Error ? e.message : String(e)),
  api: {
    getVoiceAgentConfig: mocks.getVoiceAgentConfig,
    saveVoiceAgentConfig: mocks.saveVoiceAgentConfig,
    voiceAgentDiagnostics: mocks.voiceAgentDiagnostics,
    listAudioInputs: mocks.listAudioInputs,
    testMicrophone: mocks.testMicrophone,
    resetVoiceConversation: mocks.resetVoiceConversation,
    installVoiceShortcut: mocks.installVoiceShortcut,
    voiceAgentSubmitText: mocks.voiceAgentSubmitText,
    voiceAgentToggle: mocks.voiceAgentToggle,
  },
}));

const baseConfig: VoiceAgentConfig = {
  enabled: true,
  keepRunningInBackground: true,
  hotkey: 'Meta+Shift+Space',
  microphone: '',
  speechLanguage: 'auto',
  removeFillerWords: true,
  sttBackend: 'auto',
  whisperExecutable: '',
  whisperModelPath: '',
  customSttCommand: '',
  sttProviderId: null,
  ttsBackend: 'auto',
  ttsVoice: '',
  ttsRate: 0,
  silenceTimeoutMs: 1800,
  maxRecordSeconds: 45,
  speakReplies: true,
  desktopNotifications: true,
  allowDesktopActions: true,
  voiceConversationId: null,
  customApps: [],
};

const baseDiagnostics: VoiceDiagnostics = {
  platform: 'linux',
  sessionType: 'wayland',
  desktopEnv: 'KDE',
  recorderTool: 'pw-record',
  sttReady: true,
  sttDetail: 'Auto -> Gemini Audio API',
  ttsTool: 'spd-say',
  notifyTool: 'notify-send',
  openerTool: 'xdg-open',
  socketPath: '/run/user/1000/locallm-voice.sock',
  shortcutTriggerCommand: '/home/user/.local/bin/locallm-voice-trigger',
  kdeShortcutSupported: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getVoiceAgentConfig.mockResolvedValue(baseConfig);
  mocks.saveVoiceAgentConfig.mockImplementation(async (cfg: VoiceAgentConfig) => cfg);
  mocks.voiceAgentDiagnostics.mockResolvedValue(baseDiagnostics);
  mocks.listAudioInputs.mockResolvedValue([
    { id: '', label: 'System default microphone', isDefault: true },
    { id: 'alsa_input.mic1', label: 'Ryzen HD Audio Controller Digital Microphone', isDefault: true },
  ]);
  mocks.testMicrophone.mockResolvedValue({
    ok: true,
    peakLevel: 0.42,
    avgLevel: 0.18,
    heardAudio: true,
    recorder: 'pw-record',
    message: 'Microphone is live via pw-record (peak 42%).',
  });
  mocks.resetVoiceConversation.mockResolvedValue(undefined);
  mocks.installVoiceShortcut.mockResolvedValue({
    ok: true,
    hotkey: 'Meta+Shift+Space',
    triggerScript: '/home/user/.local/bin/locallm-voice-trigger',
    desktopFile: '/home/user/.local/share/applications/locallm-voice-trigger.desktop',
    kdeRegistered: true,
    message: 'Registered Meta+Shift+Space in KDE Plasma shortcuts.',
  });
  mocks.voiceAgentSubmitText.mockResolvedValue({
    phase: 'idle',
    activeHarness: 'antigravity',
    audioLevel: 0,
    lastTranscript: 'open YouTube',
    lastReply: 'Opening YouTube.',
    lastAction: 'Opened YouTube',
    error: null,
    conversationId: null,
    updatedAt: 1,
  });
  mocks.voiceAgentToggle.mockResolvedValue({
    phase: 'listening',
    activeHarness: 'antigravity',
    audioLevel: 0.1,
    lastTranscript: '',
    lastReply: '',
    lastAction: null,
    error: null,
    conversationId: null,
    updatedAt: 2,
  });
});

describe('VoiceAgentSettings', () => {
  it('loads microphones, tests microphone input, toggles filler removal, and installs shortcut', async () => {
    render(<VoiceAgentSettings />);

    expect(await screen.findByText('pw-record')).toBeInTheDocument();
    expect(await screen.findByRole('option', { name: 'Ryzen HD Audio Controller Digital Microphone' })).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Microphone'), 'alsa_input.mic1');
    await waitFor(() => {
      expect(mocks.saveVoiceAgentConfig).toHaveBeenCalledWith(
        expect.objectContaining({ microphone: 'alsa_input.mic1' }),
      );
    });

    await userEvent.click(screen.getByRole('button', { name: 'Test mic' }));
    expect(await screen.findByText('Microphone is live via pw-record (peak 42%).')).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText('Transcription language'), 'en');
    await waitFor(() => {
      expect(mocks.saveVoiceAgentConfig).toHaveBeenCalledWith(
        expect.objectContaining({ speechLanguage: 'en' }),
      );
    });

    await userEvent.click(screen.getByLabelText('Remove filler words'));
    await waitFor(() => {
      expect(mocks.saveVoiceAgentConfig).toHaveBeenCalledWith(
        expect.objectContaining({ removeFillerWords: false }),
      );
    });

    await userEvent.click(screen.getByRole('button', { name: 'Install Desktop Shortcut' }));
    await waitFor(() => {
      expect(mocks.installVoiceShortcut).toHaveBeenCalledWith('Meta+Shift+Space');
    });
    expect(await screen.findByText('Registered Meta+Shift+Space in KDE Plasma shortcuts.')).toBeInTheDocument();
  });

  it('adds a custom app alias, resets voice thread, and simulates a spoken command', async () => {
    render(<VoiceAgentSettings />);
    await screen.findByText('pw-record');

    await userEvent.click(screen.getByText(/Custom app shortcuts/));
    await userEvent.type(screen.getByLabelText('Voice app alias name'), 'editor');
    await userEvent.type(screen.getByLabelText('Voice app alias target'), 'code');
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => {
      expect(mocks.saveVoiceAgentConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          customApps: [{ name: 'editor', target: 'code' }],
        }),
      );
    });

    await userEvent.click(screen.getByRole('button', { name: 'Reset thread' }));
    await waitFor(() => {
      expect(mocks.resetVoiceConversation).toHaveBeenCalledTimes(1);
    });

    await userEvent.type(screen.getByLabelText('Simulate voice command'), 'open YouTube');
    await userEvent.click(screen.getByRole('button', { name: 'Run' }));

    await waitFor(() => {
      expect(mocks.voiceAgentSubmitText).toHaveBeenCalledWith('open YouTube');
    });
    expect(await screen.findByText('Opened YouTube: Opening YouTube.')).toBeInTheDocument();
  });
});
