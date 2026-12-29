import type { LanguageFn } from 'highlight.js';
import hljs from 'highlight.js/lib/core';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import java from 'highlight.js/lib/languages/java';
import go from 'highlight.js/lib/languages/go';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import makefile from 'highlight.js/lib/languages/makefile';
import bash from 'highlight.js/lib/languages/bash';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import ini from 'highlight.js/lib/languages/ini';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import plaintext from 'highlight.js/lib/languages/plaintext';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { registryLanguageFromPath } from './fileRegistry';

// Core grammar set eagerly registered for instant, flicker-free rendering on
// chat streaming and the most common languages. Less-common languages load on
// demand from `LAZY_LANGUAGES` so the main bundle stays lean.
hljs.registerLanguage('c', c);
hljs.registerLanguage('cpp', cpp);
hljs.registerLanguage('csharp', csharp);
hljs.registerLanguage('java', java);
hljs.registerLanguage('go', go);
hljs.registerLanguage('dockerfile', dockerfile);
hljs.registerLanguage('makefile', makefile);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('rust', rust);
hljs.registerLanguage('python', python);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('json', json);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('css', css);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('markdown', markdown);
hljs.registerLanguage('diff', diff);
hljs.registerLanguage('ini', ini);
hljs.registerLanguage('plaintext', plaintext);

const LAZY_LANGUAGES: Record<string, () => Promise<{ default: LanguageFn }>> = {
  kotlin: () => import('highlight.js/lib/languages/kotlin'),
  swift: () => import('highlight.js/lib/languages/swift'),
  ruby: () => import('highlight.js/lib/languages/ruby'),
  php: () => import('highlight.js/lib/languages/php'),
  powershell: () => import('highlight.js/lib/languages/powershell'),
  ada: () => import('highlight.js/lib/languages/ada'),
  apache: () => import('highlight.js/lib/languages/apache'),
  armasm: () => import('highlight.js/lib/languages/armasm'),
  asciidoc: () => import('highlight.js/lib/languages/asciidoc'),
  awk: () => import('highlight.js/lib/languages/awk'),
  clojure: () => import('highlight.js/lib/languages/clojure'),
  cmake: () => import('highlight.js/lib/languages/cmake'),
  coq: () => import('highlight.js/lib/languages/coq'),
  crystal: () => import('highlight.js/lib/languages/crystal'),
  d: () => import('highlight.js/lib/languages/d'),
  dart: () => import('highlight.js/lib/languages/dart'),
  delphi: () => import('highlight.js/lib/languages/delphi'),
  django: () => import('highlight.js/lib/languages/django'),
  dos: () => import('highlight.js/lib/languages/dos'),
  elixir: () => import('highlight.js/lib/languages/elixir'),
  elm: () => import('highlight.js/lib/languages/elm'),
  erb: () => import('highlight.js/lib/languages/erb'),
  erlang: () => import('highlight.js/lib/languages/erlang'),
  fortran: () => import('highlight.js/lib/languages/fortran'),
  fsharp: () => import('highlight.js/lib/languages/fsharp'),
  gherkin: () => import('highlight.js/lib/languages/gherkin'),
  glsl: () => import('highlight.js/lib/languages/glsl'),
  gradle: () => import('highlight.js/lib/languages/gradle'),
  graphql: () => import('highlight.js/lib/languages/graphql'),
  groovy: () => import('highlight.js/lib/languages/groovy'),
  handlebars: () => import('highlight.js/lib/languages/handlebars'),
  haskell: () => import('highlight.js/lib/languages/haskell'),
  http: () => import('highlight.js/lib/languages/http'),
  julia: () => import('highlight.js/lib/languages/julia'),
  latex: () => import('highlight.js/lib/languages/latex'),
  less: () => import('highlight.js/lib/languages/less'),
  lisp: () => import('highlight.js/lib/languages/lisp'),
  llvm: () => import('highlight.js/lib/languages/llvm'),
  lua: () => import('highlight.js/lib/languages/lua'),
  matlab: () => import('highlight.js/lib/languages/matlab'),
  mipsasm: () => import('highlight.js/lib/languages/mipsasm'),
  nginx: () => import('highlight.js/lib/languages/nginx'),
  nim: () => import('highlight.js/lib/languages/nim'),
  nix: () => import('highlight.js/lib/languages/nix'),
  objectivec: () => import('highlight.js/lib/languages/objectivec'),
  ocaml: () => import('highlight.js/lib/languages/ocaml'),
  perl: () => import('highlight.js/lib/languages/perl'),
  prolog: () => import('highlight.js/lib/languages/prolog'),
  properties: () => import('highlight.js/lib/languages/properties'),
  protobuf: () => import('highlight.js/lib/languages/protobuf'),
  r: () => import('highlight.js/lib/languages/r'),
  scala: () => import('highlight.js/lib/languages/scala'),
  scheme: () => import('highlight.js/lib/languages/scheme'),
  scss: () => import('highlight.js/lib/languages/scss'),
  smalltalk: () => import('highlight.js/lib/languages/smalltalk'),
  sml: () => import('highlight.js/lib/languages/sml'),
  stylus: () => import('highlight.js/lib/languages/stylus'),
  tcl: () => import('highlight.js/lib/languages/tcl'),
  thrift: () => import('highlight.js/lib/languages/thrift'),
  twig: () => import('highlight.js/lib/languages/twig'),
  vbnet: () => import('highlight.js/lib/languages/vbnet'),
  vbscript: () => import('highlight.js/lib/languages/vbscript'),
  verilog: () => import('highlight.js/lib/languages/verilog'),
  vhdl: () => import('highlight.js/lib/languages/vhdl'),
  wasm: () => import('highlight.js/lib/languages/wasm'),
  x86asm: () => import('highlight.js/lib/languages/x86asm'),
};

