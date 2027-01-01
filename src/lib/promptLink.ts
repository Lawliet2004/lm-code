import { hostInfo } from './repositoryHost';
import type { Project } from './types';

/** `lmcode://new?prompt=…&repo=…`. Anybody can write one, so nothing in it is trusted. */
export interface PromptLink {
  prompt: string;
  /** `github.com/owner/name`, in small letters. */
  repository?: string;
  /** Characters the person could not have seen were taken out. */
  hidden: boolean;
  /** The text was longer than a link may carry. */
  cut: boolean;
}

export const LONGEST_PROMPT = 8000;
/** Control characters, and those that draw nothing or turn the text around. */
const UNSEEN = /[\p{Cc}\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180F\u200B\u200C\u200E\u200F\u2028-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\u{E0000}-\u{E0FFF}]/gu;

export function clean(text: string) {
  const plain = text.replace(/\r\n?/g, '\n');
  const shown = plain.replace(UNSEEN, found => (found === '\n' || found === '\t' ? found : ''));
  return { text: shown, hidden: shown !== plain };
}

/** `owner/name` is on GitHub. Other hosts need the whole address. */
export function repositoryName(text: string): string | undefined {
  const bare = text.trim().replace(/\.git\/?$/i, '').replace(/\/+$/, '');
  if (/^(?!\.+\/)[\w.-]+\/(?!\.+$)[\w.-]+$/.test(bare)) return `github.com/${bare}`.toLowerCase();
  try {
    const url = new URL(bare);
    const path = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    return url.protocol === 'https:' && !url.username && /^[\w.~ -]+(\/[\w.~ -]+)+$/.test(path) ? `${url.host}/${path}`.toLowerCase() : undefined;
  } catch { return undefined; }
}

export function readPromptLink(address: string): PromptLink | undefined {
  let url: URL;
  try { url = new URL(address); } catch { return undefined; }
  // Engines disagree on whether `new` is the host or the path of an own scheme.
  if (url.protocol !== 'lmcode:' || (url.host || url.pathname.replace(/^\/+/, '').split('/')[0]) !== 'new') return undefined;
  const { text, hidden } = clean(url.searchParams.get('prompt') ?? '');
  const prompt = [...text.trim()];
  if (!prompt.length) return undefined;
  const repo = url.searchParams.get('repo');
  return { prompt: prompt.slice(0, LONGEST_PROMPT).join(''), repository: repo ? repositoryName(repo) : undefined, hidden, cut: prompt.length > LONGEST_PROMPT };
}

const nameOf = async (path: string) => {
  const host = (await hostInfo(path)).host;
  return host?.host && host.repo ? `${host.host}/${host.repo}`.toLowerCase() : undefined;
};

/** The project that is a copy of this repository. */
export async function projectOf(repository: string, projects: readonly Project[]): Promise<Project | undefined> {
  const names = await Promise.all(projects.map(project => nameOf(project.path).catch(() => undefined)));
  return projects[names.indexOf(repository)];
}

/** An address that puts this text into somebody else's composer. */
export async function promptLink(prompt: string, path?: string) {
  const text = clean(prompt).text.trim();
  if (!text) throw new Error('Write a message first.');
  if ([...text].length > LONGEST_PROMPT) throw new Error(`A link can carry ${LONGEST_PROMPT.toLocaleString()} characters. This message is longer.`);
  const repository = path ? await nameOf(path).catch(() => undefined) : undefined;
  const repo = repository?.startsWith('github.com/') ? repository.slice('github.com/'.length) : repository && `https://${repository}`;
  return `lmcode://new?prompt=${encodeURIComponent(text)}${repo ? `&repo=${encodeURIComponent(repo)}` : ''}`;
}
