import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export type FormatStatus = 'formatted' | 'syntax_error' | 'unavailable' | 'timeout' | 'empty'

export interface FormatDiagnostic {
  tool: string
  line?: number
  column?: number
  message: string
}

export interface FormatResult {
  ok: boolean
  status: FormatStatus
  formatted: string
  engine: string
  /**
   * M58 (milestones/M58.md acceptance criterion): "Missing tool yields a
   * helpful install hint, not an error." Set on `status: 'unavailable'`
   * with the first candidate engine's install command, so callers render
   * guidance instead of a dead end.
   */
  installHint?: string
  diagnostic?: FormatDiagnostic
  diagnostics?: FormatDiagnostic[]
}

export interface FormatterSpec {
  engine: string
  binName: string
  args: (filename: string) => string[]
  allowNonZeroWithStdout?: boolean
  /**
   * M57: `fix` specs rewrite the document in place (linters run with an
   * autofix flag); `format` specs never do. The default chain keeps today's
   * order; an explicit `mode: 'fix'` request runs ONLY fixers and
   * `mode: 'format'` runs only formatters — autofix happens only on
   * explicit request (quoted scope: "Separate `format` from `fix` modes;
   * autofix only on explicit request").
   */
  mode?: 'format' | 'fix'
}

const OXFMT_EXTS = new Set([
  'ts',
  'tsx',
  'js',
  'jsx',
  'mjs',
  'cjs',
  'mts',
  'cts',
  'json',
  'jsonc',
  'yaml',
  'yml',
  'html',
  'css',
  'scss',
  'less',
  'md',
  'mdx',
  'graphql',
  'gql',
  'vue',
  'svelte',
  'astro',
])

const CLANG_FORMAT_EXTS = new Set([
  'c',
  'h',
  'cpp',
  'hpp',
  'cc',
  'cxx',
  'hh',
  'm',
  'mm',
  'cs',
  'proto',
])

export const LANG_TO_EXT: Record<string, string> = {
  typescript: 'ts',
  ts: 'ts',
  tsx: 'tsx',
  javascript: 'js',
  js: 'js',
  jsx: 'jsx',
  python: 'py',
  python3: 'py',
  py: 'py',
  pyi: 'pyi',
  rust: 'rs',
  rs: 'rs',
  go: 'go',
  golang: 'go',
  json: 'json',
  jsonc: 'jsonc',
  yaml: 'yml',
  yml: 'yml',
  toml: 'toml',
  html: 'html',
  css: 'css',
  scss: 'scss',
  less: 'less',
  markdown: 'md',
  md: 'md',
  mdx: 'mdx',
  graphql: 'graphql',
  vue: 'vue',
  svelte: 'svelte',
  astro: 'astro',
  bash: 'sh',
  sh: 'sh',
  shell: 'sh',
  zsh: 'sh',
  c: 'c',
  cpp: 'cpp',
  'c++': 'cpp',
  cxx: 'cxx',
  cc: 'cc',
  objc: 'm',
  'objective-c': 'm',
  java: 'java',
  csharp: 'cs',
  'c#': 'cs',
  cs: 'cs',
  proto: 'proto',
  protobuf: 'proto',
  sql: 'sql',
  postgres: 'sql',
  postgresql: 'sql',
  mysql: 'sql',
  sqlite: 'sql',
  terraform: 'tf',
  tf: 'tf',
  hcl: 'hcl',
  nix: 'nix',
  lua: 'lua',
  zig: 'zig',
  swift: 'swift',
  kotlin: 'kt',
  kt: 'kt',
  kts: 'kts',
  php: 'php',
  rb: 'rb',
  ruby: 'rb',
  dart: 'dart',
  // M58 (milestones/M58.md): the expanded language set maps fence tags to
  // resolving extensions even where no native formatter exists — the
  // capability matrix and the format.code route both answer with the
  // fallback hint instead of an unmapped-language error.
  clojure: 'clj',
  clj: 'clj',
  cljs: 'clj',
  elixir: 'ex',
  ex: 'ex',
  exs: 'exs',
  haskell: 'hs',
  hs: 'hs',
  ini: 'ini',
  cfg: 'ini',
  conf: 'ini',
  properties: 'ini',
  julia: 'jl',
  jl: 'jl',
  scala: 'scala',
  sc: 'scala',
  makefile: 'makefile',
  make: 'makefile',
  mk: 'makefile',
  ocaml: 'ml',
  ml: 'ml',
  mli: 'mli',
  fsharp: 'fs',
  fs: 'fs',
  perl: 'pl',
  pl: 'pl',
  pm: 'pm',
  powershell: 'ps1',
  ps1: 'ps1',
  ps: 'ps1',
  pwsh: 'ps1',
  solidity: 'sol',
  sol: 'sol',
  xml: 'xml',
  xhtml: 'xml',
  xsd: 'xml',
  r: 'r',
  dockerfile: 'dockerfile',
  docker: 'dockerfile',
}