const pendingLoads = new Map<string, Promise<string | null>>();

/** Common aliases models and tools emit in fences and arguments. */
const ALIASES: Record<string, string> = {
  ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript', node: 'javascript',
  rs: 'rust',
  py: 'python', py3: 'python', python3: 'python', pyi: 'python', pyw: 'python',
  sh: 'bash', shell: 'bash', zsh: 'bash', fish: 'bash', ksh: 'bash', csh: 'bash', tcsh: 'bash', dash: 'bash',
  console: 'bash', shellsession: 'bash', terminal: 'bash',
  json5: 'json', jsonc: 'json', jsonl: 'json', ndjson: 'json',
  html: 'xml', xhtml: 'xml', vue: 'xml', svelte: 'xml', astro: 'xml', svg: 'xml',
  yml: 'yaml',
  md: 'markdown', mdx: 'markdown', mkd: 'markdown', rmd: 'markdown',
  patch: 'diff', udiff: 'diff',
  toml: 'ini', conf: 'ini', cfg: 'ini', env: 'ini', dotenv: 'ini', hcl: 'ini', tf: 'ini', tfvars: 'ini',
  text: 'plaintext', txt: 'plaintext', log: 'plaintext', plain: 'plaintext',
  'c++': 'cpp', cc: 'cpp', cxx: 'cpp', hh: 'cpp', h: 'c', hpp: 'cpp',
  cs: 'csharp', 'c#': 'csharp', kt: 'kotlin', kts: 'kotlin', rb: 'ruby',
  golang: 'go', pwsh: 'powershell', ps1: 'powershell', psm1: 'powershell', psd1: 'powershell',
  docker: 'dockerfile', make: 'makefile',
  bat: 'dos', cmd: 'dos', batch: 'dos',
  sass: 'scss', styl: 'stylus',
  gql: 'graphql', proto: 'protobuf',
  objc: 'objectivec', 'obj-c': 'objectivec', mm: 'objectivec',
  hs: 'haskell', lhs: 'haskell', ex: 'elixir', exs: 'elixir', erl: 'erlang', hrl: 'erlang',
  clj: 'clojure', cljs: 'clojure', cljc: 'clojure', edn: 'clojure',
  ml: 'ocaml', mli: 'ocaml', fs: 'fsharp', 'f#': 'fsharp', fsx: 'fsharp', fsi: 'fsharp',
  pl: 'perl', pm: 'perl', jl: 'julia', sc: 'scala', cr: 'crystal',
  f90: 'fortran', f95: 'fortran', asm: 'x86asm', s: 'x86asm', wat: 'wasm', ll: 'llvm',
  sv: 'verilog', vhd: 'vhdl', frag: 'glsl', vert: 'glsl',
  vb: 'vbnet', vbs: 'vbscript', pas: 'delphi', lsp: 'lisp', scm: 'scheme', rkt: 'scheme',
  hbs: 'handlebars', jinja: 'django', j2: 'django',
  tex: 'latex', bib: 'latex', adoc: 'asciidoc',
  feature: 'gherkin', pro: 'prolog',
};

