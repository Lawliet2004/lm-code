/**
 * Single source of truth for file classification across the right sidebar,
 * explorer icons, syntax highlighting, inline file links, and CodeMirror.
 *
 * Content/magic-byte sniffing on the Rust backend (`file_preview.rs`) always
 * takes precedence when opening a file from disk; this registry drives instant
 * icons, tab routing, editor defaults, and in-memory document previews.
 */

export type FileCategory =
  | 'image'
  | 'svg'
  | 'pdf'
  | 'word'
  | 'spreadsheet'
  | 'presentation'
  | 'table'
  | 'markdown'
  | 'html'
  | 'json'
  | 'diff'
  | 'code'
  | 'text'
  | 'audio'
  | 'video'
  | 'archive'
  | 'binary';

export type FileIconKind =
  | 'react'
  | 'react-test'
  | 'ts'
  | 'js'
  | 'html'
  | 'css'
  | 'scss'
  | 'json'
  | 'rust'
  | 'python'
  | 'markdown'
  | 'shell'
  | 'yaml'
  | 'toml'
  | 'sql'
  | 'vue'
  | 'svelte'
  | 'go'
  | 'java'
  | 'cpp'
  | 'ruby'
  | 'php'
  | 'docker'
  | 'image'
  | 'pdf'
  | 'word'
  | 'excel'
  | 'powerpoint'
  | 'csv'
  | 'xml'
  | 'config'
  | 'archive'
  | 'audio'
  | 'video'
  | 'text'
  | 'binary'
  | 'file';

export interface FileTypeSpec {
  category: FileCategory;
  label: string;
  icon: FileIconKind;
  language?: string;
  codeMirror?: boolean;
  editableText?: boolean;
}

const IMAGE_SPEC: FileTypeSpec = { category: 'image', label: 'Image', icon: 'image', editableText: false };
const PDF_SPEC: FileTypeSpec = { category: 'pdf', label: 'PDF Document', icon: 'pdf', editableText: false };
const WORD_SPEC: FileTypeSpec = { category: 'word', label: 'Word Document', icon: 'word', editableText: false };
const EXCEL_SPEC: FileTypeSpec = { category: 'spreadsheet', label: 'Spreadsheet', icon: 'excel', editableText: false };
const PPT_SPEC: FileTypeSpec = { category: 'presentation', label: 'Presentation', icon: 'powerpoint', editableText: false };
const AUDIO_SPEC: FileTypeSpec = { category: 'audio', label: 'Audio', icon: 'audio', editableText: false };
const VIDEO_SPEC: FileTypeSpec = { category: 'video', label: 'Video', icon: 'video', editableText: false };
const ARCHIVE_SPEC: FileTypeSpec = { category: 'archive', label: 'Archive', icon: 'archive', editableText: false };
const BINARY_SPEC: FileTypeSpec = { category: 'binary', label: 'Binary File', icon: 'binary', editableText: false };