const FORMATTER_SPECS_BY_EXT: Record<string, FormatterSpec[]> = {
  toml: [{ engine: 'taplo', binName: 'taplo', args: () => ['format', '-'] }],
  py: [
    {
      engine: 'ruff',
      binName: 'ruff',
      args: (filename) => ['format', '--stdin-filename', filename, '-'],
    },
  ],
  pyi: [
    {
      engine: 'ruff',
      binName: 'ruff',
      args: (filename) => ['format', '--stdin-filename', filename, '-'],
    },
  ],
  rs: [
    {
      engine: 'rustfmt',
      binName: 'rustfmt',
      args: () => ['--emit', 'stdout', '--edition', '2024'],
    },
  ],
  go: [{ engine: 'gofmt', binName: 'gofmt', args: () => [] }],
  sh: [{ engine: 'shfmt', binName: 'shfmt', args: () => ['-i', '2', '-'] }],
  bash: [{ engine: 'shfmt', binName: 'shfmt', args: () => ['-i', '2', '-'] }],
  zsh: [{ engine: 'shfmt', binName: 'shfmt', args: () => ['-i', '2', '-'] }],
  sql: [
    { engine: 'sleek', binName: 'sleek', args: () => [] },
    {
      engine: 'sqruff',
      binName: 'sqruff',
      args: (filename) => ['fix', '--stdin-filename', filename, '-'],
      mode: 'fix',
    },
    { engine: 'pg_format', binName: 'pg_format', args: () => ['-'] },
  ],
  tf: [
    { engine: 'tofu', binName: 'tofu', args: () => ['fmt', '-'] },
    { engine: 'terraform', binName: 'terraform', args: () => ['fmt', '-'] },
  ],
  tfvars: [
    { engine: 'tofu', binName: 'tofu', args: () => ['fmt', '-'] },
    { engine: 'terraform', binName: 'terraform', args: () => ['fmt', '-'] },
  ],
  hcl: [
    { engine: 'tofu', binName: 'tofu', args: () => ['fmt', '-'] },
    { engine: 'terraform', binName: 'terraform', args: () => ['fmt', '-'] },
  ],
  nix: [
    { engine: 'alejandra', binName: 'alejandra', args: () => ['--quiet'] },
    { engine: 'nixfmt', binName: 'nixfmt', args: () => [] },
  ],
  lua: [{ engine: 'stylua', binName: 'stylua', args: () => ['-'] }],
  zig: [{ engine: 'zig', binName: 'zig', args: () => ['fmt', '--stdin'] }],
  swift: [
    { engine: 'swift-format', binName: 'swift-format', args: () => ['format'] },
    {
      engine: 'swiftformat',
      binName: 'swiftformat',
      args: (filename) => ['stdin', '--stdinpath', filename],
    },
  ],
  kt: [{ engine: 'ktfmt', binName: 'ktfmt', args: () => ['-'] }],
  kts: [{ engine: 'ktfmt', binName: 'ktfmt', args: () => ['-'] }],
  php: [
    {
      engine: 'mago',
      binName: 'mago',
      args: (filename) => ['format', '--stdin-input', '--stdin-filepath', filename],
    },
    { engine: 'pretty-php', binName: 'pretty-php', args: () => [] },
    {
      engine: 'php-cs-fixer',
      binName: 'php-cs-fixer',
      args: () => ['fix', '--using-cache=no', '--quiet', '-'],
      mode: 'fix',
    },
  ],
  rb: [
    { engine: 'rubyfmt', binName: 'rubyfmt', args: () => [] },
    {
      engine: 'standardrb',
      binName: 'standardrb',
      args: (filename) => ['--stdin', filename, '--fix', '--format', 'quiet', '--stderr'],
      allowNonZeroWithStdout: true,
      mode: 'fix',
    },
    {
      engine: 'rubocop',
      binName: 'rubocop',
      args: (filename) => [
        '--stdin',
        filename,
        '-a',
        '--except',
        'Style/FrozenStringLiteralComment',
        '--format',
        'quiet',
        '--stderr',
      ],
      allowNonZeroWithStdout: true,
      mode: 'fix',
    },
  ],
  dart: [
    { engine: 'dart', binName: 'dart', args: () => ['format', '--output=show', '--summary=none'] },
  ],
  md: [{ engine: 'rumdl', binName: 'rumdl', args: () => ['fmt', '--silent', '-'] }],
  yaml: [{ engine: 'yamlfmt', binName: 'yamlfmt', args: () => ['-in'] }],
  java: [
    { engine: 'google-java-format', binName: 'google-java-format', args: () => ['-'] },
    {
      engine: 'clang-format',
      binName: 'clang-format',
      args: (filename) => ['--assume-filename=' + filename],
    },
  ],
  // M58 (milestones/M58.md scope task 1): native chains for the expanded
  // language set — every engine here ships a pin-able binary (the CI
  // strict-formatter job installs ormolu/elm-format/cljstyle from pinned
  // releases and xmllint/perltidy from the distro, see
  // .github/workflows/ci.yml).
  xml: [{ engine: 'xmllint', binName: 'xmllint', args: () => ['--format', '-'] }],
  hs: [
    {
      engine: 'ormolu',
      binName: 'ormolu',
      args: (filename) => ['--stdin-input-file', filename],
    },
  ],
  elm: [{ engine: 'elm-format', binName: 'elm-format', args: () => ['--stdin', '--yes'] }],
  clj: [{ engine: 'cljstyle', binName: 'cljstyle', args: () => ['pipe'] }],
  pl: [{ engine: 'perltidy', binName: 'perltidy', args: () => ['-se'] }],
  pm: [{ engine: 'perltidy', binName: 'perltidy', args: () => ['-se'] }],
}

interface BinaryCacheEntry {
  value: string | null
  at: number
}

const binaryPathCache = new Map<string, BinaryCacheEntry>()
// BUG-17 (M0): negative results used to be cached forever, so a formatter
// installed after the bridge started was never found. Misses expire after
// 30 s (positive hits keep the resolved path for the process lifetime).
const BINARY_CACHE_TTL_MS = 30_000
let binaryCacheTtlMs = BINARY_CACHE_TTL_MS

/** Test seam: shrink/restore the negative-cache TTL (default 30 s). */
export function setBinaryCacheTtlForTests(ms: number): void {
  binaryCacheTtlMs = ms
}

export function resetBinaryPathCacheForTests(): void {
  binaryPathCache.clear()
}

let searchDirsOverride: string[] | null = null

