import { chromium, expect } from '@playwright/test';
import { closeSettings, openTools } from './smoke-tools.mjs';
import { writeFileSync } from 'node:fs';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
const page = browser.contexts()[0].pages().find(page => page.url().includes('1420'));
page.setDefaultTimeout(15000);
let chats = [];
const suffix = Date.now();
async function invoke(command, args = {}) {
  return page.evaluate(async ({ command, args }) => { const { invoke } = await import('/node_modules/@tauri-apps/api/core.js'); return invoke(command, args); }, { command, args });
}
const READ = { connectorId: 'deepwiki', toolName: 'read_wiki_structure' };
const ASK = { connectorId: 'deepwiki', toolName: 'ask_question' };
/** Reads the connector tools listed for the open thread in Settings. */
async function expectTools(shown, hidden) {
  const settings = await openTools(page);
  const row = tool => settings.getByRole('button', { name: `Remove ${tool.connectorId} · ${tool.toolName}`, exact: true });
  await expect(row(shown)).toBeVisible();
  await expect(row(hidden)).toHaveCount(0);
  return { settings, row };
}
const openThread = name => page.getByRole('button', { name: `Tool settings ${name} ${suffix}`, exact: true }).click();
const originalTools = await invoke('get_remembered_tools');
try {
  await invoke('connect_connector', { id: 'deepwiki' });
  // Start from a known default so the inheritance checks are deterministic.
  await invoke('save_remembered_tools', { tools: { sources: [], tools: [], accessMode: 'ask' } });
  for (const [name, tool] of [['A', READ], ['B', ASK]]) {
    const chat = await invoke('create_conversation'); chats.push(chat);
    await invoke('rename_conversation', { id: chat.id, title: `Tool settings ${name} ${suffix}` });
    await invoke('save_conversation_tools', { id: chat.id, tools: { sources: [], tools: [tool], accessMode: 'ask' } });
  }
  await page.reload();
  await openThread('A');
  await closeSettings((await expectTools(READ, ASK)).settings);
  await openThread('B');
  const { settings } = await expectTools(ASK, READ);
  // A change in Settings is saved for this thread and for new ones, not for A.
  await settings.getByRole('radiogroup', { name: 'Permission mode', exact: true }).getByRole('radio', { name: 'Auto-approve reads', exact: true }).click();
  await expect.poll(() => invoke('get_conversation_tools', { id: chats[1].id })).toEqual({ accessMode: 'autoApprove', sources: [], tools: [ASK] });
  await expect.poll(() => invoke('get_remembered_tools')).toEqual({ accessMode: 'autoApprove', sources: [], tools: [ASK] });
  expect(await invoke('get_conversation_tools', { id: chats[0].id })).toEqual({ accessMode: 'ask', sources: [], tools: [READ] });
  await closeSettings(settings);
  await page.reload();
  await openThread('A');
  await closeSettings((await expectTools(READ, ASK)).settings);
  // Merely opening an older conversation must not overwrite the future-chat default.
  expect(await invoke('get_remembered_tools')).toEqual({ accessMode: 'autoApprove', sources: [], tools: [ASK] });
  await page.getByRole('button', { name: 'New thread', exact: true }).click();
  const fresh = await expectTools(ASK, READ);
  // An explicitly empty selection is valid and persists for future chats.
  await fresh.row(ASK).click();
  await expect.poll(async () => (await invoke('get_remembered_tools')).tools).toEqual([]);
  await closeSettings(fresh.settings);
  const report = { testedAt: new Date().toISOString(), isolation: true, reload: true, newChatInheritsRemembered: true, openDoesNotOverwriteRemembered: true, explicitClearPersists: true };
  writeFileSync('test-results/conversation-tools-smoke.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  for (const chat of chats) await invoke('delete_conversation', { id: chat.id });
  await invoke('save_remembered_tools', { tools: originalTools });
  await page.reload();
  await browser.close();
}
