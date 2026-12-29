import { api } from './api';

export interface RepositoryAction { name: string; command: string; source: string }

const NAME = /^[\w:.-]+$/;

/** Read actions a repository offers. Nothing here runs or is saved. */
export async function readRepositoryActions(root: string): Promise<RepositoryAction[]> {
  const { entries } = await api.workspaceInspect('.', true, root);
  const names = new Set((entries ?? []).map(entry => entry.name));
  async function json(path: string): Promise<Record<string, unknown> | null> {
    const file = await api.workspaceInspect(path, false, root);
    if (file.truncated) throw new Error(`${path} is too long to read here.`);
    try {
      const value: unknown = JSON.parse(file.content ?? '');
      return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
    } catch { throw new Error(`${path} is not valid JSON.`); }
  }
  const actions: RepositoryAction[] = [];
  if (names.has('lmcode.json')) {
    const list = (await json('lmcode.json'))?.actions;
    if (Array.isArray(list)) for (const item of list as unknown[]) {
      const { name, command } = (item ?? {}) as { name?: unknown; command?: unknown };
      // A second line would run without being visible in the preview row.
      if (typeof name === 'string' && typeof command === 'string' && name.trim() && command.trim()
        // eslint-disable-next-line no-control-regex
        && !/[\x00-\x1f\x7f]/.test(name + command) && name.length <= 80 && command.length <= 1000) {
        actions.push({ name: name.trim(), command: command.trim(), source: 'lmcode.json' });
      }
    }
  }
  if (names.has('package.json')) {
    const scripts = (await json('package.json'))?.scripts;
    const runner = names.has('pnpm-lock.yaml') ? 'pnpm run' : names.has('yarn.lock') ? 'yarn run'
      : names.has('bun.lock') || names.has('bun.lockb') ? 'bun run' : 'npm run';
    if (scripts && typeof scripts === 'object') for (const name of Object.keys(scripts)) {
      // The name becomes part of a shell command.
      if (NAME.test(name) && !name.startsWith('-')) actions.push({ name, command: `${runner} ${name}`, source: 'package.json' });
    }
  }
  return actions.slice(0, 100);
}
