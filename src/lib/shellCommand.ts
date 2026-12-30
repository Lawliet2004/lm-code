/** Reads shell commands for display only. Nothing here decides what may run. */

export type Look = { kind: 'read' | 'search' | 'folder' | 'web' | 'page' | 'image' | 'git'; target: string };

/** One quoted or bare word, or nothing when the text holds more than a word. */
function singleWord(text: string): string | undefined {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const char = text[i];
    if (char === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return;
      out += text.slice(i + 1, end);
      i = end + 1;
    } else if (char === '"') {
      i++;
      while (text[i] !== '"') {
        if (i >= text.length) return;
        if (text[i] === '\\' && /["\\$`]/.test(text[i + 1] ?? '')) i++;
        out += text[i++];
      }
      i++;
    } else if (char === '\\' && i + 1 < text.length) {
      out += text[i + 1];
      i += 2;
    } else if (/\s/.test(char)) {
      return text.slice(i).trim() ? undefined : out;
    } else {
      out += char;
      i++;
    }
  }
  return out;
}

const SHELL = /^\s*(?:\S*\/)?(?:bash|zsh|dash|sh)(?:\s+-(?![a-z]*c\b)[\w-]+)*\s+-[a-z]*c\s+/;
const POWERSHELL = /^\s*(?:"[^"]*[\\/](?:powershell|pwsh)(?:\.exe)?"|(?:\S*[\\/])?(?:powershell|pwsh)(?:\.exe)?)(?:\s+-(?:NoProfile|NoLogo|NonInteractive|ExecutionPolicy\s+\S+))*\s+-(?:Command|c)\s+/i;

/** The command as a person would type it: agents wrap theirs in a login shell
 * and often change to the project folder first. */
export function displayCommand(command: string, root?: string): string {
  const wrapper = SHELL.exec(command) ?? POWERSHELL.exec(command);
  let shown = (wrapper && singleWord(command.slice(wrapper[0].length))) || command;
  const cd = /^\s*cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)\s*&&\s*/.exec(shown);
  if (root && cd && trimSlash(cd[1].replace(/^["']|["']$/g, '')) === trimSlash(root)) shown = shown.slice(cd[0].length);
  return shown.trim() || command;
}

const trimSlash = (path: string) => path.replace(/[\\/]+$/, '');

/** Splits on the operators that only chain commands. Anything that can write a
 * file or hide another command makes the whole line unreadable to us. */
function segments(command: string): string[][] | undefined {
  const text = command.replace(/\s+2>(?:&1|\s*\/dev\/null)/g, '');
  const found: string[][] = [[]];
  let word = '';
  let quoted = false;
  const push = () => {
    if (word || quoted) found[found.length - 1].push(word);
    word = '';
    quoted = false;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === "'") {
      const end = text.indexOf("'", i + 1);
      if (end < 0) return;
      word += text.slice(i + 1, end);
      quoted = true;
      i = end;
    } else if (char === '"') {
      quoted = true;
      for (i++; text[i] !== '"'; i++) {
        if (i >= text.length || text[i] === '`' || (text[i] === '$' && text[i + 1] === '(')) return;
        if (text[i] === '\\' && /["\\$`]/.test(text[i + 1] ?? '')) i++;
        word += text[i];
      }
    } else if (char === '\\') {
      word += text[++i] ?? '';
    } else if (/[`$<>(){}]/.test(char)) {
      return;
    } else if (/[|&;\n]/.test(char)) {
      if (char === '&' && text[i + 1] !== '&') return;
      if (char !== '\n' && char !== ';' && text[i + 1] === char) i++;
      push();
      found.push([]);
    } else if (/\s/.test(char)) {
      push();
    } else word += char;
  }
  push();
  return found.filter(words => words.length);
}

/** Flags whose next word is their value, so it is not a pattern or a path. */
const VALUED: Record<string, RegExp> = {
  rg: /^(?:-[ABCMTgjmt]|--(?:after-context|before-context|context|glob|iglob|max-count|max-columns|max-depth|sort|threads|type|type-not))$/,
  grep: /^(?:-[ABCdm]|--(?:after-context|before-context|context|exclude|exclude-dir|include|max-count))$/,
  head: /^(?:-[nc]|--(?:lines|bytes))$/,
  tail: /^(?:-[nc]|--(?:lines|bytes))$/,
  ls: /^(?:-I|--ignore)$/,
  tree: /^-[LIP]$/,
  fd: /^(?:-[detEx]|--(?:extension|max-depth|type|exclude))$/,
};

function plainArguments(program: string, args: string[]) {
  const plain: string[] = [];
  let pattern: string | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--') { plain.push(...args.slice(i + 1)); break; }
    if (args[i] === '-e' || args[i] === '--regexp') { pattern ??= args[++i]; continue; }
    if (VALUED[program]?.test(args[i])) { i++; continue; }
    if (!args[i].startsWith('-')) plain.push(args[i]);
  }
  return { plain, pattern };
}

const PRINTS = new Set(['cat', 'bat', 'head', 'tail', 'nl', 'wc', 'less', 'file', 'stat']);
const FILTERS = new Set(['cut', 'column', 'jq', 'nl', 'sort', 'tr', 'uniq']);
const ALIASES: Record<string, string> = { egrep: 'grep', fgrep: 'grep', ag: 'rg', ripgrep: 'rg', fdfind: 'fd', batcat: 'bat' };
const GIT_LOOKS = new Set(['blame', 'diff', 'log', 'ls-files', 'rev-parse', 'shortlog', 'show', 'status']);

/** What one program looked at. `null` prints nothing of its own, and
 * `undefined` means it may do more than look. */
function look(words: string[]): Look[] | null | undefined {
  const base = words[0].split('/').pop()!;
  const program = ALIASES[base] ?? base;
  const args = words.slice(1);
  if (['cd', 'echo', 'printf', 'pwd', 'true'].includes(program)) return null;
  if (program === 'sed') {
    if (!args.some(arg => /^-[Er]*n[Er]*$/.test(arg)) || args.some(arg => /^(?:-[a-zA-Z]*i|--in-place)/.test(arg))) return;
    const script = args.filter(arg => !arg.startsWith('-'));
    // `w` and `e` commands inside a script can write files and run programs.
    if (!/^[\d,$;p\s]*$|^\/[^/]*\/p$/.test(script[0] ?? '')) return;
    return script.slice(1).map(target => ({ kind: 'read', target }));
  }
  if (PRINTS.has(program)) return plainArguments(program, args).plain.map(target => ({ kind: 'read', target }));
  if (program === 'rg' || program === 'grep') {
    if (args.some(arg => arg.startsWith('--pre'))) return;
    const { plain, pattern } = plainArguments(program, args);
    if (args.includes('--files')) return [{ kind: 'folder', target: plain[0] ?? '.' }];
    const query = pattern ?? plain.shift();
    return query === undefined ? undefined : [{ kind: 'search', target: query }];
  }
  if (program === 'ls' || program === 'tree') {
    const { plain } = plainArguments(program, args);
    return (plain.length ? plain : ['.']).map(target => ({ kind: 'folder', target }));
  }
  if (program === 'find') {
    if (args.some(arg => /^-(?:delete|exec|execdir|fls|fprint|fprintf|fprint0|ok|okdir)$/.test(arg))) return;
    const name = args.findIndex(arg => /^-i?(?:name|path|wholename)$/.test(arg));
    return [{ kind: 'search', target: name >= 0 ? args[name + 1] ?? '' : args[0]?.startsWith('-') ? '.' : args[0] ?? '.' }];
  }
  if (program === 'fd') {
    if (args.some(arg => /^(?:-[xX]|--exec|--exec-batch)$/.test(arg))) return;
    return [{ kind: 'search', target: plainArguments(program, args).plain[0] ?? '.' }];
  }
  if (program === 'git') {
    const name = args.find(arg => !arg.startsWith('-') && arg !== '.');
    if (args[0] === '-C' || !name || !GIT_LOOKS.has(name) || args.some(arg => /^(?:--output|-c$|--ext-diff)/.test(arg))) return;
    return [{ kind: 'git', target: name }];
  }
  return;
}

/** Everything a command looked at, when looking is all it did. */
export function commandLooks(command: string): Look[] | undefined {
  if (command.length > 2000) return;
  const parts = segments(command);
  if (!parts?.length) return;
  const looks: Look[] = [];
  for (const words of parts) {
    if (FILTERS.has(words[0]) && looks.length) continue;
    const found = look(words);
    if (found === undefined) return;
    if (found) looks.push(...found);
  }
  return looks.length ? looks : undefined;
}