const EXT_SPECS: Record<string, FileTypeSpec> = {
  // Raster images
  png: { ...IMAGE_SPEC, label: 'PNG Image' },
  jpg: { ...IMAGE_SPEC, label: 'JPEG Image' },
  jpeg: { ...IMAGE_SPEC, label: 'JPEG Image' },
  webp: { ...IMAGE_SPEC, label: 'WebP Image' },
  gif: { ...IMAGE_SPEC, label: 'GIF Image' },
  bmp: { ...IMAGE_SPEC, label: 'BMP Image' },
  ico: { ...IMAGE_SPEC, label: 'Icon' },
  avif: { ...IMAGE_SPEC, label: 'AVIF Image' },
  heic: { ...IMAGE_SPEC, label: 'HEIC Image' },
  heif: { ...IMAGE_SPEC, label: 'HEIF Image' },
  tif: { ...IMAGE_SPEC, label: 'TIFF Image' },
  tiff: { ...IMAGE_SPEC, label: 'TIFF Image' },
  psd: { ...IMAGE_SPEC, label: 'Photoshop Document' },
  exr: { ...IMAGE_SPEC, label: 'OpenEXR Image' },
  hdr: { ...IMAGE_SPEC, label: 'HDR Image' },

  // Vector / Markup preview
  svg: { category: 'svg', label: 'SVG Image', icon: 'image', language: 'xml', editableText: true },
  svgz: { category: 'svg', label: 'SVG Image', icon: 'image', language: 'xml', editableText: false },
  html: { category: 'html', label: 'HTML', icon: 'html', language: 'xml', codeMirror: true, editableText: true },
  htm: { category: 'html', label: 'HTML', icon: 'html', language: 'xml', codeMirror: true, editableText: true },
  xhtml: { category: 'html', label: 'XHTML', icon: 'html', language: 'xml', editableText: true },

  // Documents
  pdf: PDF_SPEC,
  doc: { ...WORD_SPEC, label: 'Word Document (.doc)' },
  dot: { ...WORD_SPEC, label: 'Word Template (.dot)' },
  docx: { ...WORD_SPEC, label: 'Word Document (.docx)' },
  docm: { ...WORD_SPEC, label: 'Word Document (.docm)' },
  dotx: { ...WORD_SPEC, label: 'Word Template (.dotx)' },
  dotm: { ...WORD_SPEC, label: 'Word Template (.dotm)' },
  odt: { ...WORD_SPEC, label: 'OpenDocument Text' },
  rtf: { ...WORD_SPEC, label: 'Rich Text Document' },

  // Spreadsheets
  xls: { ...EXCEL_SPEC, label: 'Excel Workbook (.xls)' },
  xlt: { ...EXCEL_SPEC, label: 'Excel Template (.xlt)' },
  xlsx: { ...EXCEL_SPEC, label: 'Excel Workbook (.xlsx)' },
  xlsm: { ...EXCEL_SPEC, label: 'Excel Workbook (.xlsm)' },
  xltx: { ...EXCEL_SPEC, label: 'Excel Template (.xltx)' },
  xltm: { ...EXCEL_SPEC, label: 'Excel Template (.xltm)' },
  xlsb: { ...EXCEL_SPEC, label: 'Excel Binary (.xlsb)' },
  ods: { ...EXCEL_SPEC, label: 'OpenDocument Spreadsheet' },

  // Delimited tables (editable text + interactive spreadsheet view)
  csv: { category: 'table', label: 'CSV Table', icon: 'csv', language: 'plaintext', editableText: true },
  tsv: { category: 'table', label: 'TSV Table', icon: 'csv', language: 'plaintext', editableText: true },
  psv: { category: 'table', label: 'PSV Table', icon: 'csv', language: 'plaintext', editableText: true },

  // Presentations
  ppt: { ...PPT_SPEC, label: 'PowerPoint (.ppt)' },
  pps: { ...PPT_SPEC, label: 'PowerPoint (.pps)' },
  pot: { ...PPT_SPEC, label: 'PowerPoint Template (.pot)' },
  pptx: { ...PPT_SPEC, label: 'PowerPoint (.pptx)' },
  pptm: { ...PPT_SPEC, label: 'PowerPoint (.pptm)' },
  ppsx: { ...PPT_SPEC, label: 'PowerPoint Show (.ppsx)' },
  ppsm: { ...PPT_SPEC, label: 'PowerPoint Show (.ppsm)' },
  potx: { ...PPT_SPEC, label: 'PowerPoint Template (.potx)' },
  potm: { ...PPT_SPEC, label: 'PowerPoint Template (.potm)' },
  odp: { ...PPT_SPEC, label: 'OpenDocument Presentation' },

  // Markdown & prose
  md: { category: 'markdown', label: 'Markdown', icon: 'markdown', language: 'markdown', codeMirror: true, editableText: true },
  mdx: { category: 'markdown', label: 'MDX', icon: 'markdown', language: 'markdown', codeMirror: true, editableText: true },
  markdown: { category: 'markdown', label: 'Markdown', icon: 'markdown', language: 'markdown', codeMirror: true, editableText: true },
  mkd: { category: 'markdown', label: 'Markdown', icon: 'markdown', language: 'markdown', codeMirror: true, editableText: true },
  mkdn: { category: 'markdown', label: 'Markdown', icon: 'markdown', language: 'markdown', editableText: true },
  mdown: { category: 'markdown', label: 'Markdown', icon: 'markdown', language: 'markdown', editableText: true },
  mdwn: { category: 'markdown', label: 'Markdown', icon: 'markdown', language: 'markdown', editableText: true },
  rmd: { category: 'markdown', label: 'R Markdown', icon: 'markdown', language: 'markdown', editableText: true },
  txt: { category: 'text', label: 'Plain Text', icon: 'text', language: 'plaintext', editableText: true },
  text: { category: 'text', label: 'Plain Text', icon: 'text', language: 'plaintext', editableText: true },
  log: { category: 'text', label: 'Log File', icon: 'text', language: 'plaintext', editableText: true },
  out: { category: 'text', label: 'Output Log', icon: 'text', language: 'plaintext', editableText: true },
  nfo: { category: 'text', label: 'Info Text', icon: 'text', language: 'plaintext', editableText: true },
  rst: { category: 'text', label: 'reStructuredText', icon: 'text', language: 'plaintext', editableText: true },
  adoc: { category: 'code', label: 'AsciiDoc', icon: 'text', language: 'asciidoc', editableText: true },
  asciidoc: { category: 'code', label: 'AsciiDoc', icon: 'text', language: 'asciidoc', editableText: true },
  org: { category: 'text', label: 'Org Document', icon: 'text', language: 'plaintext', editableText: true },
  tex: { category: 'code', label: 'LaTeX', icon: 'text', language: 'latex', editableText: true },
  latex: { category: 'code', label: 'LaTeX', icon: 'text', language: 'latex', editableText: true },
  bib: { category: 'code', label: 'BibTeX', icon: 'text', language: 'latex', editableText: true },

  // JSON & Diff
  json: { category: 'json', label: 'JSON', icon: 'json', language: 'json', codeMirror: true, editableText: true },
  jsonc: { category: 'json', label: 'JSONC', icon: 'json', language: 'json', editableText: true },
  json5: { category: 'json', label: 'JSON5', icon: 'json', language: 'json', editableText: true },
  jsonl: { category: 'json', label: 'JSON Lines', icon: 'json', language: 'json', editableText: true },
  ndjson: { category: 'json', label: 'NDJSON', icon: 'json', language: 'json', editableText: true },
  diff: { category: 'diff', label: 'Diff', icon: 'file', language: 'diff', editableText: true },
  patch: { category: 'diff', label: 'Patch', icon: 'file', language: 'diff', editableText: true },

  // JavaScript / TypeScript / Web
  ts: { category: 'code', label: 'TypeScript', icon: 'ts', language: 'typescript', codeMirror: true, editableText: true },
  mts: { category: 'code', label: 'TypeScript', icon: 'ts', language: 'typescript', codeMirror: true, editableText: true },
  cts: { category: 'code', label: 'TypeScript', icon: 'ts', language: 'typescript', codeMirror: true, editableText: true },
  tsx: { category: 'code', label: 'TypeScript JSX', icon: 'react', language: 'typescript', codeMirror: true, editableText: true },
  js: { category: 'code', label: 'JavaScript', icon: 'js', language: 'javascript', codeMirror: true, editableText: true },
  mjs: { category: 'code', label: 'JavaScript', icon: 'js', language: 'javascript', codeMirror: true, editableText: true },
  cjs: { category: 'code', label: 'JavaScript', icon: 'js', language: 'javascript', codeMirror: true, editableText: true },
  jsx: { category: 'code', label: 'JavaScript JSX', icon: 'react', language: 'javascript', codeMirror: true, editableText: true },
  vue: { category: 'code', label: 'Vue', icon: 'vue', language: 'xml', editableText: true },
  svelte: { category: 'code', label: 'Svelte', icon: 'svelte', language: 'xml', editableText: true },
  astro: { category: 'code', label: 'Astro', icon: 'html', language: 'xml', editableText: true },
  css: { category: 'code', label: 'CSS', icon: 'css', language: 'css', codeMirror: true, editableText: true },
  scss: { category: 'code', label: 'SCSS', icon: 'scss', language: 'scss', editableText: true },
  sass: { category: 'code', label: 'Sass', icon: 'scss', language: 'scss', editableText: true },
  less: { category: 'code', label: 'Less', icon: 'scss', language: 'less', editableText: true },
  styl: { category: 'code', label: 'Stylus', icon: 'css', language: 'stylus', editableText: true },
  stylus: { category: 'code', label: 'Stylus', icon: 'css', language: 'stylus', editableText: true },
  hbs: { category: 'code', label: 'Handlebars', icon: 'html', language: 'handlebars', editableText: true },
  handlebars: { category: 'code', label: 'Handlebars', icon: 'html', language: 'handlebars', editableText: true },
  twig: { category: 'code', label: 'Twig', icon: 'html', language: 'twig', editableText: true },
  erb: { category: 'code', label: 'ERB', icon: 'ruby', language: 'erb', editableText: true },
  pug: { category: 'code', label: 'Pug', icon: 'html', language: 'xml', editableText: true },
  jinja: { category: 'code', label: 'Jinja', icon: 'python', language: 'django', editableText: true },
  j2: { category: 'code', label: 'Jinja', icon: 'python', language: 'django', editableText: true },

  // Shell & Bash
  sh: { category: 'code', label: 'Shell Script', icon: 'shell', language: 'bash', editableText: true },
  bash: { category: 'code', label: 'Bash Script', icon: 'shell', language: 'bash', editableText: true },
  zsh: { category: 'code', label: 'Zsh Script', icon: 'shell', language: 'bash', editableText: true },
  fish: { category: 'code', label: 'Fish Script', icon: 'shell', language: 'bash', editableText: true },
  ksh: { category: 'code', label: 'Ksh Script', icon: 'shell', language: 'bash', editableText: true },
  csh: { category: 'code', label: 'Csh Script', icon: 'shell', language: 'bash', editableText: true },
  tcsh: { category: 'code', label: 'Tcsh Script', icon: 'shell', language: 'bash', editableText: true },
  dash: { category: 'code', label: 'Dash Script', icon: 'shell', language: 'bash', editableText: true },
  ps1: { category: 'code', label: 'PowerShell', icon: 'shell', language: 'powershell', editableText: true },
  psm1: { category: 'code', label: 'PowerShell Module', icon: 'shell', language: 'powershell', editableText: true },
  psd1: { category: 'code', label: 'PowerShell Data', icon: 'shell', language: 'powershell', editableText: true },
  bat: { category: 'code', label: 'Batch Script', icon: 'shell', language: 'dos', editableText: true },
  cmd: { category: 'code', label: 'Command Script', icon: 'shell', language: 'dos', editableText: true },
  awk: { category: 'code', label: 'AWK', icon: 'shell', language: 'awk', editableText: true },
  sed: { category: 'code', label: 'sed', icon: 'shell', language: 'bash', editableText: true },

  // Systems & compiled languages
  rs: { category: 'code', label: 'Rust', icon: 'rust', language: 'rust', codeMirror: true, editableText: true },
  c: { category: 'code', label: 'C', icon: 'cpp', language: 'c', codeMirror: true, editableText: true },
  h: { category: 'code', label: 'C Header', icon: 'cpp', language: 'c', codeMirror: true, editableText: true },
  cpp: { category: 'code', label: 'C++', icon: 'cpp', language: 'cpp', codeMirror: true, editableText: true },
  cc: { category: 'code', label: 'C++', icon: 'cpp', language: 'cpp', codeMirror: true, editableText: true },
  cxx: { category: 'code', label: 'C++', icon: 'cpp', language: 'cpp', codeMirror: true, editableText: true },
  hpp: { category: 'code', label: 'C++ Header', icon: 'cpp', language: 'cpp', codeMirror: true, editableText: true },
  hh: { category: 'code', label: 'C++ Header', icon: 'cpp', language: 'cpp', codeMirror: true, editableText: true },
  cs: { category: 'code', label: 'C#', icon: 'cpp', language: 'csharp', editableText: true },
  go: { category: 'code', label: 'Go', icon: 'go', language: 'go', editableText: true },
  java: { category: 'code', label: 'Java', icon: 'java', language: 'java', editableText: true },
  kt: { category: 'code', label: 'Kotlin', icon: 'java', language: 'kotlin', editableText: true },
  kts: { category: 'code', label: 'Kotlin Script', icon: 'java', language: 'kotlin', editableText: true },
  gradle: { category: 'code', label: 'Gradle', icon: 'java', language: 'gradle', editableText: true },
  scala: { category: 'code', label: 'Scala', icon: 'java', language: 'scala', editableText: true },
  sc: { category: 'code', label: 'Scala', icon: 'java', language: 'scala', editableText: true },
  groovy: { category: 'code', label: 'Groovy', icon: 'java', language: 'groovy', editableText: true },
  swift: { category: 'code', label: 'Swift', icon: 'cpp', language: 'swift', editableText: true },
  m: { category: 'code', label: 'Objective-C', icon: 'cpp', language: 'objectivec', editableText: true },
  mm: { category: 'code', label: 'Objective-C++', icon: 'cpp', language: 'objectivec', editableText: true },
  zig: { category: 'code', label: 'Zig', icon: 'config', language: 'rust', editableText: true },
  nim: { category: 'code', label: 'Nim', icon: 'config', language: 'nim', editableText: true },
  d: { category: 'code', label: 'D', icon: 'cpp', language: 'd', editableText: true },
  f: { category: 'code', label: 'Fortran', icon: 'config', language: 'fortran', editableText: true },
  f90: { category: 'code', label: 'Fortran', icon: 'config', language: 'fortran', editableText: true },
  f95: { category: 'code', label: 'Fortran', icon: 'config', language: 'fortran', editableText: true },
  asm: { category: 'code', label: 'Assembly', icon: 'config', language: 'x86asm', editableText: true },
  s: { category: 'code', label: 'Assembly', icon: 'config', language: 'x86asm', editableText: true },
  wat: { category: 'code', label: 'WebAssembly Text', icon: 'config', language: 'wasm', editableText: true },
  ll: { category: 'code', label: 'LLVM IR', icon: 'config', language: 'llvm', editableText: true },
  v: { category: 'code', label: 'Verilog', icon: 'config', language: 'verilog', editableText: true },
  sv: { category: 'code', label: 'SystemVerilog', icon: 'config', language: 'verilog', editableText: true },
  vhd: { category: 'code', label: 'VHDL', icon: 'config', language: 'vhdl', editableText: true },
  vhdl: { category: 'code', label: 'VHDL', icon: 'config', language: 'vhdl', editableText: true },
  glsl: { category: 'code', label: 'GLSL', icon: 'config', language: 'glsl', editableText: true },
  vert: { category: 'code', label: 'GLSL Vertex', icon: 'config', language: 'glsl', editableText: true },
  frag: { category: 'code', label: 'GLSL Fragment', icon: 'config', language: 'glsl', editableText: true },
  ada: { category: 'code', label: 'Ada', icon: 'config', language: 'ada', editableText: true },
  pas: { category: 'code', label: 'Pascal', icon: 'config', language: 'delphi', editableText: true },
  vb: { category: 'code', label: 'Visual Basic', icon: 'config', language: 'vbnet', editableText: true },
  vbs: { category: 'code', label: 'VBScript', icon: 'config', language: 'vbscript', editableText: true },

  // Scripting, functional, & data languages
  py: { category: 'code', label: 'Python', icon: 'python', language: 'python', codeMirror: true, editableText: true },
  pyi: { category: 'code', label: 'Python Stub', icon: 'python', language: 'python', codeMirror: true, editableText: true },
  pyw: { category: 'code', label: 'Python', icon: 'python', language: 'python', codeMirror: true, editableText: true },
  rb: { category: 'code', label: 'Ruby', icon: 'ruby', language: 'ruby', editableText: true },
  cr: { category: 'code', label: 'Crystal', icon: 'ruby', language: 'crystal', editableText: true },
  php: { category: 'code', label: 'PHP', icon: 'php', language: 'php', editableText: true },
  pl: { category: 'code', label: 'Perl', icon: 'config', language: 'perl', editableText: true },
  pm: { category: 'code', label: 'Perl Module', icon: 'config', language: 'perl', editableText: true },
  lua: { category: 'code', label: 'Lua', icon: 'config', language: 'lua', editableText: true },
  dart: { category: 'code', label: 'Dart', icon: 'go', language: 'dart', editableText: true },
  ex: { category: 'code', label: 'Elixir', icon: 'php', language: 'elixir', editableText: true },
  exs: { category: 'code', label: 'Elixir Script', icon: 'php', language: 'elixir', editableText: true },
  erl: { category: 'code', label: 'Erlang', icon: 'ruby', language: 'erlang', editableText: true },
  hrl: { category: 'code', label: 'Erlang Header', icon: 'ruby', language: 'erlang', editableText: true },
  clj: { category: 'code', label: 'Clojure', icon: 'config', language: 'clojure', editableText: true },
  cljs: { category: 'code', label: 'ClojureScript', icon: 'config', language: 'clojure', editableText: true },
  cljc: { category: 'code', label: 'Clojure', icon: 'config', language: 'clojure', editableText: true },
  edn: { category: 'code', label: 'EDN', icon: 'config', language: 'clojure', editableText: true },
  hs: { category: 'code', label: 'Haskell', icon: 'php', language: 'haskell', editableText: true },
  lhs: { category: 'code', label: 'Literate Haskell', icon: 'php', language: 'haskell', editableText: true },
  ml: { category: 'code', label: 'OCaml', icon: 'java', language: 'ocaml', editableText: true },
  mli: { category: 'code', label: 'OCaml Interface', icon: 'java', language: 'ocaml', editableText: true },
  fs: { category: 'code', label: 'F#', icon: 'go', language: 'fsharp', editableText: true },
  fsx: { category: 'code', label: 'F# Script', icon: 'go', language: 'fsharp', editableText: true },
  fsi: { category: 'code', label: 'F# Interface', icon: 'go', language: 'fsharp', editableText: true },
  elm: { category: 'code', label: 'Elm', icon: 'go', language: 'elm', editableText: true },
  lisp: { category: 'code', label: 'Lisp', icon: 'config', language: 'lisp', editableText: true },
  lsp: { category: 'code', label: 'Lisp', icon: 'config', language: 'lisp', editableText: true },
  scm: { category: 'code', label: 'Scheme', icon: 'config', language: 'scheme', editableText: true },
  rkt: { category: 'code', label: 'Racket', icon: 'config', language: 'scheme', editableText: true },
  tcl: { category: 'code', label: 'Tcl', icon: 'config', language: 'tcl', editableText: true },
  pro: { category: 'code', label: 'Prolog', icon: 'config', language: 'prolog', editableText: true },
  r: { category: 'code', label: 'R', icon: 'python', language: 'r', editableText: true },
  jl: { category: 'code', label: 'Julia', icon: 'php', language: 'julia', editableText: true },
  matlab: { category: 'code', label: 'MATLAB', icon: 'java', language: 'matlab', editableText: true },
  sol: { category: 'code', label: 'Solidity', icon: 'config', language: 'javascript', editableText: true },
  coq: { category: 'code', label: 'Coq', icon: 'config', language: 'coq', editableText: true },
  sml: { category: 'code', label: 'Standard ML', icon: 'config', language: 'sml', editableText: true },
  st: { category: 'code', label: 'Smalltalk', icon: 'config', language: 'smalltalk', editableText: true },
  feature: { category: 'code', label: 'Gherkin', icon: 'shell', language: 'gherkin', editableText: true },

  // Data, XML, Config, Infra
  xml: { category: 'code', label: 'XML', icon: 'xml', language: 'xml', editableText: true },
  plist: { category: 'code', label: 'Property List', icon: 'xml', language: 'xml', editableText: true },
  xaml: { category: 'code', label: 'XAML', icon: 'xml', language: 'xml', editableText: true },
  csproj: { category: 'code', label: 'C# Project', icon: 'xml', language: 'xml', editableText: true },
  vbproj: { category: 'code', label: 'VB Project', icon: 'xml', language: 'xml', editableText: true },
  fsproj: { category: 'code', label: 'F# Project', icon: 'xml', language: 'xml', editableText: true },
  yaml: { category: 'code', label: 'YAML', icon: 'yaml', language: 'yaml', editableText: true },
  yml: { category: 'code', label: 'YAML', icon: 'yaml', language: 'yaml', editableText: true },
  toml: { category: 'code', label: 'TOML', icon: 'toml', language: 'ini', editableText: true },
  ini: { category: 'code', label: 'INI', icon: 'toml', language: 'ini', editableText: true },
  cfg: { category: 'code', label: 'Config', icon: 'toml', language: 'ini', editableText: true },
  conf: { category: 'code', label: 'Config', icon: 'toml', language: 'nginx', editableText: true },
  env: { category: 'code', label: 'Environment', icon: 'config', language: 'ini', editableText: true },
  properties: { category: 'code', label: 'Properties', icon: 'toml', language: 'properties', editableText: true },
  sql: { category: 'code', label: 'SQL', icon: 'sql', language: 'sql', editableText: true },
  graphql: { category: 'code', label: 'GraphQL', icon: 'yaml', language: 'graphql', editableText: true },
  gql: { category: 'code', label: 'GraphQL', icon: 'yaml', language: 'graphql', editableText: true },
  prisma: { category: 'code', label: 'Prisma', icon: 'sql', language: 'plaintext', editableText: true },
  proto: { category: 'code', label: 'Protobuf', icon: 'config', language: 'protobuf', editableText: true },
  thrift: { category: 'code', label: 'Thrift', icon: 'config', language: 'thrift', editableText: true },
  tf: { category: 'code', label: 'Terraform', icon: 'config', language: 'ini', editableText: true },
  tfvars: { category: 'code', label: 'Terraform Vars', icon: 'config', language: 'ini', editableText: true },
  hcl: { category: 'code', label: 'HCL', icon: 'config', language: 'ini', editableText: true },
  nix: { category: 'code', label: 'Nix', icon: 'config', language: 'nix', editableText: true },
  bzl: { category: 'code', label: 'Starlark', icon: 'python', language: 'python', editableText: true },
  star: { category: 'code', label: 'Starlark', icon: 'python', language: 'python', editableText: true },
  cmake: { category: 'code', label: 'CMake', icon: 'config', language: 'cmake', editableText: true },
  dockerfile: { category: 'code', label: 'Dockerfile', icon: 'docker', language: 'dockerfile', editableText: true },
  makefile: { category: 'code', label: 'Makefile', icon: 'config', language: 'makefile', editableText: true },
  http: { category: 'code', label: 'HTTP', icon: 'xml', language: 'http', editableText: true },
  lock: { category: 'text', label: 'Lockfile', icon: 'config', language: 'plaintext', editableText: true },

  // Audio / Video
  mp3: { ...AUDIO_SPEC, label: 'MP3 Audio' },
  wav: { ...AUDIO_SPEC, label: 'WAV Audio' },
  ogg: { ...AUDIO_SPEC, label: 'Ogg Audio' },
  oga: { ...AUDIO_SPEC, label: 'Ogg Audio' },
  flac: { ...AUDIO_SPEC, label: 'FLAC Audio' },
  m4a: { ...AUDIO_SPEC, label: 'M4A Audio' },
  m4b: { ...AUDIO_SPEC, label: 'M4B Audio' },
  aac: { ...AUDIO_SPEC, label: 'AAC Audio' },
  opus: { ...AUDIO_SPEC, label: 'Opus Audio' },
  weba: { ...AUDIO_SPEC, label: 'WebM Audio' },
  mp2: { ...AUDIO_SPEC, label: 'MP2 Audio' },
  aif: { ...AUDIO_SPEC, label: 'AIFF Audio' },
  aiff: { ...AUDIO_SPEC, label: 'AIFF Audio' },
  wma: { ...AUDIO_SPEC, label: 'WMA Audio' },

  mp4: { ...VIDEO_SPEC, label: 'MP4 Video' },
  webm: { ...VIDEO_SPEC, label: 'WebM Video' },
  mov: { ...VIDEO_SPEC, label: 'QuickTime Video' },
  mkv: { ...VIDEO_SPEC, label: 'MKV Video' },
  ogv: { ...VIDEO_SPEC, label: 'Ogg Video' },
  avi: { ...VIDEO_SPEC, label: 'AVI Video' },
  m4v: { ...VIDEO_SPEC, label: 'M4V Video' },
  mpg: { ...VIDEO_SPEC, label: 'MPEG Video' },
  mpeg: { ...VIDEO_SPEC, label: 'MPEG Video' },
  m2ts: { ...VIDEO_SPEC, label: 'AVCHD Video' },
  mxf: { ...VIDEO_SPEC, label: 'MXF Video' },
  wmv: { ...VIDEO_SPEC, label: 'WMV Video' },
  flv: { ...VIDEO_SPEC, label: 'Flash Video' },
  '3gp': { ...VIDEO_SPEC, label: '3GP Video' },

  // Archives
  zip: { ...ARCHIVE_SPEC, label: 'ZIP Archive' },
  jar: { ...ARCHIVE_SPEC, label: 'JAR Archive' },
  war: { ...ARCHIVE_SPEC, label: 'WAR Archive' },
  whl: { ...ARCHIVE_SPEC, label: 'Python Wheel' },
  epub: { ...ARCHIVE_SPEC, label: 'EPUB Book' },
  apk: { ...ARCHIVE_SPEC, label: 'APK Package' },
  tar: { ...ARCHIVE_SPEC, label: 'TAR Archive' },
  gz: { ...ARCHIVE_SPEC, label: 'GZIP Archive' },
  tgz: { ...ARCHIVE_SPEC, label: 'TGZ Archive' },
  bz2: { ...ARCHIVE_SPEC, label: 'BZIP2 Archive' },
  xz: { ...ARCHIVE_SPEC, label: 'XZ Archive' },
  '7z': { ...ARCHIVE_SPEC, label: '7-Zip Archive' },
  rar: { ...ARCHIVE_SPEC, label: 'RAR Archive' },

  // Databases & common binaries
  sqlite: { ...BINARY_SPEC, label: 'SQLite Database', icon: 'sql' },
  sqlite3: { ...BINARY_SPEC, label: 'SQLite Database', icon: 'sql' },
  db: { ...BINARY_SPEC, label: 'Database File', icon: 'sql' },
  wasm: { ...BINARY_SPEC, label: 'WebAssembly' },
  exe: { ...BINARY_SPEC, label: 'Executable' },
  dll: { ...BINARY_SPEC, label: 'Dynamic Library' },
  so: { ...BINARY_SPEC, label: 'Shared Library' },
  dylib: { ...BINARY_SPEC, label: 'Dynamic Library' },
  bin: BINARY_SPEC,
  dat: BINARY_SPEC,
  o: BINARY_SPEC,
  a: BINARY_SPEC,
  obj: BINARY_SPEC,
  class: { ...BINARY_SPEC, label: 'Java Class', icon: 'java' },
  pyc: { ...BINARY_SPEC, label: 'Python Bytecode', icon: 'python' },
  pyo: { ...BINARY_SPEC, label: 'Python Bytecode', icon: 'python' },
  parquet: { ...BINARY_SPEC, label: 'Parquet Data' },
  arrow: { ...BINARY_SPEC, label: 'Arrow Data' },
  iso: { ...BINARY_SPEC, label: 'Disk Image' },
  dmg: { ...BINARY_SPEC, label: 'Disk Image' },
  deb: { ...BINARY_SPEC, label: 'Debian Package' },
  rpm: { ...BINARY_SPEC, label: 'RPM Package' },
  ttf: { ...BINARY_SPEC, label: 'TrueType Font' },
  otf: { ...BINARY_SPEC, label: 'OpenType Font' },
  woff: { ...BINARY_SPEC, label: 'WOFF Font' },
  woff2: { ...BINARY_SPEC, label: 'WOFF2 Font' },
};

