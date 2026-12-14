/**
 * core/answer-grounding — the M117 answer grounding engine.
 *
 * M117 (milestones/M117.md): "Check code answers against the workspace
 * index and flag references to files, symbols and imports that do not
 * exist." Hallucinated APIs and paths are the most common wasted time.
 *
 * Acceptance criteria encoded here (milestones/M117.md, quoted verbatim):
 * - "Detects ≥ 90% of seeded hallucinations in the eval set with ≤ 10%
 *   false positives." — the labeled eval pins both rates; precision comes
 *   FIRST: a reference is flagged only when the port answers a definitive
 *   `false` (null answers stay silent), builtins/keywords/members/short
 *   names are filtered, same-answer declarations count as known, and the
 *   call dimension is gated per language (Rust/Go macro and method-call
 *   noise is structurally excluded).
 * - "Annotations are non-blocking." — groundCodeBlock answers a report
 *   for every input and never throws; the report rides beside the answer.
 * - "Runs < 200 ms per block." — the result carries `elapsedMs`; the
 *   bench pins the per-block p95 well under the budget.
 *
 * Scope tasks served: reference extraction (imports, calls, paths) with
 * language packs for TS/JS, Python, Rust and Go first; resolution against
 * the M71 workspace index and declared dependencies (the
 * GroundingIndexPort seam — the companion implements it over
 * WorkspaceIndex.hasPath/hasSymbol plus parsed root manifests); inline
 * annotations with explanations and nearest-symbol quick-fix suggestions
 * (bounded edit distance, the M36 vocabulary discipline).
 *
 * Pure logic only: no `node:` imports, no DOM.
 */

/** The first-wave language packs (the plan: "Language packs for TS/JS,
 * Python, Rust, Go first"). */
export const GROUNDING_LANGUAGES = ['ts', 'js', 'python', 'rust', 'go'] as const

export type GroundingLanguage = (typeof GROUNDING_LANGUAGES)[number]

/** The annotation cap per block (bounded, honest truncation). */
export const GROUNDING_MAX_ANNOTATIONS = 24

/** The per-block reference scan cap (stop scanning, keep the answer). */
export const GROUNDING_MAX_REFS = 400

/** The known-symbol suggestion cap on the edit-distance scan. */
const SUGGESTION_MAX_CANDIDATES = 256

export type GroundingRefKind = 'import' | 'path' | 'call'

export interface GroundingRef {
  kind: GroundingRefKind
  /** The exact reference text (specifier, path, or call target). */
  text: string
  /** 1-based line inside the block. */
  line: number
}

/**
 * The resolution seam. Every method is optional and MAY answer `null` for
 * "unknown" — the engine flags a reference only on a definitive `false`,
 * so a partial index degrades to silence, never to false alarms (the
 * plan's "Precision tuning to minimize false alarms").
 * - `hasPath`/`hasSymbol`: exact lookups over the M71 workspace index.
 * - `knownDependencies`: declared dependency names parsed from the root
 *   manifests (parseManifestDependencies).
 * - `knownSymbols`: extra known symbols (answer-local declarations from
 *   sibling blocks, the editor's outline).
 */
export interface GroundingIndexPort {
  hasPath?(relPath: string): boolean | null
  hasSymbol?(name: string): boolean | null
  knownDependencies?(): readonly string[]
  knownSymbols?(): readonly string[]
}

export interface GroundingAnnotation {
  kind: 'unknown-path' | 'unknown-import' | 'unknown-symbol'
  /** 1-based line inside the block. */
  line: number
  /** The exact reference text. */
  text: string
  /** The explanation (why this is flagged and what to check). */
  message: string
  /** `high` for file/deps facts, `medium` for symbol calls (the plan's
   * "confidence labels" mitigation). */
  confidence: 'high' | 'medium'
  /** The nearest known symbol for calls, else null. */
  suggestion: string | null
}

export interface GroundingResult {
  language: GroundingLanguage | null
  /** True when nothing could be checked (no language pack / no port). */
  skipped: boolean
  skipReason: 'language-unsupported' | 'no-index' | null
  /** References extracted and resolved (the checked count). */
  checked: number
  annotations: readonly GroundingAnnotation[]
  /** True when the annotation cap bounded the list. */
  truncated: boolean
  /** The measured wall time for this block (the < 200 ms budget). */
  elapsedMs: number
}