/**
 * Test seam: pin the binary search path. The real list always appends host
 * fallbacks (homebrew, cargo, …), so a suite that needs a formatter to be
 * ABSENT cannot rely on PATH alone on a developer machine.
 */
export function setBinarySearchDirsForTests(dirs: string[] | null): void {
  searchDirsOverride = dirs
  binaryPathCache.clear()
}

function getSearchDirs(): string[] {
  if (searchDirsOverride !== null) return [...searchDirsOverride]
  const home = os.homedir()
  const here = path.dirname(fileURLToPath(import.meta.url))
  const rootNodeBin = path.resolve(here, '..', '..', '..', 'node_modules', '.bin')
  const localNodeBin = path.resolve(here, '..', '..', 'extension', 'node_modules', '.bin')
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean)

  const gemDirs: string[] = []
  for (const gemRoot of [
    path.join(home, '.gem', 'ruby'),
    path.join(home, '.local', 'share', 'gem', 'ruby'),
  ]) {
    try {
      for (const ver of fs.readdirSync(gemRoot)) {
        gemDirs.push(path.join(gemRoot, ver, 'bin'))
      }
    } catch {
      // PAT-04 (M5): a gem root that does not exist on this machine simply
      // contributes no directories to the search path.
    }
  }
  const fallbackDirs = [
    ...gemDirs,
    rootNodeBin,
    localNodeBin,
    path.join(home, '.local', 'bin'),
    path.join(home, '.cargo', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin',
  ]
  return Array.from(new Set([...pathDirs, ...fallbackDirs]))
}

async function resolveBinary(binName: string): Promise<string | null> {
  const entry = binaryPathCache.get(binName)
  // Positive hits keep the resolved path for the process lifetime; only
  // misses (null) expire — BUG-17: a formatter installed after start must
  // eventually be found.
  if (entry && (entry.value !== null || Date.now() - entry.at < binaryCacheTtlMs)) {
    return entry.value
  }
  if (entry) binaryPathCache.delete(binName)
  // M57 (quoted scope: "Windows `.cmd` shims"): every candidate suffix is
  // tried (`.exe`, then the npm `.cmd` shim, then the bare name).
  for (const dir of getSearchDirs()) {
    for (const candidateName of binaryCandidateNames(binName)) {
      const candidate = path.join(dir, candidateName)
      try {
        await fs.promises.access(candidate, fs.constants.X_OK)
        binaryPathCache.set(binName, { value: candidate, at: Date.now() })
        return candidate
      } catch {
        // PAT-04 (M5): a miss in one search dir moves on to the next; the
        // negative result is owned by the BUG-17 TTL cache.
      }
    }
  }
  try {
    const lookupCmd = process.platform === 'win32' ? 'where' : 'which'
    const { stdout } = await execFileAsync(lookupCmd, [binName], { timeout: 800 })
    const found =
      stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(Boolean) || null
    binaryPathCache.set(binName, { value: found, at: Date.now() })
    return found
  } catch {
    binaryPathCache.set(binName, { value: null, at: Date.now() })
    return null
  }
}

export function resolveTargetExtension(langOrExt: string, filenameHint?: string): string {
  const cleanKey = (langOrExt || '').trim().toLowerCase().replace(/^\./, '')
  const hintExt = filenameHint ? path.extname(filenameHint).toLowerCase().replace(/^\./, '') : ''
  // BUG-29 (M0): plain-object lookups inherit Object.prototype —
  // LANG_TO_EXT['constructor'] returned a function and ['__proto__'] an
  // object. Own-property checks only.
  const mapped = Object.hasOwn(LANG_TO_EXT, cleanKey) ? LANG_TO_EXT[cleanKey] : ''
  return hintExt || mapped || cleanKey || 'txt'
}

/**
 * M57: the candidate chain, optionally filtered by mode. `undefined` (the
 * default) keeps the documented chain order unchanged; `'fix'` returns only
 * fixer specs and `'format'` only formatters, so an explicit format request
 * can never autofix and an explicit fix request never runs a pure formatter.
 */
export function getCandidateSpecs(ext: string, mode?: 'format' | 'fix'): FormatterSpec[] {
  let specs: FormatterSpec[]
  if (OXFMT_EXTS.has(ext)) {
    specs = [
      {
        engine: 'oxfmt',
        binName: 'oxfmt',
        args: (filename) => ['--stdin-filepath', filename],
      },
      {
        engine: 'biome',
        binName: 'biome',
        args: (filename) => ['format', '--stdin-file-path', filename],
      },
    ]
  } else if (CLANG_FORMAT_EXTS.has(ext)) {
    specs = [
      {
        engine: 'clang-format',
        binName: 'clang-format',
        args: (filename) => [`--assume-filename=${filename}`],
      },
    ]
  } else {
    // BUG-29 (M0): `FORMATTER_SPECS_BY_EXT[ext]` returned Object.prototype
    // members for keys like `constructor`/`__proto__`; own-property check only.
    specs = Object.hasOwn(FORMATTER_SPECS_BY_EXT, ext) ? (FORMATTER_SPECS_BY_EXT[ext] ?? []) : []
  }
  if (mode === undefined) return specs
  return specs.filter((spec) => (spec.mode ?? 'format') === mode)
}

// ---------------------------------------------------------------------------
// M58 — install hints and the formatter coverage registry. "Missing tool
// yields a helpful install hint, not an error" (milestones/M58.md): every
// engine a spec names resolves to a human install command, and the chain
// attaches the first candidate's hint to the `unavailable` result. The
// coverage rows mirror the highlight registry's languageCoverageMatrix()
// and feed the generated capability matrix (docs/languages.md).
// ---------------------------------------------------------------------------

