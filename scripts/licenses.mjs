#!/usr/bin/env node
// Lists the packages the installed app contains, with their licenses, for Settings → About.
// Run it after changing dependencies: node scripts/licenses.mjs [--check]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'src/licenses.json');
const found = new Map();
const add = (name, version, license) => found.set(`${name}@${version}`, [name, version, (typeof license === 'string' && license.trim()) || 'See its source']);

const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
for (const [path, entry] of Object.entries(lock.packages)) {
  if (!path || entry.dev || entry.link || entry.optional && !existsSync(join(root, path))) continue;
  const file = join(root, path, 'package.json');
  const own = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  add(entry.name ?? path.split('node_modules/').pop(), entry.version, entry.license ?? own.license?.type ?? own.license);
}

const metadata = JSON.parse(execFileSync('cargo', ['metadata', '--format-version', '1', '--locked'], { cwd: join(root, 'src-tauri'), maxBuffer: 1 << 28, encoding: 'utf8' }));
const crates = new Map(metadata.packages.map(item => [item.id, item]));
const nodes = new Map(metadata.resolve.nodes.map(node => [node.id, node]));
const open = [metadata.resolve.root], seen = new Set(open);
while (open.length) {
  for (const dependency of nodes.get(open.pop())?.deps ?? []) {
    // Tools that only build or test the app are not part of it.
    if (!dependency.dep_kinds.some(kind => kind.kind === null) || seen.has(dependency.pkg)) continue;
    seen.add(dependency.pkg);
    open.push(dependency.pkg);
    const item = crates.get(dependency.pkg);
    if (item.source) add(item.name, item.version, item.license);
  }
}
const list = [...found.values()].sort((a, b) => a[0].localeCompare(b[0], 'en') || a[1].localeCompare(b[1], 'en', { numeric: true }));
const text = `[\n${list.map(item => JSON.stringify(item)).join(',\n')}\n]\n`;
if (process.argv.includes('--check')) {
  if (!existsSync(target) || readFileSync(target, 'utf8') !== text) { console.error('src/licenses.json is out of date. Run node scripts/licenses.mjs.'); process.exit(1); }
} else {
  writeFileSync(target, text);
  console.log(`${list.length} packages`);
}