// ---------------------------------------------------------------------------
// Language detection
// ---------------------------------------------------------------------------

const LANGUAGE_BY_EXT: ReadonlyMap<string, GroundingLanguage> = new Map([
  ['.ts', 'ts'],
  ['.tsx', 'ts'],
  ['.mts', 'ts'],
  ['.cts', 'ts'],
  ['.js', 'js'],
  ['.jsx', 'js'],
  ['.mjs', 'js'],
  ['.cjs', 'js'],
  ['.py', 'python'],
  ['.rs', 'rust'],
  ['.go', 'go'],
])

/**
 * Detect the pack from a workspace path — or from a bare language token
 * ('ts', 'python', … the code-card `language-*` class value); null =
 * unsupported (never flagged).
 */
export function detectGroundingLanguage(path: string): GroundingLanguage | null {
  const token = path.trim().toLowerCase()
  if (!token.includes('.') && !token.includes('/')) {
    return (GROUNDING_LANGUAGES as readonly string[]).includes(token)
      ? (token as GroundingLanguage)
      : null
  }
  const base = token.slice(token.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return null
  return LANGUAGE_BY_EXT.get(base.slice(dot)) ?? null
}

// ---------------------------------------------------------------------------
// Extraction (per language pack, precision-gated)
// ---------------------------------------------------------------------------

/** Keywords and ubiquitous builtins that must never be call-flagged (TS/JS). */
const TS_CALL_SKIP = new Set([
  'if',
  'for',
  'while',
  'switch',
  'catch',
  'return',
  'function',
  'new',
  'typeof',
  'delete',
  'void',
  'in',
  'of',
  'do',
  'else',
  'try',
  'finally',
  'throw',
  'await',
  'yield',
  'case',
  'with',
  'super',
  'this',
  'import',
  'require',
  'console',
  'json',
  'math',
  'object',
  'array',
  'string',
  'number',
  'boolean',
  'date',
  'promise',
  'map',
  'set',
  'weakmap',
  'weakset',
  'symbol',
  'error',
  'parseint',
  'parsefloat',
  'isnan',
  'isfinite',
  'encodeuricomponent',
  'decodeuricomponent',
  'settimeout',
  'setinterval',
  'cleartimeout',
  'clearinterval',
  'queuemicrotask',
  'structuredclone',
  'fetch',
  'alert',
  'confirm',
  'prompt',
  'requestanimationframe',
  'getcomputedstyle',
  'matchmedia',
  'customElements',
  'boolean',
  'bigint',
  'regexp',
  'int8array',
  'uint8array',
  'float32array',
  'float64array',
  'arraybuffer',
  'dataview',
  'proxy',
  'reflect',
  'generator',
  'asyncfunction',
  'eval',
  'isfinite',
  'globalthis',
  'undefined',
  'null',
  'true',
  'false',
  'not',
  'assert',
  'describe',
  'it',
  'test',
  'expect',
])

/** Python builtins/keywords that must never be call-flagged. */
const PY_CALL_SKIP = new Set([
  'if',
  'elif',
  'else',
  'for',
  'while',
  'def',
  'class',
  'return',
  'yield',
  'lambda',
  'import',
  'from',
  'with',
  'as',
  'try',
  'except',
  'finally',
  'raise',
  'assert',
  'del',
  'global',
  'nonlocal',
  'pass',
  'break',
  'continue',
  'in',
  'is',
  'not',
  'and',
  'or',
  'print',
  'len',
  'range',
  'str',
  'int',
  'float',
  'bool',
  'list',
  'dict',
  'set',
  'tuple',
  'open',
  'super',
  'isinstance',
  'issubclass',
  'getattr',
  'setattr',
  'hasattr',
  'delattr',
  'enumerate',
  'zip',
  'map',
  'filter',
  'sorted',
  'reversed',
  'sum',
  'min',
  'max',
  'abs',
  'any',
  'all',
  'round',
  'divmod',
  'pow',
  'hash',
  'id',
  'type',
  'repr',
  'format',
  'input',
  'iter',
  'next',
  'call',
  'vars',
  'dir',
  'bytes',
  'bytearray',
  'frozenset',
  'slice',
  'object',
  'staticmethod',
  'classmethod',
  'property',
  'self',
  'cls',
])

/** Rust keywords; macros (name!( still compile-time and verified elsewhere) are
 * structurally skipped by the `!` between the name and the paren. */
const RS_CALL_SKIP = new Set([
  'if',
  'else',
  'match',
  'while',
  'for',
  'loop',
  'fn',
  'let',
  'const',
  'static',
  'return',
  'break',
  'continue',
  'in',
  'as',
  'mut',
  'pub',
  'use',
  'mod',
  'struct',
  'enum',
  'trait',
  'impl',
  'type',
  'where',
  'unsafe',
  'extern',
  'crate',
  'self',
  'super',
  'move',
  'ref',
  'dyn',
  'async',
  'await',
  'box',
  'union',
  'abstract',
  'become',
  'do',
  'final',
  'macro',
  'override',
  'priv',
  'typeof',
  'unsized',
  'virtual',
  'yield',
  'try',
])

/** The path-shaped string literal (paths carry a slash and a file extension,
 * or start relative). Schemes (https://, //cdn) are not workspace paths. */
const PATH_RE_DQ = /"((?:\.\.?\/)[\w@./-]*|\/?[\w@.-]+(?:\/[\w@.-]+)+\.[A-Za-z]{2,6})"/g
const PATH_RE_SQ = /'((?:\.\.?\/)[\w@./-]*|\/?[\w@.-]+(?:\/[\w@.-]+)+\.[A-Za-z]{2,6})'/g
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i

/** Bounded edit distance for the nearest-symbol suggestion (≤ 2 window). */
function editDistanceAtMost2(a: string, b: string): number {
  if (a === b) return 0
  const la = a.length
  const lb = b.length
  if (Math.abs(la - lb) > 2) return 3
  let prev = Array.from({ length: lb + 1 }, (_, i) => i)
  for (let i = 1; i <= la; i++) {
    const cur = [i]
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      cur[j] = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost)
    }
    prev = cur
  }
  return prev[lb] ?? 3
}