/**
 * Install commands per engine. The completeness contract (every engine in
 * a spec row has an entry) is pinned by
 * packages/bridge/test/formatter-m58.unit.test.ts.
 */
export const INSTALL_HINTS: Record<string, string> = {
  alejandra:
    'Install alejandra: download a pinned release from github.com/kamadorueda/alejandra/releases',
  biome: 'Install biome: npm install -g @biomejs/biome',
  'clang-format': 'Install clang-format: apt install clang-format (or brew install clang-format)',
  cljstyle:
    'Install cljstyle: download a pinned release from github.com/greglook/cljstyle/releases',
  dart: 'Install dart: https://dart.dev/get-dart',
  'elm-format':
    'Install elm-format: download a pinned release from github.com/avh4/elm-format/releases',
  'google-java-format': 'Install google-java-format: npm install -g google-java-format',
  gofmt: 'Install gofmt: install Go from https://golang.org/dl',
  ktfmt: 'Install ktfmt: https://github.com/facebookincubator/ktfmt',
  mago: 'Install mago: download a pinned release from github.com/carbon-php/mago/releases',
  nixfmt: 'Install nixfmt: nix-env -iA nixpkgs.nixfmt-rfc-style',
  oxfmt: 'Install oxfmt: npm install -g oxfmt',
  pg_format: 'Install pg_format: apt install postgresql-contrib (pgFormatter)',
  'php-cs-fixer':
    'Install php-cs-fixer: download a pinned release from github.com/PHP-CS-Fixer/PHP-CS-Fixer/releases',
  'pretty-php': 'Install pretty-php: npm install -g pretty-php',
  perltidy: 'Install perltidy: apt install perltidy (or brew install perltidy)',
  rubocop: 'Install rubocop: gem install rubocop',
  rubyfmt:
    'Install rubyfmt: download a pinned release from github.com/fables-tales/rubyfmt/releases',
  ruff: 'Install ruff: pip install ruff',
  rustfmt: 'Install rustfmt: rustup component add rustfmt',
  shfmt: 'Install shfmt: go install mvdan.cc/sh/v3/cmd/shfmt@latest',
  sleek: 'Install sleek: go install github.com/karriere-at/sleek@latest',
  sqruff: 'Install sqruff: pip install sqruff',
  standardrb: 'Install standardrb: gem install standard',
  stylua: 'Install stylua: download a pinned release from github.com/JohnnyMorganz/StyLua/releases',
  'swift-format': 'Install swift-format: https://github.com/swiftlang/swift-format',
  swiftformat: 'Install swiftformat: https://github.com/nicklockwood/Swiftformat',
  taplo: 'Install taplo: npm install -g @taplo/cli',
  terraform: 'Install terraform: https://developer.hashicorp.com/terraform/install',
  tofu: 'Install tofu: https://opentofu.org/docs/intro/install/',
  xmllint: 'Install xmllint: apt install libxml2-utils (or brew install libxml2)',
  yamlfmt: 'Install yamlfmt: go install github.com/google/yamlfmt/cmd/yamlfmt@latest',
  zig: 'Install zig: download a pinned release from ziglang.org/download',
  ormolu: 'Install ormolu: download a pinned release from github.com/tweag/ormolu/releases',
  rumdl: 'Install rumdl: pip install rumdl',
}

/** The hint for one engine, composed into a full sentence. */
export function installHintFor(engine: string): string {
  const command = Object.hasOwn(INSTALL_HINTS, engine) ? INSTALL_HINTS[engine] : ''
  if (!command) return ''
  return command.startsWith('Install') ? command : 'Install ' + engine + ': ' + command
}

/** Canonical language rows the capability matrix lists (sorted, unique). */
export interface FormatterCoverageRow {
  language: string
  ext: string
  engines: readonly string[]
}

const FORMATTER_COVERAGE_LANGUAGES: ReadonlyArray<{ language: string; ext: string }> = [
  { language: 'astro', ext: 'astro' },
  { language: 'bash', ext: 'sh' },
  { language: 'c', ext: 'c' },
  { language: 'clojure', ext: 'clj' },
  { language: 'cpp', ext: 'cpp' },
  { language: 'csharp', ext: 'cs' },
  { language: 'css', ext: 'css' },
  { language: 'dart', ext: 'dart' },
  { language: 'elixir', ext: 'ex' },
  { language: 'elm', ext: 'elm' },
  { language: 'fsharp', ext: 'fs' },
  { language: 'go', ext: 'go' },
  { language: 'graphql', ext: 'graphql' },
  { language: 'haskell', ext: 'hs' },
  { language: 'html', ext: 'html' },
  { language: 'ini', ext: 'ini' },
  { language: 'java', ext: 'java' },
  { language: 'javascript', ext: 'js' },
  { language: 'json', ext: 'json' },
  { language: 'kotlin', ext: 'kt' },
  { language: 'less', ext: 'less' },
  { language: 'lua', ext: 'lua' },
  { language: 'markdown', ext: 'md' },
  { language: 'nix', ext: 'nix' },
  { language: 'objc', ext: 'm' },
  { language: 'ocaml', ext: 'ml' },
  { language: 'perl', ext: 'pl' },
  { language: 'php', ext: 'php' },
  { language: 'protobuf', ext: 'proto' },
  { language: 'python', ext: 'py' },
  { language: 'ruby', ext: 'rb' },
  { language: 'rust', ext: 'rs' },
  { language: 'scala', ext: 'scala' },
  { language: 'scss', ext: 'scss' },
  { language: 'solidity', ext: 'sol' },
  { language: 'sql', ext: 'sql' },
  { language: 'swift', ext: 'swift' },
  { language: 'terraform', ext: 'tf' },
  { language: 'toml', ext: 'toml' },
  { language: 'typescript', ext: 'ts' },
  { language: 'xml', ext: 'xml' },
  { language: 'yaml', ext: 'yml' },
  { language: 'zig', ext: 'zig' },
]

