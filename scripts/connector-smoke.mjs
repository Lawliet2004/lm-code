import { chromium, expect } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { openSettings } from './smoke-tools.mjs';

// Run against a debug Tauri process with WebView2 CDP enabled on port 9223.
const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
const page = browser.contexts()[0].pages().find(value => value.url().includes('1420'));
if (!page) throw new Error('Native LM Code webview is unavailable.');
page.setDefaultTimeout(15000);
try {
  await openSettings(page, 'Plugins', 'Connectors');
  await page.getByRole('searchbox', { name: 'Search connectors' }).fill('deepwiki');
  const item = page.locator('.catalog > li');
  await expect(item).toHaveCount(1);
  if (await item.getByRole('button', { name: 'Connect DeepWiki', exact: true }).count()) await item.getByRole('button', { name: 'Connect DeepWiki', exact: true }).click();
  await expect(item.locator('.catalog-state')).toContainText('tools', { timeout: 70000 });
  await item.locator('.catalog-copy').click();
  const toolNames = await item.locator('.catalog-parts summary code').allTextContents();
  expect(toolNames).toContain('ask_question');
  expect(toolNames).toContain('read_wiki_structure');
  await expect(page.getByRole('alert')).toHaveCount(0);
  mkdirSync('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/native-connectors.png' });
  await item.getByRole('button', { name: 'Actions for DeepWiki', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();
  await expect(item.getByRole('button', { name: 'Connect DeepWiki', exact: true })).toBeVisible();
  const report = { testedAt: new Date().toISOString(), service: 'https://mcp.deepwiki.com/mcp', toolNames, disconnect: 'verified' };
  writeFileSync('test-results/connector-smoke.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally { await browser.close(); }