function nearestKnownSymbol(name: string, known: readonly string[]): string | null {
  const lower = name.toLowerCase()
  let best: string | null = null
  let bestDistance = 3
  for (const candidate of known.slice(0, SUGGESTION_MAX_CANDIDATES)) {
    const distance = editDistanceAtMost2(lower, candidate.toLowerCase())
    if (distance < bestDistance) {
      bestDistance = distance
      best = candidate
    }
  }
  return best
}

interface CallPolicy {
  skip: ReadonlySet<string>
  /** Skips members (`obj.method(` / `Type::assoc(`) — noise, never flagged. */
  skipMembers: boolean
  /** Minimum identifier length (short loop names are noise). */
  minLength: number
  /** Go/other packs may disable call flagging entirely (per-language gating). */
  enabled: boolean
}

const CALL_POLICIES: Record<GroundingLanguage, CallPolicy> = {
  ts: { skip: TS_CALL_SKIP, skipMembers: true, minLength: 3, enabled: true },
  js: { skip: TS_CALL_SKIP, skipMembers: true, minLength: 3, enabled: true },
  python: { skip: PY_CALL_SKIP, skipMembers: true, minLength: 3, enabled: true },
  rust: { skip: RS_CALL_SKIP, skipMembers: true, minLength: 3, enabled: true },
  // Go's receiver method surface is huge; only imports and paths are
  // grounded in the first-wave pack (the plan's per-language gating).
  go: { skip: new Set<string>(), skipMembers: true, minLength: 3, enabled: false },
}