/**
 * The formatter twin of the highlight registry's languageCoverageMatrix():
 * one row per canonical language whose extension resolves to a candidate
 * chain, engines in documented chain order. Feeds the generated
 * capability matrix (docs/languages.md, docs-match-code).
 */
export function formatterCoverageMatrix(): FormatterCoverageRow[] {
  return FORMATTER_COVERAGE_LANGUAGES.map(({ language, ext }) => ({
    language,
    ext,
    engines: getCandidateSpecs(ext).map((spec) => spec.engine),
  })).filter((row) => row.engines.length > 0)
}

// ---------------------------------------------------------------------------
// M57 — the exit taxonomy ("Per-tool exit classification table (usage
// error, syntax error, success, crash)") and the Windows tree-kill seam.
// ---------------------------------------------------------------------------

export type ExitClass = 'success' | 'usage-error' | 'syntax-error' | 'crash'

/**
 * Usage-error stderr patterns. A tool that rejects its own arguments (an
 * old rustfmt without `--edition`, an unknown flag) cannot run at all —
 * BUG-11 generalized: this applies regardless of the exit code, so
 * "rustfmt missing-edition" (exit 1) is no longer blamed on user code
 * (quoted acceptance: "rustfmt missing-edition no longer reported as
 * syntax error").
 */
const USAGE_ERROR_PATTERNS: RegExp =
  /unknown option|unrecognized option|unknown argument|unexpected argument|invalid option|no such option|unknown flag|unrecognized flag|invalid value.*--edition|edition/i

/** Crash exit codes: signal-style exits (128+n) and the null exit (signal). */
function isCrashExit(exitCode: number | null): boolean {
  if (exitCode === null) return true
  return exitCode >= 128
}

/**
 * The per-tool classification table (quoted scope: "Per-tool exit
 * classification table (usage error, syntax error, success, crash)").
 * Entries refine the shared defaults for tools whose stderr says something
 * distinctive; a tool without an entry runs on the shared patterns.
 */
export const EXIT_TAXONOMY: Record<string, { usageError?: RegExp; crash?: RegExp }> = {
  rustfmt: { usageError: /unrecognized option|invalid value .* --edition|missing edition/i },
  taplo: { usageError: /unrecognized option/i },
  biome: { usageError: /unrecognized option|invalid --/i },
}

/**
 * The M57 exit classification. `exitCode === null` means the child died by
 * signal (a crash of the tool, never a property of the user's code);
 * exit codes ≥ 128 follow the shell signal convention.
 */
export function classifyExit(tool: string, exitCode: number | null, stderr: string): ExitClass {
  if (exitCode === 0) return 'success'
  const policy = Object.hasOwn(EXIT_TAXONOMY, tool) ? EXIT_TAXONOMY[tool] : undefined
  if (policy?.usageError?.test(stderr) ?? false) return 'usage-error'
  if (USAGE_ERROR_PATTERNS.test(stderr)) return 'usage-error'
  if (policy?.crash?.test(stderr) ?? false) return 'crash'
  if (isCrashExit(exitCode)) return 'crash'
  return 'syntax-error'
}

/**
 * M57 (quoted scope: "Kill the whole process group (Windows job object) on
 * timeout"): on Windows a POSIX process group does not exist — `taskkill
 * /T /F` reaps the whole child tree through the OS, which is the native
 * job-tree equivalent available to a dependency-free bridge.
 */
export function windowsTreeKillArgs(pid: number): string[] {
  return ['taskkill', '/pid', String(pid), '/T', '/F']
}

/**
 * M57 (quoted scope: "Windows `.cmd` shims"): npm global installs expose
 * `.cmd`/`.bat` shims on Windows; Node refuses to spawn them without a
 * shell since v20, so resolution tries every candidate suffix and the run
 * wraps shell-requiring paths.
 */
export function binaryCandidateNames(
  binName: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  if (platform === 'win32') return [binName + '.exe', binName + '.cmd', binName]
  return [binName]
}

/** True for paths Node can only spawn through a shell (`.cmd`/`.bat`). */
export function needsShellWrapper(resolvedPath: string): boolean {
  return /\.(cmd|bat)$/i.test(resolvedPath)
}

// --- M57 tool-version capture (cache-key ingredient + diagnostics). -------

const toolVersionCache = new Map<string, string>()

/** Test seam: clear the captured tool versions. */
export function resetToolVersionCacheForTests(): void {
  toolVersionCache.clear()
}

function stripAnsi(text: string): string {
  const esc = String.fromCodePoint(27)
  return text.replaceAll(new RegExp(esc + '\\[[0-9;]*[A-Za-z]', 'g'), '')
}

interface ProcessRunOutcome {
  kind: 'formatted' | 'syntax_error' | 'timeout' | 'spawn_error' | 'unavailable' | 'crash'
  stdout: string
  stderr: string
}

export function isPureDecorationLine(line: string): boolean {
  // BUG-10 (M0): the class used to close at the first `]` (`…=[]0-9]+`), so
  // digits were NOT decoration and the literal text `0-9]` was matched
  // instead. The closing `]` is escaped and the digit range moved inside.
  const stripped = line.replace(/[\s:|│·╭┌╮┐╯┘╰└─~^\-_=[\]0-9]+/g, '').trim()
  return stripped.length === 0
}

