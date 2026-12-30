import { chromium, expect } from '@playwright/test';
import { chooseTools, closeSettings, openSettings, openTools, waitForApproval } from './smoke-tools.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
const page = browser.contexts()[0].pages().find(value => value.url().includes('1420'));
if (!page) throw new Error('Native LM Code webview is unavailable.');
page.setDefaultTimeout(15000);
const invoke = (command, args = {}) => page.evaluate(async ({ command, args }) => {
  const { invoke } = await import('/node_modules/@tauri-apps/api/core.js');
  return invoke(command, args);
}, { command, args });
const originalTools = await invoke('get_remembered_tools');
const report = { testedAt: new Date().toISOString(), scenarios: [] };
try {
  const settings = await openSettings(page, 'Plugins', 'Connectors');
  await settings.getByRole('searchbox', { name: 'Search connectors' }).fill('deepwiki');
  const connector = settings.locator('.catalog-list .catalog-item');
  if (await connector.getAttribute('open') === null) await connector.locator('summary').first().click();
  if (await connector.getByRole('button', { name: 'Connect', exact: true }).count()) {
    await connector.getByRole('button', { name: 'Connect', exact: true }).click();
    await expect(connector.getByRole('button', { name: 'Disconnect', exact: true })).toBeVisible({ timeout: 70000 });
  }
  await closeSettings(settings);
  // A single connector tool is chosen in saved data. New threads start with it.
  await invoke('save_remembered_tools', { tools: { sources: [], tools: [{ connectorId: 'deepwiki', toolName: 'read_wiki_structure' }], accessMode: 'ask' } });
  await page.reload();
  for (const decision of ['allow', 'deny', 'cancel']) {
    await page.getByRole('button', { name: 'New thread', exact: true }).click();
    await chooseTools(page);
    const tools = await openTools(page);
    await expect(tools.locator('.tools-summary')).toContainText('1 connector tool');
    await expect(tools.getByRole('button', { name: 'Remove deepwiki · read_wiki_structure', exact: true })).toBeVisible();
    await closeSettings(tools);
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Use the read_wiki_structure tool for the public repository tauri-apps/tauri. Call it exactly once, then briefly name one section from its result. If permission is denied, stop and say it was denied.');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    const { dialog, args } = await waitForApproval(page);
    await expect(dialog.getByText('read_wiki_structure', { exact: true })).toBeVisible();
    expect(args.repoName).toBe('tauri-apps/tauri');
    if (decision === 'cancel') {
      await page.evaluate(async () => { const { invoke } = await import('/node_modules/@tauri-apps/api/core.js'); await invoke('cancel_generation'); });
    } else {
      await dialog.getByRole('button', { name: decision === 'allow' ? 'Allow once' : 'Deny', exact: true }).click();
    }
    await expect(dialog).toHaveCount(0, { timeout: 20000 });
    await expect(page.getByRole('button', { name: 'Stop response' })).toHaveCount(0, { timeout: 180000 });
    await expect(page.getByRole('alert')).toHaveCount(0);
    const audits = await page.evaluate(async () => {
      const { invoke } = await import('/node_modules/@tauri-apps/api/core.js');
      const state = await invoke('bootstrap');
      const messages = await invoke('get_messages', { id: state.conversations[0].id });
      return messages.filter(message => message.role === 'tool').map(message => JSON.parse(message.content));
    });
    const answer = await page.locator('.message-assistant .markdown').innerText();
    if (decision === 'allow') { expect(audits[0].request.decision).toBe('allowed'); expect(audits[0].result.isError).not.toBe(true); expect(JSON.stringify(audits[0].result)).toContain('Overview'); expect(answer.length).toBeGreaterThan(10); }
    if (decision === 'deny') { expect(audits[0].request.decision).toBe('denied'); expect(audits[0].result.isError).toBe(true); expect(answer.toLowerCase()).toContain('denied'); }
    if (decision === 'cancel') { expect(audits.length).toBe(0); await expect(page.getByText('Response stopped', { exact: true })).toBeVisible(); }
    report.scenarios.push({ decision, args, answer, auditCount: audits.length });
  }
  mkdirSync('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/native-agent.png' });
  writeFileSync('test-results/agent-smoke.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await invoke('save_remembered_tools', { tools: originalTools }).catch(() => {});
  await browser.close();
}
