// Shared steps for the native smoke scripts. Tools, permissions and connectors
// are chosen in Settings, so every script opens them the same way here.
import { expect } from '@playwright/test';

const SOURCES = ['Workspace files', 'Local code'];

/** Opens one settings page. `tab` names a page that is shown as a tab of it. */
export async function openSettings(page, entry, tab) {
  await page.getByRole('button', { name: 'Open settings', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('button', { name: `Settings: ${entry}`, exact: true }).click();
  if (tab) await settings.locator('.settings-tabs').getByRole('button', { name: tab, exact: true }).click();
  return settings;
}

export async function closeSettings(settings) {
  await settings.getByRole('button', { name: 'Close settings', exact: true }).click();
  await expect(settings).toHaveCount(0);
}

/** The tools page of the open thread, once its choices have loaded. */
export async function openTools(page) {
  const settings = await openSettings(page, 'Tools & permissions');
  await expect(settings.locator('.tools-summary')).not.toContainText(/Loading|Saving/);
  return settings;
}

/** Leaves exactly `sources` selected and sets the permission mode. A switch
 * only moves after its choice is saved, so each one is waited for. */
export async function chooseTools(page, { sources = [], mode = 'ask' } = {}) {
  const settings = await openTools(page);
  for (const name of SOURCES) {
    const box = settings.getByRole('checkbox', { name, exact: true });
    const wanted = sources.includes(name);
    if (await box.isChecked() !== wanted) {
      // The saved folder loads after the page. Until then the switches are off.
      await expect(box).toBeEnabled({ timeout: 30000 });
      await box.click();
    }
    await expect(box).toBeChecked({ checked: wanted });
  }
  const permission = settings.getByRole('combobox', { name: 'Permission mode' });
  if (await permission.inputValue() !== mode) await permission.selectOption(mode);
  await expect(permission).toHaveValue(mode);
  await closeSettings(settings);
}

export async function startThread(page, tools) {
  await page.getByRole('button', { name: 'New thread', exact: true }).click();
  await chooseTools(page, tools);
}

/** The open tool approval and the arguments it asks about. */
export async function waitForApproval(page, timeout = 180000) {
  const dialog = page.locator('.tool-approval');
  await expect(dialog).toBeVisible({ timeout });
  return { dialog, args: JSON.parse(await dialog.locator('.approval-arguments').textContent()) };
}