function parseOxcBoxDiagnostics(clean: string, tool: string): FormatDiagnostic[] {
  const lines = clean.split(/\r?\n/)
  const results: FormatDiagnostic[] = []
  const seen = new Set<string>()

  for (let i = 0; i < lines.length; i++) {
    const locMatch = lines[i].match(/(?:\[[^\]\r\n]+:(\d+):(\d+)\]|-->\s*\S+:(\d+):(\d+))/)
    if (!locMatch) continue

    const lineNum = Number(locMatch.at(1) ?? locMatch.at(3))
    const colNum = Number(locMatch.at(2) ?? locMatch.at(4))

    let headline = ''
    for (let j = i - 1; j >= Math.max(0, i - 4); j--) {
      const prev = lines[j].trim()
      if (!prev || isPureDecorationLine(prev)) continue
      const cleanedPrev = prev.replace(/^(?:[×xX✘✗]\s*|error(?:\[[^\]]+\])?:\s*)/i, '').trim()
      if (cleanedPrev) {
        headline = cleanedPrev
        break
      }
    }

    let helpText = ''
    for (let k = i + 1; k < Math.min(lines.length, i + 12); k++) {
      const next = lines[k].trim()
      if (
        /^(?:[╭┌][─-]*\[|-->\s*)/.test(next) ||
        /^(?:[×xX✘✗]\s+|error(?:\[[^\]]+\])?:\s*)/i.test(next)
      )
        break
      const helpMatch = next.match(/^help:\s*(.+)$/i)
      if (helpMatch) {
        helpText = helpMatch[1].trim()
        break
      }
    }

    const fullMsg = headline
      ? helpText
        ? headline + '\nhelp: ' + helpText
        : headline
      : helpText || 'Syntax error'

    const key = String(lineNum) + ':' + String(colNum) + ':' + fullMsg
    if (!seen.has(key)) {
      seen.add(key)
      results.push({
        tool,
        line: lineNum > 0 ? lineNum : undefined,
        column: colNum > 0 ? colNum : undefined,
        message: fullMsg,
      })
    }
  }

  return results
}

function parseFormatterDiagnostics(rawOutput: string, tool: string): FormatDiagnostic[] {
  const clean = stripAnsi(rawOutput).trim()
  if (!clean) {
    return [{ tool, message: 'Syntax error' }]
  }

  const boxDiagnostics = parseOxcBoxDiagnostics(clean, tool)
  if (boxDiagnostics.length > 0) {
    return boxDiagnostics.slice(0, 12)
  }

  const lines = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => Boolean(l) && !isPureDecorationLine(l))

  const results: FormatDiagnostic[] = []
  const seen = new Set<string>()

  const pushDiag = (line: number | undefined, column: number | undefined, msg: string) => {
    const normalizedMsg = msg.replace(/^[×xX✘✗]\s*/, '').trim()
    if (
      !normalizedMsg ||
      isPureDecorationLine(normalizedMsg) ||
      /^[\d\s:\][()]+$/.test(normalizedMsg)
    )
      return
    const validLine =
      typeof line === 'number' && Number.isFinite(line) && line > 0 ? line : undefined
    const validCol =
      typeof column === 'number' && Number.isFinite(column) && column > 0 ? column : undefined
    const key = String(validLine ?? '') + ':' + String(validCol ?? '') + ':' + normalizedMsg
    if (seen.has(key)) return
    seen.add(key)
    results.push({
      tool,
      line: validLine,
      column: validCol,
      message: normalizedMsg,
    })
  }

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]
    if (/^[╭┌]/.test(l)) continue
    const fileLocMatch = l.match(
      /(?:stdin(?:\.[a-z0-9_+-]+)?|<stdin>|\.(?:ts|tsx|js|jsx|py|rs|go|sh|sql|toml|tf|lua|zig|nix|rb|cpp|c|h|hpp|swift|kt)):(\d+)(?::(\d+))?:\s*(.+)$/i
    )
    if (fileLocMatch) {
      pushDiag(
        Number(fileLocMatch[1]),
        fileLocMatch[2] ? Number(fileLocMatch[2]) : undefined,
        fileLocMatch[3]
      )
      continue
    }
    const arrowLocMatch = l.match(/^(?:-->|->)\s*[^\s:]+:(\d+):(\d+)$/)
    if (arrowLocMatch) {
      const prevHeadline =
        i > 0 ? lines[i - 1].replace(/^error(?:\[[^\]]+\])?:\s*/i, '').trim() : 'Syntax error'
      pushDiag(
        Number(arrowLocMatch.at(1)),
        Number(arrowLocMatch.at(2)),
        prevHeadline || 'Syntax error'
      )
      continue
    }
    const parenLocMatch = l.match(/\((\d+):(\d+)\):\s*(.+)$/)
    if (parenLocMatch) {
      pushDiag(Number(parenLocMatch[1]), Number(parenLocMatch[2]), parenLocMatch[3])
      continue
    }
    const tfLocMatch = l.match(/^on\s+\S+\s+line\s+(\d+)(?:,\s*in\s+(.+))?$/i)
    if (tfLocMatch) {
      const prevErr = i > 0 ? lines[i - 1].replace(/^Error:\s*/i, '').trim() : ''
      const ctx = tfLocMatch.at(2) ? ' (' + tfLocMatch.at(2) + ')' : ''
      pushDiag(Number(tfLocMatch.at(1)), undefined, (prevErr || 'HCL syntax error') + ctx)
      continue
    }
    const lineWordMatch = l.match(/\bline\s+(\d+)(?:[,:\s]+col(?:umn)?\s*(\d+))?[:\s-]+(.+)$/i)
    if (lineWordMatch) {
      pushDiag(
        Number(lineWordMatch[1]),
        lineWordMatch[2] ? Number(lineWordMatch[2]) : undefined,
        lineWordMatch[3]
      )
    }
  }

  if (results.length > 0) {
    return results.slice(0, 12)
  }

  const summary =
    lines.find((l) => /error|invalid|unexpected|expected|unterminated|failed|syntax/i.test(l)) ||
    lines[0] ||
    'Syntax error'

  return [{ tool, message: summary }]
}