const EXACT_FILENAMES: Record<string, FileTypeSpec> = {
  dockerfile: { category: 'code', label: 'Dockerfile', icon: 'docker', language: 'dockerfile', editableText: true },
  makefile: { category: 'code', label: 'Makefile', icon: 'config', language: 'makefile', editableText: true },
  gnumakefile: { category: 'code', label: 'Makefile', icon: 'config', language: 'makefile', editableText: true },
  justfile: { category: 'code', label: 'Justfile', icon: 'config', language: 'makefile', editableText: true },
  'cmakelists.txt': { category: 'code', label: 'CMake', icon: 'config', language: 'cmake', editableText: true },
  gemfile: { category: 'code', label: 'Gemfile', icon: 'ruby', language: 'ruby', editableText: true },
  rakefile: { category: 'code', label: 'Rakefile', icon: 'ruby', language: 'ruby', editableText: true },
  podfile: { category: 'code', label: 'Podfile', icon: 'ruby', language: 'ruby', editableText: true },
  vagrantfile: { category: 'code', label: 'Vagrantfile', icon: 'ruby', language: 'ruby', editableText: true },
  jenkinsfile: { category: 'code', label: 'Jenkinsfile', icon: 'java', language: 'groovy', editableText: true },
  procfile: { category: 'code', label: 'Procfile', icon: 'config', language: 'yaml', editableText: true },
  caddyfile: { category: 'code', label: 'Caddyfile', icon: 'config', language: 'nginx', editableText: true },
  pkgbuild: { category: 'code', label: 'PKGBUILD', icon: 'shell', language: 'bash', editableText: true },
  '.bashrc': { category: 'code', label: 'Bash Config', icon: 'shell', language: 'bash', editableText: true },
  '.bash_profile': { category: 'code', label: 'Bash Profile', icon: 'shell', language: 'bash', editableText: true },
  '.bash_aliases': { category: 'code', label: 'Bash Aliases', icon: 'shell', language: 'bash', editableText: true },
  '.zshrc': { category: 'code', label: 'Zsh Config', icon: 'shell', language: 'bash', editableText: true },
  '.zshenv': { category: 'code', label: 'Zsh Env', icon: 'shell', language: 'bash', editableText: true },
  '.zprofile': { category: 'code', label: 'Zsh Profile', icon: 'shell', language: 'bash', editableText: true },
  '.profile': { category: 'code', label: 'Shell Profile', icon: 'shell', language: 'bash', editableText: true },
  '.kshrc': { category: 'code', label: 'Ksh Config', icon: 'shell', language: 'bash', editableText: true },
  '.gitignore': { category: 'code', label: 'Git Ignore', icon: 'config', language: 'ini', editableText: true },
  '.gitattributes': { category: 'code', label: 'Git Attributes', icon: 'config', language: 'ini', editableText: true },
  '.gitmodules': { category: 'code', label: 'Git Modules', icon: 'config', language: 'ini', editableText: true },
  '.dockerignore': { category: 'code', label: 'Docker Ignore', icon: 'docker', language: 'ini', editableText: true },
  '.editorconfig': { category: 'code', label: 'EditorConfig', icon: 'config', language: 'ini', editableText: true },
  '.npmrc': { category: 'code', label: 'npm Config', icon: 'config', language: 'ini', editableText: true },
  '.nvmrc': { category: 'text', label: 'nvm Version', icon: 'config', language: 'plaintext', editableText: true },
  '.eslintrc': { category: 'json', label: 'ESLint Config', icon: 'config', language: 'json', editableText: true },
  '.prettierrc': { category: 'json', label: 'Prettier Config', icon: 'config', language: 'json', editableText: true },
  '.htaccess': { category: 'code', label: 'Apache Config', icon: 'config', language: 'apache', editableText: true },
  '.env': { category: 'code', label: 'Environment', icon: 'config', language: 'ini', editableText: true },
  '.env.local': { category: 'code', label: 'Environment', icon: 'config', language: 'ini', editableText: true },
  '.env.example': { category: 'code', label: 'Environment', icon: 'config', language: 'ini', editableText: true },
  license: { category: 'text', label: 'License', icon: 'text', language: 'plaintext', editableText: true },
  readme: { category: 'text', label: 'README', icon: 'text', language: 'plaintext', editableText: true },
  changelog: { category: 'text', label: 'Changelog', icon: 'text', language: 'plaintext', editableText: true },
  authors: { category: 'text', label: 'Authors', icon: 'text', language: 'plaintext', editableText: true },
  notice: { category: 'text', label: 'Notice', icon: 'text', language: 'plaintext', editableText: true },
  version: { category: 'text', label: 'Version', icon: 'text', language: 'plaintext', editableText: true },
  codeowners: { category: 'text', label: 'CODEOWNERS', icon: 'config', language: 'plaintext', editableText: true },
};

