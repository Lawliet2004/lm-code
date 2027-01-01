import { useMemo } from 'react';
import { DEFAULT_DIFF_SETTINGS, updateDiffSettings, useDiffSettings, type DiffSettings as Values } from '../lib/diffSettings';
import { SettingsPage, SettingsRow, SettingsSection } from '../settings/ui';
import { DiffLines } from './DiffView';
import { Choice, Switch } from './ui/Fields';
import { Select } from './ui/Select';
import './DiffSettings.css';

const LAYOUT = [
  { value: 'auto', label: 'Fits the width', hint: 'Side by side where there is room' },
  { value: 'unified', label: 'One column', hint: 'Removed lines above added ones' },
  { value: 'split', label: 'Side by side', hint: 'Before on the left, after on the right' },
] as const;
const FILES = [
  { value: 'few', label: 'Open while there are few', hint: 'Up to 8 files' },
  { value: 'open', label: 'All open' },
  { value: 'folded', label: 'All folded' },
] as const;
const COLORS = [{ value: 'green', label: 'Green and red' }, { value: 'blue', label: 'Blue and orange' }] as const;
/** Every setting on this page changes something in here. */
const SAMPLE = `diff --git a/src/cart.ts b/src/cart.ts
--- a/src/cart.ts
+++ b/src/cart.ts
@@ -8,9 +8,11 @@
 export function total(items: Item[]): number {
-  return items.reduce((sum, item) => sum + round(item.price * item.count), 0);
+  const exact = items.reduce((sum, item) => sum + item.price * item.count, 0);
+  // Rounding every line loses a cent now and then, so only the total is rounded.
+  return round(exact);
 }
 
 export function isEmpty(items: Item[]) {
-  if (items.length === 0) return true;
+    if (items.length === 0) return true;
   return items.every(item => item.count === 0);
 }
`;

export function DiffSettings() {
  const settings = useDiffSettings();
  const reset = <K extends keyof Values>(key: K) => (settings[key] !== DEFAULT_DIFF_SETTINGS[key] ? () => updateDiffSettings({ [key]: DEFAULT_DIFF_SETTINGS[key] }) : undefined);
  const sample = useMemo(() => SAMPLE, []);
  return <SettingsPage title="Diffs" description="How changes to files are shown: in the changes panel, in pull requests and in threads.">
    <SettingsSection title="Preview"><div className="diff-sample"><DiffLines titled diff={sample} path="src/cart.ts" /></div></SettingsSection>
    <SettingsSection title="Look">
      <SettingsRow title="Layout" description="You can still switch a single diff." onReset={reset('layout')}
        control={id => <Select id={id} label="Layout" value={settings.layout} options={LAYOUT} onChange={layout => updateDiffSettings({ layout })} />} />
      <SettingsRow title="Colors" description="Blue and orange are easier to tell apart for many people with color blindness." onReset={reset('colors')}
        control={<Choice label="Colors" value={settings.colors} options={COLORS} onChange={colors => updateDiffSettings({ colors })} />} />
      <SettingsRow title="Wrap long lines" description="Off scrolls sideways instead." onReset={reset('wrap')}
        control={id => <Switch id={id} label="Wrap long lines" checked={settings.wrap} onChange={wrap => updateDiffSettings({ wrap })} />} />
    </SettingsSection>
    <SettingsSection title="Content">
      <SettingsRow title="Hide changes in spaces" description="Leaves out lines that only changed their indentation or spacing. Counts still include them." onReset={reset('hideSpaces')}
        control={id => <Switch id={id} label="Hide changes in spaces" checked={settings.hideSpaces} onChange={hideSpaces => updateDiffSettings({ hideSpaces })} />} />
      <SettingsRow title="Files in a list" description="Files you marked as viewed stay folded until they change again." onReset={reset('files')}
        control={id => <Select id={id} label="Files in a list" value={settings.files} options={FILES} onChange={files => updateDiffSettings({ files })} />} />
    </SettingsSection>
  </SettingsPage>;
}