const CALL_RE = /(?<![.\w$:])([A-Za-z_][\w$]*)\s*\(/g

/** Locally declared names in the same block count as known (precision). */
const DECL_RES: ReadonlyArray<RegExp> = [
  /\b(?:function|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)/g,
  /\bdef\s+([A-Za-z_]\w*)/g,
  /\bfn\s+([A-Za-z_]\w*)/g,
  /\bfunc\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/g,
]

function collectDeclNames(code: string): Set<string> {
  const names = new Set<string>()
  for (const re of DECL_RES) {
    for (const match of code.matchAll(re)) {
      const name = match[1]
      if (name) names.add(name)
    }
  }
  return names
}

function pushRef(refs: GroundingRef[], cap: number, ref: GroundingRef): boolean {
  if (refs.length >= cap) return false
  refs.push(ref)
  return true
}

/**
 * Extract the grounded references from one code block (imports, path
 * literals, call targets). Extraction is syntactic only — resolution and
 * flagging live in groundCodeBlock. Capped at GROUNDING_MAX_REFS.
 */
export function extractGroundingRefs(code: string, language: GroundingLanguage): GroundingRef[] {
  const refs: GroundingRef[] = []
  const lines = code.split('\n')
  let goImportBlock = false
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex] ?? ''
    const lineNo = lineIndex + 1
    // 1. Imports (per-language forms).
    if (language === 'ts' || language === 'js') {
      for (const m of line.matchAll(
        /\b(?:import|require)\s*(?:\(\s*)?(?:type\s+)?(?:[\w{}[\]*$,:\s]+?\s+from\s+)?['"]([^'"]+)['"]/g
      )) {
        if (!pushRef(refs, GROUNDING_MAX_REFS, { kind: 'import', text: m[1] ?? '', line: lineNo }))
          return refs
      }
    } else if (language === 'python') {
      let m = line.match(/^\s*import\s+([\w.]+)/)
      if (m?.[1] && !m[1].startsWith('.')) {
        if (!pushRef(refs, GROUNDING_MAX_REFS, { kind: 'import', text: m[1], line: lineNo }))
          return refs
      }
      m = line.match(/^\s*from\s+([\w.]+)\s+import\b/)
      if (m?.[1] && !m[1].startsWith('.')) {
        if (!pushRef(refs, GROUNDING_MAX_REFS, { kind: 'import', text: m[1], line: lineNo }))
          return refs
      }
    } else if (language === 'rust') {
      const m = line.match(/^\s*use\s+([A-Za-z_]\w*)\s*::/)
      if (m?.[1]) {
        if (
          !pushRef(refs, GROUNDING_MAX_REFS, { kind: 'import', text: m[1] as string, line: lineNo })
        )
          return refs
      }
    } else if (language === 'go') {
      // Go imports: single statements and parenthesized blocks only —
      // arbitrary quoted strings are data in Go, never package paths.
      if (!goImportBlock && /^\s*import\s*\(/.test(line)) {
        goImportBlock = true
        continue
      }
      if (goImportBlock) {
        if (/^\s*\)/.test(line)) {
          goImportBlock = false
          continue
        }
        const m = line.match(/^\s*(?:[\w.]+\s+)?"([\w./-]+)"/)
        if (
          m?.[1] &&
          !pushRef(refs, GROUNDING_MAX_REFS, { kind: 'import', text: m[1], line: lineNo })
        )
          return refs
        continue
      }
      const single = line.match(/^\s*import\s+(?:[\w.]+\s+)?"([\w./-]+)"/)
      if (
        single?.[1] &&
        !pushRef(refs, GROUNDING_MAX_REFS, { kind: 'import', text: single[1], line: lineNo })
      )
        return refs
    }
    // 2. Path-shaped string literals (double-quoted everywhere; single-quoted
    // also in TS/JS/Python, where single quotes are ordinary strings).
    for (const m of line.matchAll(PATH_RE_DQ)) {
      const text = m[1] ?? ''
      if (SCHEME_RE.test(text) || text.includes('://')) continue
      if (!pushRef(refs, GROUNDING_MAX_REFS, { kind: 'path', text, line: lineNo })) return refs
    }
    if (language === 'ts' || language === 'js' || language === 'python') {
      for (const m of line.matchAll(PATH_RE_SQ)) {
        const text = m[1] ?? ''
        if (SCHEME_RE.test(text) || text.includes('://')) continue
        if (!pushRef(refs, GROUNDING_MAX_REFS, { kind: 'path', text, line: lineNo })) return refs
      }
    }
    // 3. Call targets (per-language policy).
    const policy = CALL_POLICIES[language]
    if (policy.enabled) {
      for (const m of line.matchAll(CALL_RE)) {
        const name = m[1] ?? ''
        const lower = name.toLowerCase()
        if (lower.length < policy.minLength) continue
        if (policy.skip.has(lower) || policy.skip.has(name)) continue
        if (!pushRef(refs, GROUNDING_MAX_REFS, { kind: 'call', text: name, line: lineNo }))
          return refs
      }
    }
  }
  return refs
}