export function parseFormatterDiagnostic(tool: string, rawStderr: string): FormatDiagnostic {
  return parseFormatterDiagnostics(rawStderr, tool)[0]
}

/** M57: where the tool process runs (quoted: "Spawn in temp cwd or
 * workspace root by explicit policy"). `workspace-root` opts the caller IN
 * to repo-local tool config; the isolated temp cwd stays the default so
 * ambient config is never picked up implicitly (SEC-16). */
export type SpawnPolicy = 'temp-cwd' | 'workspace-root'

export interface FormatRunOptions {
  mode?: 'format' | 'fix'
  spawnPolicy?: SpawnPolicy
  /** Absolute workspace root for `spawnPolicy: 'workspace-root'`. */
  workspaceRoot?: string
}

/** Resolve the spawn cwd for a run; unsafe roots fall back to isolation. */
function resolveRunCwd(opts: FormatRunOptions | undefined): string | undefined {
  if (opts?.spawnPolicy === 'workspace-root' && opts.workspaceRoot) {
    const root = opts.workspaceRoot
    // Reject relative or suspicious roots — only a real absolute directory
    // opts in to ambient config (the FsGuard confinement stays upstream).
    if (path.isAbsolute(root) && !root.includes('..') && root.trim().length > 2) {
      try {
        if (fs.statSync(root).isDirectory()) return root
      } catch {
        // A missing root falls through to the isolated temp cwd.
      }
    }
  }
  // SEC-16: formatters run in an isolated empty temp cwd so repo-local
  // config (`.rubocop.yml` that can `require:` Ruby, `.php-cs-fixer.php`,
  // biome.json, Vexel's own .oxfmtrc.json) is never picked up implicitly.
  try {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-fmt-'))
  } catch {
    return undefined
  }
}

function runProcessWithStdin(
  binPath: string,
  args: string[],
  stdinText: string,
  timeoutMs = 8000,
  allowNonZeroWithStdout = false,
  spawnOpts?: FormatRunOptions
): Promise<ProcessRunOutcome> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (val: ProcessRunOutcome) => {
      if (settled) return
      settled = true
      resolve(val)
    }

    const runCwd = resolveRunCwd(spawnOpts)
    const shell = needsShellWrapper(binPath)

    const child = spawn(binPath, args, {
      cwd: runCwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell,
      // BUG-33 (M0): the child leads its own process group (POSIX) so the
      // timeout reaps grandchildren too.
      detached: process.platform !== 'win32',
    })
    const killTree = (): void => {
      try {
        if (child.pid === undefined) return
        if (process.platform !== 'win32') {
          process.kill(-child.pid, 'SIGKILL')
        } else {
          // M57: the Windows job-tree strategy — `taskkill /T /F` reaps the
          // whole child tree through the OS (fire-and-forget; the timeout
          // finish() below still runs).
          spawn('taskkill', windowsTreeKillArgs(child.pid), { windowsHide: true })
        }
      } catch {
        // PAT-04 (M5): an already-exited child makes the kill a no-op; the
        // timeout finish() below still runs.
      }
    }
    const timer = setTimeout(() => {
      killTree()
      finish({ kind: 'timeout', stdout: '', stderr: '' })
    }, timeoutMs)

    // BUG-33 (M0): captured streams are capped — the buffers used to grow
    // without bound on chatty tools. The pipe is still drained past the cap
    // (bytes are discarded) so the child never blocks on a full pipe.
    const MAX_STREAM_BYTES = 8 * 1024 * 1024
    const outChunks: Buffer[] = []
    const errChunks: Buffer[] = []
    let outBytes = 0
    let errBytes = 0
    child.stdout.on('data', (chunk: Buffer) => {
      outBytes += chunk.length
      if (outBytes <= MAX_STREAM_BYTES) outChunks.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      errBytes += chunk.length
      if (errBytes <= MAX_STREAM_BYTES) errChunks.push(chunk)
    })
    child.on('error', () => {
      clearTimeout(timer)
      cleanupCwd(runCwd, spawnOpts)
      finish({ kind: 'spawn_error', stdout: '', stderr: '' })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      cleanupCwd(runCwd, spawnOpts)
      const stdout = Buffer.concat(outChunks).toString('utf8')
      const stderr = Buffer.concat(errChunks).toString('utf8')
      if ((code === 0 || (allowNonZeroWithStdout && code === 1)) && stdout.trim().length > 0) {
        finish({ kind: 'formatted', stdout, stderr })
      } else if (code === 0) {
        finish({ kind: 'formatted', stdout: stdinText, stderr })
      } else {
        // M57: the per-tool exit taxonomy decides — a tool rejecting its
        // own arguments (BUG-11, now regardless of the exit code) and a
        // crashed tool (signal exit / 128+n) both move the chain on instead
        // of blaming the user's code.
        const exitClass = classifyExit(speclessTool(binPath), code, stderr)
        if (exitClass === 'usage-error' || exitClass === 'crash') {
          finish({ kind: exitClass === 'crash' ? 'crash' : 'unavailable', stdout, stderr })
        } else {
          finish({ kind: 'syntax_error', stdout, stderr })
        }
      }
    })

    child.stdin.on('error', () => {})
    child.stdin.end(stdinText, 'utf8')
  })
}

/** The engine name of a resolved binary path (for diagnostics). */
function speclessTool(binPath: string): string {
  return path.basename(binPath)
}

