# Live voice in LM Code

The waveform beside the composer opens a voice strip **in the current chat**. The separate microphone button still belongs to the background Voice Agent.

1. Choose a project and a connected account.
2. Click the waveform.
3. For ChatGPT, choose a voice and click **Start call**. For Antigravity, click **Open voice**, finish any first-run prompts in the embedded console, then press **F6**.
4. Speak naturally. Interrupt a reply by talking, or steer the task with a follow-up.
5. End the call with the red phone button.

## Connected accounts

**ChatGPT** uses the connected Codex account. The agent resumes the same Codex thread as text chat, in the project's working directory. The conversation's approval policy applies, including plan mode. Check requests above the composer before approving. The square button interrupts the current coding turn without ending voice. Ending a call also interrupts any running voice turn. Finished transcripts and coding replies appear in chat. The caption line shows live speech, current activity or a public reply. Expand the captions to review the call.

Voice uses Codex realtime v3 and WebRTC. If the webview cannot negotiate a connection, LM Code can handle WebRTC in Rust. On Linux, select **Use system microphone (PipeWire)** before calling for direct capture with `pw-record`. Headphones help prevent echo on this path. The final WebSocket fallback can require API-key authentication even when WebRTC works with a ChatGPT login.

**Antigravity** uses the same CLI profile and conversation ID as the chat's ACP session. The [interactive CLI](https://antigravity.google/docs/voice-mode/?tab=cli) owns microphone access, audio, task controls, and permissions. **F6** starts voice or toggles mute during a call. **Esc** ends the spoken exchange in the console. The terminal button collapses or expands the console without terminating it. Type in the console to steer a running task. End the call with the phone button to close the CLI and import new messages from ACP history. Only messages the CLI saved and exposed to ACP can be imported. No separate Gemini API key is used for Antigravity.

Switching connected accounts at call start changes the chat's selected account. Each account keeps its own native session ID. The app does not copy another provider's private session history into it. Open voice before giving the agent a coding task. A text turn already running in another process must finish or be interrupted first.

**Gemini Live** is an optional independent audio conversation using the Gemini provider key, `GEMINI_API_KEY` or `GOOGLE_API_KEY`. It does not control the coding agent.

## Verification

- Run `npx vitest run src/components/LiveVoice.test.tsx src/components/TerminalPanel.test.tsx` to check the inline UI, transport fallback, scoped approvals, terminal attachment and cleanup.
- Run `cd src-tauri && cargo test --lib live_voice` for protocol, session, interruption and transcript tests.
- The ignored test `live_voice::rtc::connected_voice_interrupt` uses the signed-in ChatGPT account. Set `LM_VOICE_TEST_PCM` to a 24 kHz mono PCM16LE synthetic spoken coding request, optionally set `LM_VOICE_TEST_CODEX` to a specific Codex executable, and run `cargo test --lib live_voice::rtc::connected_voice_interrupt -- --ignored` from `src-tauri`. The test checks returned audio, a final transcript and a confirmed coding interruption in a temporary read-only workspace. It uses no physical microphone.
