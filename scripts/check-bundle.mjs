import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = process.argv[2] ?? 'dist';
const manifest = JSON.parse(readFileSync(join(root, '.vite/manifest.json'), 'utf8'));
const seen = new Set();
function visit(key) {
  if (seen.has(key)) return;
  seen.add(key);
  for (const dependency of manifest[key].imports ?? []) visit(dependency);
}
visit('index.html');
visit('src/App.tsx');
const files = new Set([...seen].map(key => manifest[key].file));
const bytes = [...files].reduce((sum, file) => sum + statSync(join(root, file)).size, 0);
console.log(`Main window static JavaScript: ${bytes} bytes`);
if (bytes > 900_000 || [...files].some(file => /\/(katex|echartsRuntime|TerminalPanel|ConversationTurn|MarkdownView|ToolApprovalCard|highlight)-/.test(file))) {
  throw new Error('Main window exceeds the startup budget or preloads an optional renderer.');
}

const optional = [...new Set(Object.values(manifest).map(entry => entry.file))]
  .filter(file => file.endsWith('.js') && !files.has(file))
  .map(file => ({ file, bytes: statSync(join(root, file)).size }))
  .sort((a,b) => b.bytes - a.bytes);
console.log('Largest optional JavaScript chunks');
console.table(optional.slice(0, 10));