function cleanupCwd(cwd: string | undefined, spawnOpts?: FormatRunOptions): void {
  if (!cwd) return
  // The workspace root is owned by the caller — never deleted.
  if (spawnOpts?.spawnPolicy === 'workspace-root' && cwd === spawnOpts.workspaceRoot) return
  try {
    fs.rmSync(cwd, { recursive: true, force: true })
  } catch {
    // PAT-04 (M5): a leftover temp cwd is cleaned by the OS; removal is
    // best-effort.
  }
}

/**
 * SEC-16: `filenameHint` is passed as argv, so it must never look like an
 * option flag and is restricted to plain path characters (M57: "reject
 * unsafe filename hints" — exported for the service layer's cache key).
 */
export function safeFilenameHint(filenameHint: string | undefined, ext: string): string {
  const base = filenameHint ? path.basename(filenameHint) : ''
  if (!base || base.startsWith('-') || !/^[A-Za-z0-9._-]+$/.test(base)) {
    return 'snippet.' + ext
  }
  return base
}

/**
 * M57: capture the tool version once per binary (`--version`, cached for
 * the process lifetime). It is the cache-key ingredient
 * `sha256(lang|code|tool-version|config-hash)` and the diagnostic
 * "capture of version" field; a failed capture answers `unknown` and
 * never breaks formatting.
 */
export async function captureToolVersion(binPath: string): Promise<string> {
  const cached = toolVersionCache.get(binPath)
  if (cached !== undefined) return cached
  const version = await new Promise<string>((resolve) => {
    let settled = false
    const done = (value: string) => {
      if (!settled) {
        settled = true
        resolve(value)
      }
    }
    const timer = setTimeout(() => done('unknown'), 1500)
    try {
      const child = spawn(binPath, ['--version'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: needsShellWrapper(binPath),
      })
      let out = ''
      child.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString('utf8')
      })
      child.on('error', () => {
        clearTimeout(timer)
        done('unknown')
      })
      child.on('close', () => {
        clearTimeout(timer)
        const first = stripAnsi(out).split(/\r?\n/).find(Boolean)?.trim()
        done(first && first.length > 0 && first.length < 120 ? first : 'unknown')
      })
    } catch {
      clearTimeout(timer)
      done('unknown')
    }
  })
  toolVersionCache.set(binPath, version)
  return version
}

/**
 * The first candidate of the chain whose binary actually exists — the
 * service uses it for the cache key (tool version + config hash) without
 * spawning a format run.
 */
export async function resolveFirstAvailable(
  ext: string,
  mode?: 'format' | 'fix'
): Promise<{ spec: FormatterSpec; binPath: string; version: string } | null> {
  for (const spec of getCandidateSpecs(ext, mode)) {
    const binPath = await resolveBinary(spec.binName)
    if (!binPath) continue
    const version = await captureToolVersion(binPath)
    return { spec, binPath, version }
  }
  return null
}

export async function formatCodeWithNativeTool(
  code: string,
  langOrExt: string,
  filenameHint?: string,
  deadlineMs = 8_500,
  runOpts?: FormatRunOptions
): Promise<FormatResult> {
  if (!code.trim()) {
    return {
      ok: true,
      status: 'empty',
      formatted: code,
      engine: 'empty',
    }
  }

  const ext = resolveTargetExtension(langOrExt, filenameHint)
  const safeName = safeFilenameHint(filenameHint, ext)

  const specs = getCandidateSpecs(ext, runOpts?.mode)
  let sawTimeout = false
  let firstSyntaxError: { engine: string; diagnostics: FormatDiagnostic[] } | null = null
  // BUG-33 (M0): the chain runs under one global deadline (the extension
  // aborts at 9 s) instead of N×8 s; every attempt gets at most the
  // remaining budget.
  const started = Date.now()

  for (const spec of specs) {
    const remaining = deadlineMs - (Date.now() - started)
    if (remaining < 500) {
      sawTimeout = true
      break
    }
    const binPath = await resolveBinary(spec.binName)
    if (!binPath) continue
    const outcome = await runProcessWithStdin(
      binPath,
      spec.args(safeName),
      code,
      Math.min(8000, remaining),
      Boolean(spec.allowNonZeroWithStdout),
      runOpts
    )
    if (outcome.kind === 'formatted' && outcome.stdout.trim().length > 0) {
      return {
        ok: true,
        status: 'formatted',
        formatted: outcome.stdout.replace(/\n$/, ''),
        engine: spec.engine,
      }
    }
    if (outcome.kind === 'timeout') {
      sawTimeout = true
      continue
    }
    if (
      outcome.kind === 'unavailable' ||
      outcome.kind === 'crash' ||
      outcome.kind === 'spawn_error'
    ) {
      // M57: a crashed tool (signal exit) is a broken installation, never a
      // property of the user's code — the chain moves on like for a
      // missing/usage-broken tool.
      continue
    }
    if (outcome.kind === 'syntax_error' && !firstSyntaxError) {
      firstSyntaxError = {
        engine: spec.engine,
        diagnostics: parseFormatterDiagnostics(outcome.stderr, spec.engine),
      }
    }
  }

  if (firstSyntaxError) {
    return {
      ok: true,
      status: 'syntax_error',
      formatted: code,
      engine: firstSyntaxError.engine,
      diagnostic: firstSyntaxError.diagnostics[0],
      diagnostics: firstSyntaxError.diagnostics,
    }
  }

  return {
    ok: true,
    status: sawTimeout ? 'timeout' : 'unavailable',
    formatted: code,
    engine: 'fallback',
    // M58: "Missing tool yields a helpful install hint, not an error" —
    // the first candidate engine's install command, so a dead chain
    // still tells the user what to reach for.
    ...(sawTimeout
      ? {}
      : { installHint: specs.length > 0 ? installHintFor(specs[0]!.engine) : undefined }),
  }
}