// ---------------------------------------------------------------------------
// Declared dependencies (root manifests)
// ---------------------------------------------------------------------------

function normalizePyDistribution(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[-_.]+/g, '-')
}

/**
 * Parse the declared dependency names out of one root manifest
 * (package.json, Cargo.toml, go.mod, pyproject.toml). Unknown manifests
 * answer null; malformed known manifests answer [] (fail-closed, never a
 * fake dependency list).
 */
export function parseManifestDependencies(path: string, content: string): string[] | null {
  const base = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  if (base === 'package.json') {
    try {
      const raw = JSON.parse(content) as Record<string, unknown>
      const deps = new Set<string>()
      if (typeof raw['name'] === 'string' && raw['name'] !== '') deps.add(raw['name'])
      for (const group of [
        'dependencies',
        'devDependencies',
        'peerDependencies',
        'optionalDependencies',
      ]) {
        const groupValue = raw[group]
        if (groupValue && typeof groupValue === 'object' && !Array.isArray(groupValue)) {
          for (const name of Object.keys(groupValue as Record<string, unknown>)) {
            if (name !== '') deps.add(name)
          }
        }
      }
      return [...deps]
    } catch {
      return null
    }
  }
  if (base === 'cargo.toml') {
    const deps = new Set<string>()
    let section = ''
    for (const line of content.split('\n')) {
      const header = line.match(/^\s*\[([^\]]+)\]\s*$/)
      if (header?.[1]) {
        section = header[1].trim()
        continue
      }
      if (
        section === 'dependencies' ||
        section === 'dev-dependencies' ||
        section === 'build-dependencies'
      ) {
        const entry = line.match(/^\s*([A-Za-z0-9_-]+)\s*=/)
        if (entry?.[1]) deps.add(entry[1])
      }
    }
    return [...deps]
  }
  if (base === 'go.mod') {
    const deps = new Set<string>()
    let inRequire = false
    for (const line of content.split('\n')) {
      const module = line.match(/^module\s+(\S+)/)
      if (module?.[1]) {
        deps.add(module[1])
        continue
      }
      if (/^\s*require\s*\(/.test(line)) {
        inRequire = true
        continue
      }
      if (inRequire) {
        if (/^\s*\)/.test(line)) {
          inRequire = false
          continue
        }
        const entry = line.match(/^\s*([\w./-]+)\s+v[\w.+-]+/)
        if (entry?.[1]) deps.add(entry[1])
        continue
      }
      const single = line.match(/^\s*require\s+([\w./-]+)\s+v[\w.+-]+/)
      if (single?.[1]) deps.add(single[1])
    }
    return [...deps]
  }
  if (base === 'pyproject.toml') {
    const deps = new Set<string>()
    const addDistribution = (raw: string): void => {
      const name = raw.split(/[;<=>![ ]/)[0] ?? ''
      if (name !== '') deps.add(normalizePyDistribution(name))
    }
    let inProject = false
    let inDeps = false
    for (const line of content.split('\n')) {
      const header = line.match(/^\s*\[([^\]]*)\]\s*$/)
      if (header) {
        inProject = (header[1] ?? '').trim() === 'project'
        inDeps = false
        continue
      }
      if (!inProject) continue
      if (/^\s*dependencies\s*=/.test(line)) {
        const inline = line.match(/=\s*\[(.*)]\s*$/)
        if (inline?.[1]) {
          for (const m of inline[1].matchAll(/['"]([^'"]+)['"]/g)) addDistribution(m[1] ?? '')
        } else if (/\[\s*$/.test(line)) {
          inDeps = true
        }
        continue
      }
      if (inDeps) {
        for (const m of line.matchAll(/['"]([^'"]+)['"]/g)) addDistribution(m[1] ?? '')
        if (/]\s*$/.test(line)) inDeps = false
      }
    }
    return [...deps]
  }
  return null
}

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