/** Above this size the readable plain-text fallback is cheaper than parsing. */
export const HIGHLIGHT_MAX_CHARS = 100_000;
const CACHE_LIMIT = 160;

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function canonicalName(language?: string | null): string | null {
  if (!language) return null;
  const normalized = language.trim().toLowerCase();
  if (!normalized) return null;
  return ALIASES[normalized] ?? normalized;
}

/**
 * Resolve a fence info string or tool language argument to a registered
 * grammar id, or null when the surface should render plain text (or wait for
 * `ensureLanguageLoaded`).
 */
export function resolveLanguage(language?: string | null): string | null {
  const canonical = canonicalName(language);
  if (!canonical) return null;
  return hljs.getLanguage(canonical) ? canonical : null;
}

/** Returns true when a grammar can be dynamically loaded on demand. */
export function hasLazyLanguage(language?: string | null): boolean {
  const canonical = canonicalName(language);
  if (!canonical || hljs.getLanguage(canonical)) return false;
  return Boolean(LAZY_LANGUAGES[canonical]);
}

/** Lazily load and register an extended highlight.js grammar once. */
export function ensureLanguageLoaded(language?: string | null): Promise<string | null> {
  const canonical = canonicalName(language);
  if (!canonical) return Promise.resolve(null);
  if (hljs.getLanguage(canonical)) return Promise.resolve(canonical);
  const loader = LAZY_LANGUAGES[canonical];
  if (!loader) return Promise.resolve(null);
  const existing = pendingLoads.get(canonical);
  if (existing) return existing;
  const task = loader()
    .then(mod => {
      if (!hljs.getLanguage(canonical)) {
        hljs.registerLanguage(canonical, mod.default);
      }
      return canonical;
    })
    .catch(() => null)
    .finally(() => {
      pendingLoads.delete(canonical);
    });
  pendingLoads.set(canonical, task);
  return task;
}

/** Guess a grammar from a file name using the shared file registry. */
export function languageFromPath(path?: string | null): string | null {
  return registryLanguageFromPath(path);
}

export interface HighlightResult {
  /** Ready-to-render markup. Grammar output and the fallback are both escaped. */
  html: string;
  /** The grammar actually used, or null for plain text. */
  language: string | null;
  /** True when the size cap skipped highlighting for a large block. */
  truncated?: boolean;
}

const CACHE_MAX_BYTES = 8 * 1024 * 1024;
const cache = new Map<string, { result: HighlightResult; bytes: number }>();
let cacheBytes = 0;

/**
 * Highlight code for display. Highlighted output is HTML produced by
 * highlight.js, which escapes the source; plain fallbacks are escaped here.
 * Results are memoized so repeated renders of unchanged blocks (for example
 * completed blocks while a later block still streams) stay cheap.
 */
export function highlightCode(
  code: string,
  language?: string | null,
  options?: { cache?: boolean },
): HighlightResult {
  const resolved = resolveLanguage(language);
  if (!resolved) return { html: escapeHtml(code), language: null };
  if (code.length > HIGHLIGHT_MAX_CHARS) return { html: escapeHtml(code), language: null, truncated: true };
  const useCache = options?.cache !== false;
  const key = `${resolved}\0${code}`;
  if (useCache) {
    const hit = cache.get(key);
    if (hit) {
      // Refresh recency for the LRU bound.
      cache.delete(key);
      cache.set(key, hit);
      return hit.result;
    }
  }
  let result: HighlightResult;
  try {
    result = { html: hljs.highlight(code, { language: resolved, ignoreIllegals: true }).value, language: resolved };
  } catch {
    result = { html: escapeHtml(code), language: null };
  }
  if (useCache) {
    const entryBytes = (key.length + result.html.length) * 2;
    if (entryBytes <= CACHE_MAX_BYTES) {
      while (cache.size >= CACHE_LIMIT || (cacheBytes + entryBytes > CACHE_MAX_BYTES && cache.size > 0)) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined) break;
        const oldest = cache.get(oldestKey);
        cache.delete(oldestKey);
        if (oldest) cacheBytes = Math.max(0, cacheBytes - oldest.bytes);
      }
      cache.set(key, { result, bytes: entryBytes });
      cacheBytes += entryBytes;
    }
  }
  return result;
}

/** Short label shown in the code frame toolbar. */
export function languageLabel(language?: string | null): string {
  const resolved = resolveLanguage(language);
  if (!resolved) return language?.trim() || 'text';
  if (resolved === 'plaintext') return 'text';
  return resolved;
}