const DEFAULT_SPEC: FileTypeSpec = {
  category: 'text',
  label: 'File',
  icon: 'file',
};

export function fileLeafName(pathOrName: string): string {
  const clean = pathOrName.split(/[?#]/)[0];
  return (clean.split(/[\\/]/).pop() ?? clean).toLowerCase();
}

export function fileExt(pathOrName: string): string {
  const leaf = fileLeafName(pathOrName);
  const dot = leaf.lastIndexOf('.');
  if (dot <= 0 || dot === leaf.length - 1) return '';
  return leaf.slice(dot + 1);
}

function specFromMime(mimeType?: string | null): FileTypeSpec | null {
  if (!mimeType) return null;
  const mime = mimeType.trim().toLowerCase().split(';')[0];
  if (mime === 'application/pdf') return PDF_SPEC;
  if (mime === 'image/svg+xml') return EXT_SPECS.svg;
  if (mime.startsWith('image/')) return IMAGE_SPEC;
  if (mime.startsWith('audio/')) return AUDIO_SPEC;
  if (mime.startsWith('video/')) return VIDEO_SPEC;
  if (mime === 'text/markdown') return EXT_SPECS.md;
  if (mime === 'text/html') return EXT_SPECS.html;
  if (mime === 'text/csv') return EXT_SPECS.csv;
  if (mime === 'text/tab-separated-values') return EXT_SPECS.tsv;
  if (/^application\/(?:[\w.+-]+\+)?json$/.test(mime)) return EXT_SPECS.json;
  if (mime === 'application/msword' || mime === 'application/rtf' || mime === 'text/rtf'
    || mime.includes('wordprocessingml') || mime === 'application/vnd.oasis.opendocument.text') {
    return WORD_SPEC;
  }
  if (mime === 'application/vnd.ms-excel' || mime.includes('spreadsheetml')
    || mime === 'application/vnd.oasis.opendocument.spreadsheet'
    || mime === 'application/vnd.ms-excel.sheet.binary.macroenabled.12') {
    return EXCEL_SPEC;
  }
  if (mime === 'application/vnd.ms-powerpoint' || mime.includes('presentationml')
    || mime === 'application/vnd.oasis.opendocument.presentation') {
    return PPT_SPEC;
  }
  if (mime === 'application/zip' || mime === 'application/java-archive' || mime === 'application/epub+zip') {
    return ARCHIVE_SPEC;
  }
  return null;
}

export function lookupFileSpec(pathOrName?: string | null, mimeType?: string | null): FileTypeSpec {
  const mimeSpec = specFromMime(mimeType);
  if (mimeSpec) return mimeSpec;
  if (!pathOrName) return DEFAULT_SPEC;
  const leaf = fileLeafName(pathOrName);
  if (EXACT_FILENAMES[leaf]) return EXACT_FILENAMES[leaf];
  if (leaf.startsWith('dockerfile.') || leaf.endsWith('.dockerfile')) return EXACT_FILENAMES.dockerfile;
  if (leaf.startsWith('docker-compose.')) return { category: 'code', label: 'Docker Compose', icon: 'docker', language: 'yaml', editableText: true };
  if (leaf.startsWith('.env.')) return EXACT_FILENAMES['.env'];
  if (leaf.startsWith('.eslintrc')) return EXACT_FILENAMES['.eslintrc'];
  if (leaf.startsWith('.prettierrc')) return EXACT_FILENAMES['.prettierrc'];
  const ext = fileExt(pathOrName);
  return (ext && EXT_SPECS[ext]) || DEFAULT_SPEC;
}

/**
 * Determine whether a workspace file should open in the universal magic-byte
 * previewer first (images, office docs, audio, video, archives, binaries, and
 * unrecognized extensions) vs straight into the editable `FileEditor`.
 *
 * Even files routed to `FileEditor` automatically fall back to
 * `UniversalFileViewer` if `editor_read` sees binary, UTF-16, or > 2 MiB data.
 */
export function shouldOpenInUniversalViewer(pathOrName: string): boolean {
  const spec = lookupFileSpec(pathOrName);
  if (spec.category === 'pdf') return false;
  if (spec.editableText === true) return false;
  return true;
}

export function registryLanguageFromPath(path?: string | null): string | null {
  if (!path) return null;
  const spec = lookupFileSpec(path);
  return spec.language ?? null;
}

export function registryHasCodeMirror(pathOrName: string): boolean {
  return Boolean(lookupFileSpec(pathOrName).codeMirror);
}

export function registryIconKind(path: string): FileIconKind {
  const leaf = fileLeafName(path);
  if (/\.(test|spec)\.(tsx|jsx)$/.test(leaf)) return 'react-test';
  if (leaf.endsWith('.lock')) return 'config';
  return lookupFileSpec(path).icon;
}

/** Extensions safe for inline file mention auto-linking in assistant messages. */
export const REGISTRY_LINKABLE_EXTENSIONS: readonly string[] = Object.keys(EXT_SPECS).filter(
  ext => ext.length >= 2 && !['out', 'me', 'in'].includes(ext),
);

/** Known extensions recognized inside slash paths (includes 1-letter ones like .c/.h/.r/.d/.s/.v/.m). */
export const REGISTRY_PATH_EXTENSIONS: readonly string[] = Object.keys(EXT_SPECS);