/** Node builtins and TS ambient modules never flag (they are not workspace facts). */
const TS_BUILTIN_ROOTS = new Set([
  'node',
  'fs',
  'path',
  'os',
  'url',
  'util',
  'crypto',
  'http',
  'https',
  'events',
  'stream',
  'child_process',
  'net',
  'tls',
  'zlib',
  'dns',
  'readline',
  'process',
  'buffer',
  'querystring',
  'string_decoder',
  'timers',
  'tty',
  'v8',
  'vm',
  'worker_threads',
  'perf_hooks',
  'async_hooks',
  'http2',
  'inspector',
  'module',
  'assert',
  'constants',
  'cluster',
  'dgram',
  'domain',
  'punycode',
  'trace_events',
  'vitest',
  'typescript',
  'react',
  'vue',
  'electron',
])

const PY_STDLIB_ROOTS = new Set([
  'os',
  'sys',
  're',
  'json',
  'math',
  'itertools',
  'functools',
  'collections',
  'pathlib',
  'typing',
  'asyncio',
  'subprocess',
  'datetime',
  'logging',
  'unittest',
  'abc',
  'contextlib',
  'dataclasses',
  'enum',
  'glob',
  'hashlib',
  'io',
  'shutil',
  'socket',
  'sqlite3',
  'string',
  'threading',
  'time',
  'traceback',
  'types',
  'uuid',
  'warnings',
  'copy',
  'csv',
  'random',
  'statistics',
  'tempfile',
  'textwrap',
  'urllib',
  'base64',
  'binascii',
  'bisect',
  'calendar',
  'cmd',
  'code',
  'codecs',
  'compileall',
  'configparser',
  'contextvars',
  'cProfile',
  'csv',
  'ctypes',
  'decimal',
  'difflib',
  'dis',
  'doctest',
  'email',
  'encodings',
  'errno',
  'faulthandler',
  'filecmp',
  'fileinput',
  'frozen',
  'getopt',
  'getpass',
  'gettext',
  'graphlib',
  'gzip',
  'heapq',
  'html',
  'http',
  'imaplib',
  'inspect',
  'ipaddress',
  'keyword',
  'linecache',
  'locale',
  'lzma',
  'marshal',
  'mimetypes',
  'mmap',
  'multiprocessing',
  'netrc',
  'nic',
  'numbers',
  'operator',
  'os.path',
  'pdb',
  'pickle',
  'pkgutil',
  'platform',
  'plistlib',
  'poplib',
  'posixpath',
  'pprint',
  'profile',
  'pstats',
  'pty',
  'pwd',
  'py_compile',
  'pyclbr',
  'pydoc',
  'queue',
  'quopri',
  're',
  'readline',
  'reprlib',
  'resource',
  'rlcompleter',
  'runpy',
  'sched',
  'secrets',
  'select',
  'selectors',
  'sgmllib',
  'shelve',
  'site',
  'smtplib',
  'sndhdr',
  'socketserver',
  'ssl',
  'stat',
  'statvfs',
  'stringprep',
  'struct',
  'symtable',
  'sysconfig',
  'syslog',
  'tabnanny',
  'tarfile',
  'telnetlib',
  'termios',
  'test',
  'textwrap',
  'threading',
  'timeit',
  'tkinter',
  'token',
  'tokenize',
  'tomllib',
  'trace',
  'traceback',
  'tty',
  'turtle',
  'turtledemo',
  'types',
  'typing',
  'unicodedata',
  'unittest',
  'urllib',
  'uu',
  'uuid',
  'venv',
  'warnings',
  'wave',
  'weakref',
  'webbrowser',
  'wsgiref',
  'xdrlib',
  'xml',
  'xmlrpc',
  'zipapp',
  'zipfile',
  'zipimport',
  'zlib',
  'zoneinfo',
])

const RS_STD_ROOTS = new Set(['std', 'core', 'alloc', 'crate', 'self', 'super'])

