import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory() ? files(join(folder, entry.name)) : [join(folder, entry.name)]);

/** Built from the message's role, so the source never spells them out. */
const BUILT = ['message-assistant', 'message-user'];

/** The scripts need the native app, so nothing else notices when the markup
 * they look for is gone. */
it('smoke scripts only look for classes the app still renders', () => {
  const rendered = files('src').filter(path => path.endsWith('.tsx') && !path.includes('.test.')).map(path => readFileSync(path, 'utf8')).join('\n');
  const missing = readdirSync('scripts').filter(name => /^smoke-|-smoke\.mjs$/.test(name)).flatMap(name =>
    [...readFileSync(join('scripts', name), 'utf8').matchAll(/locator\(\s*(['"`])(.*?)\1/g)]
      .flatMap(([, , selector]) => [...selector.replace(/\[[^\]]*\]/g, '').matchAll(/\.([a-z][\w-]*)/g)].map(match => match[1]))
      .filter(className => !BUILT.includes(className) && !new RegExp(`(?<![\\w-])${className}(?![\\w-])`).test(rendered))
      .map(className => `${name}: .${className}`));
  expect([...new Set(missing)]).toEqual([]);
});
