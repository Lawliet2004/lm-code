import { chromium, expect } from '@playwright/test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSettings } from './smoke-tools.mjs';
const directory = mkdtempSync(join(tmpdir(), 'lmcode-mcp-smoke-'));
const name = `Local fixture ${Date.now()}`;
const script = join(directory, 'server.cjs');
writeFileSync(script, `
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const r = JSON.parse(line); if (r.id === undefined) return;
  const result = r.method === 'initialize'
  ? {protocolVersion:r.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}}
  : {tools:[{name:'fixture_echo',description:'Return fixture text',inputSchema:{type:'object'}}]};
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:r.id,result})+'\\n');
});`);
const browser = await chromium.connectOverCDP('http://127.0.0.1:9223');
let page;
let id;
const invoke = (command, args = {}) => page.evaluate(async ({command,args}) => {
  const {invoke} = await import('/node_modules/@tauri-apps/api/core.js');
  return invoke(command,args);
}, {command,args});
try {
  await expect.poll(() => { page = browser.contexts()[0].pages().find(value => value.url().includes('1420')); return Boolean(page); }).toBe(true);
  await openSettings(page, 'Plugins', 'Connectors');
  await page.getByRole('button', {name:'Add local server',exact:true}).click();
  await page.getByLabel('Name', {exact:true}).fill(name);
  await page.getByLabel('Executable path', {exact:true}).fill(process.execPath);
  await page.getByLabel('Working directory', {exact:true}).fill(directory);
  await page.getByRole('button', {name:'Add argument',exact:true}).click();
  await page.getByLabel('Argument 1', {exact:true}).fill(script);
  await page.getByRole('button', {name:'Add variable',exact:true}).click();
  await page.getByLabel('Environment name 1', {exact:true}).fill('FIXTURE_KEY');
  await page.getByLabel('Environment value 1', {exact:true}).fill('test-value');
  await expect(page.getByLabel('Environment value 1', {exact:true})).toHaveAttribute('type', 'password');
  await page.getByRole('button', {name:'Show environment value 1',exact:true}).click();
  await expect(page.getByLabel('Environment value 1', {exact:true})).toHaveAttribute('type', 'text');
  await page.getByRole('button', {name:'Save local server',exact:true}).click();
  const saved = (await invoke('list_connectors')).find(item => item.description === name);
  expect(saved.connected).toBe(false); id = saved.id;
  // The form closes when it is saved.
  await expect(page.getByLabel('Name', {exact:true})).toHaveCount(0);
  const card = page.locator('.catalog > li').filter({has:page.locator('strong', {hasText:name})});
  const act = async (row, label, action) => { await row.getByRole('button', {name:`Actions for ${label}`,exact:true}).click(); await page.getByRole('menuitem', {name:action,exact:true}).click(); };
  await card.getByRole('button', {name:`Connect ${name}`,exact:true}).click();
  await expect(card.getByText('1 tool', {exact:true})).toBeVisible();
  expect((await invoke('list_connectors')).find(item => item.id === id).tools[0].name).toBe('fixture_echo');
  await page.screenshot({path:'test-results/local-connector-smoke.png',fullPage:true});
  await act(card, name, 'Disconnect');
  await expect(card.getByRole('button', {name:`Connect ${name}`,exact:true})).toBeVisible();
  await act(card, name, 'Edit');
  await expect(page.getByLabel('Name', {exact:true})).toHaveValue(name);
  await expect(page.getByLabel('Argument 1', {exact:true})).toHaveValue(script);
  await expect(page.getByLabel('Environment name 1', {exact:true})).toHaveValue('FIXTURE_KEY');
  await expect(page.getByLabel('Environment value 1', {exact:true})).toHaveValue('test-value');
  await page.getByLabel('Name', {exact:true}).fill('Unsaved change');
  await page.getByRole('button', {name:'Remove environment variable 1',exact:true}).click();
  await page.getByRole('button', {name:'Cancel editing',exact:true}).click();
  const afterCancel = await invoke('read_local_connector', {id});
  expect(afterCancel.name).toBe(name);
  expect(afterCancel.environment).toEqual({FIXTURE_KEY:'test-value'});
  await act(card, name, 'Edit');
  await page.getByLabel('Name', {exact:true}).fill(`${name} renamed`);
  await page.getByRole('button', {name:'Save local server',exact:true}).click();
  await expect.poll(async () => (await invoke('list_connectors')).find(item => item.id === id)?.description).toBe(`${name} renamed`);
  const edited = await invoke('read_local_connector', {id});
  expect(edited.arguments).toEqual([script]);
  expect(edited.environment).toEqual({FIXTURE_KEY:'test-value'});
  expect(edited.executable).toBe(process.execPath);
  expect(edited.workingDirectory).toBe(directory);
  await expect(page.getByLabel('Name', {exact:true})).toHaveCount(0);
  const renamed = page.locator('.catalog > li').filter({has:page.locator('strong', {hasText:`${name} renamed`})});
  await renamed.getByRole('button', {name:`Connect ${name} renamed`,exact:true}).click();
  await expect(renamed.getByText('1 tool', {exact:true})).toBeVisible();
  await act(renamed, `${name} renamed`, 'Disconnect');
  await act(renamed, `${name} renamed`, 'Remove');
  await renamed.getByRole('button', {name:'Remove server',exact:true}).click();
  await renamed.getByRole('button', {name:'Confirm remove',exact:true}).click();
  await expect(renamed).toHaveCount(0);
  expect((await invoke('list_local_connectors')).some(item => item.id === id)).toBe(false);
  writeFileSync('test-results/local-connector-smoke.json', JSON.stringify({testedAt:new Date().toISOString(),savedWithoutLaunching:true,discoveredTool:'fixture_echo',cancelPreservedConfiguration:true,editedSameId:true,connectionSettingsPreserved:true,reconnectedAfterEdit:true,disconnectedAndRemoved:true,structuredControls:true,secretHiddenByDefault:true},null,2));
} finally {
  if (page) {
    // Recover only this fixture if an assertion failed before its ID was read.
    id ??= (await invoke('list_connectors')).find(item => item.description === name)?.id;
    if (id && (await invoke('list_local_connectors')).some(item => item.id === id)) {
      await invoke('disconnect_connector', {id,forget:false});
      await invoke('remove_local_connector', {id});
    }
  }
  await browser.close();
  rmSync(directory,{recursive:true,force:true});
}