const GO_STDLIB_ROOTS = new Set([
  'fmt',
  'os',
  'strings',
  'errors',
  'strconv',
  'time',
  'net',
  'net/http',
  'io',
  'bufio',
  'bytes',
  'context',
  'encoding',
  'encoding/json',
  'crypto',
  'sort',
  'sync',
  'testing',
  'path',
  'path/filepath',
  'reflect',
  'runtime',
  'unicode',
  'math',
  'math/rand',
  'regexp',
  'database/sql',
  'log',
  'archive',
  'compress',
  'flag',
  'text/template',
  'html/template',
  'bufio',
  'syscall',
  'slices',
  'maps',
  'cmp',
  'embed',
  'iter',
  'unique',
  'weak',
  'go',
  'golang.org/x',
])

function rootOf(specifier: string): string {
  return specifier.split('/')[0] ?? specifier
}

function depRootMatches(deps: ReadonlySet<string>, specifier: string): boolean {
  if (deps.has(specifier)) return true
  // Multi-segment specifiers (go module paths, nested packages) match the
  // longest declared module prefix: 'github.com/vexel/api/client' matches
  // the declared module 'github.com/vexel/api'.
  const segments = specifier.split('/')
  if (specifier.startsWith('@') && segments.length >= 2) {
    if (deps.has(segments[0] + '/' + (segments[1] ?? ''))) return true
    return false
  }
  for (let take = segments.length - 1; take >= 2; take--) {
    const prefix = segments.slice(0, take).join('/')
    if (deps.has(prefix)) return true
  }
  const root = segments[0] ?? specifier
  return deps.has(root)
}

/** dirname of a workspace path ('' for a root-level file). */
function dirname(path: string): string {
  const idx = path.lastIndexOf('/')
  return idx === -1 ? '' : path.slice(0, idx)
}

