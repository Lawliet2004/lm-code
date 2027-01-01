import { beforeEach, expect, it, vi } from 'vitest';
import { projectOf, promptLink, readPromptLink, repositoryName } from './promptLink';
import { api } from './api';
import { hostsChanged } from './repositoryHost';

vi.mock('./api', () => ({ api: { workspaceGitAction: vi.fn() } }));
const can = {};
beforeEach(() => {
  hostsChanged();
  vi.mocked(api.workspaceGitAction).mockImplementation(async root => ({ trackers: [], host: root === '/web' ? { kind: 'github', can, host: 'github.com', repo: 'Acme/Web' } : root === '/lab' ? { kind: 'gitlab', can, host: 'git.acme.test', repo: 'group/sub/lab' } : null }));
});

it('reads back what it writes, for GitHub and other hosts', async () => {
  const text = 'Fix the build & tests?\n\nSay “done” 🎉 100%';
  expect(readPromptLink(await promptLink(text, '/web'))).toEqual({ prompt: text, repository: 'github.com/acme/web', hidden: false, cut: false });
  expect(readPromptLink(await promptLink(text, '/lab'))?.repository).toBe('git.acme.test/group/sub/lab');
  expect(readPromptLink(await promptLink(text, '/none'))?.repository).toBeUndefined();
  await expect(promptLink(' \u200b ')).rejects.toThrow('Write a message');
  await expect(promptLink('a'.repeat(8001))).rejects.toThrow('8,000');
});

it('takes out what a person cannot see, and keeps joined emoji', () => {
  const hidden = `Hi\u202e there${String.fromCodePoint(0xE0041)}\u0007`;
  expect(readPromptLink(`lmcode://new?prompt=${encodeURIComponent(hidden)}`)).toMatchObject({ prompt: 'Hi there', hidden: true });
  expect(readPromptLink(`lmcode://new?prompt=${encodeURIComponent('👩‍💻 ok')}`)).toMatchObject({ prompt: '👩‍💻 ok', hidden: false });
  expect(readPromptLink(`lmcode://new?prompt=${'a'.repeat(9000)}`)).toMatchObject({ cut: true });
});

it('refuses other addresses', () => {
  for (const address of ['https://new?prompt=x', 'lmcode://settings?prompt=x', 'lmcode://new', 'lmcode://new?prompt=%20', 'nonsense']) expect(readPromptLink(address), address).toBeUndefined();
  for (const name of ['owner', 'http://github.com/a/b', 'https://me@host/a/b', 'javascript:alert(1)', '../..//']) expect(repositoryName(name), name).toBeUndefined();
});

it('finds the project of a repository', async () => {
  const projects = ['/none', '/lab', '/web'].map(path => ({ id: path, path, name: path })) as never;
  expect((await projectOf('github.com/acme/web', projects))?.id).toBe('/web');
  expect(await projectOf('github.com/acme/other', projects)).toBeUndefined();
});