function resolveRelative(fromPath: string, specifier: string): string {
  const dir = dirname(fromPath)
  const parts = (dir === '' ? [] : dir.split('/')).concat(specifier.split('/'))
  const out: string[] = []
  for (const part of parts) {
    if (part === '' || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return out.join('/')
}

/**
 * Ground one code block: extract references and resolve them against the
 * port. Never throws; never blocks — the annotations ride beside the
 * answer. A reference is flagged only on a definitive `false` from the
 * port; unknowns (null answers, missing port methods) stay silent.
 */
export function groundCodeBlock(
  input: { code: string; path?: string; language?: GroundingLanguage | null },
  io: GroundingIndexPort | null
): GroundingResult {
  const t0 =
    typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now()
  const language =
    input.language !== undefined ? input.language : detectGroundingLanguage(input.path ?? '')
  const finish = (
    skipped: boolean,
    skipReason: 'language-unsupported' | 'no-index' | null,
    checked: number,
    annotations: GroundingAnnotation[],
    truncated: boolean
  ): GroundingResult => {
    const t1 =
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now()
    return {
      language,
      skipped,
      skipReason,
      checked,
      annotations,
      truncated,
      elapsedMs: Math.max(0, Math.round((t1 - t0) * 1000) / 1000),
    }
  }
  if (language === null) return finish(true, 'language-unsupported', 0, [], false)
  const canPaths = typeof io?.hasPath === 'function'
  const canDeps =
    typeof io?.knownDependencies === 'function' && (io.knownDependencies().length ?? 0) > 0
  const canSymbols = typeof io?.hasSymbol === 'function'
  if (!canPaths && !canDeps && !canSymbols) return finish(true, 'no-index', 0, [], false)

  const refs = extractGroundingRefs(input.code, language)
  const localDecls = collectDeclNames(input.code)
  const knownSymbols = io?.knownSymbols ? io.knownSymbols() : []
  const deps = canDeps ? new Set(io?.knownDependencies?.() ?? []) : null
  // Relative imports also match the path-literal grammar — resolve them
  // ONCE (the import branch), never as a second path annotation.
  const relativeImportKeys = new Set(
    refs
      .filter(
        (ref) => ref.kind === 'import' && (ref.text.startsWith('./') || ref.text.startsWith('../'))
      )
      .map((ref) => String(ref.line) + '\u0000' + ref.text)
  )
  const annotations: GroundingAnnotation[] = []
  let truncated = false
  let checked = 0
  for (const ref of refs) {
    if (annotations.length >= GROUNDING_MAX_ANNOTATIONS) {
      truncated = true
      break
    }
    if (ref.kind === 'import') {
      if (language === 'ts' || language === 'js') {
        if (ref.text.startsWith('node:')) continue
        if (ref.text.startsWith('./') || ref.text.startsWith('../')) {
          checked += 1
          if (!canPaths) continue
          const resolved = resolveRelative(input.path ?? '', ref.text)
          if (io?.hasPath?.(resolved) === false) {
            annotations.push({
              kind: 'unknown-import',
              line: ref.line,
              text: ref.text,
              message:
                "'" +
                ref.text +
                "' does not resolve to a workspace file (checked '" +
                resolved +
                "' in the index).",
              confidence: 'high',
              suggestion: null,
            })
          }
          continue
        }
        checked += 1
        if (deps === null) continue
        if (TS_BUILTIN_ROOTS.has(rootOf(ref.text))) continue
        if (!depRootMatches(deps, ref.text)) {
          annotations.push({
            kind: 'unknown-import',
            line: ref.line,
            text: ref.text,
            message: "Package '" + rootOf(ref.text) + "' is not in the declared dependencies.",
            confidence: 'high',
            suggestion: null,
          })
        }
        continue
      }
      if (language === 'python') {
        checked += 1
        if (deps === null) continue
        const root = rootOf(ref.text)
        if (PY_STDLIB_ROOTS.has(root) || PY_STDLIB_ROOTS.has(root.toLowerCase())) continue
        if (!deps.has(root.toLowerCase()) && !deps.has(root.replace(/\./g, '-').toLowerCase())) {
          annotations.push({
            kind: 'unknown-import',
            line: ref.line,
            text: root,
            message:
              "Module '" + root + "' is neither a known stdlib module nor a declared distribution.",
            confidence: 'high',
            suggestion: null,
          })
        }
        continue
      }
      if (language === 'rust') {
        checked += 1
        if (deps === null) continue
        const root = ref.text
        if (RS_STD_ROOTS.has(root)) continue
        if (!deps.has(root) && !deps.has(root.replace(/_/g, '-'))) {
          annotations.push({
            kind: 'unknown-import',
            line: ref.line,
            text: root,
            message: "Crate '" + root + "' is not in the declared dependencies (Cargo.toml).",
            confidence: 'high',
            suggestion: null,
          })
        }
        continue
      }
      // go
      checked += 1
      if (deps === null) continue
      const root = rootOf(ref.text)
      if (GO_STDLIB_ROOTS.has(ref.text) || GO_STDLIB_ROOTS.has(root)) continue
      if (deps.has(ref.text)) continue
      if (depRootMatches(deps, ref.text)) continue
      annotations.push({
        kind: 'unknown-import',
        line: ref.line,
        text: ref.text,
        message:
          "Package path '" +
          ref.text +
          "' is neither stdlib, the module, nor a declared dependency.",
        confidence: 'high',
        suggestion: null,
      })
      continue
    }
    if (ref.kind === 'path') {
      // A relative import already resolved this exact reference.
      if (relativeImportKeys.has(String(ref.line) + '\u0000' + ref.text)) continue
      checked += 1
      if (!canPaths) continue
      const text = ref.text
      const resolved = text.startsWith('/')
        ? text.slice(1)
        : text.startsWith('.')
          ? resolveRelative(input.path ?? '', text)
          : text
      if (io?.hasPath?.(resolved) === false) {
        annotations.push({
          kind: 'unknown-path',
          line: ref.line,
          text,
          message:
            "'" + text + "' does not exist in the workspace index (checked '" + resolved + "').",
          confidence: 'high',
          suggestion: null,
        })
      }
      continue
    }
    // call
    checked += 1
    if (!canSymbols) continue
    if (localDecls.has(ref.text) || knownSymbols.includes(ref.text)) continue
    if (io?.hasSymbol?.(ref.text) === false) {
      annotations.push({
        kind: 'unknown-symbol',
        line: ref.line,
        text: ref.text,
        message:
          "'" + ref.text + "' is not declared in the workspace index — verify before running.",
        confidence: 'medium',
        suggestion: nearestKnownSymbol(ref.text, knownSymbols),
      })
    }
  }
  return finish(false, null, checked, annotations, truncated)
}
