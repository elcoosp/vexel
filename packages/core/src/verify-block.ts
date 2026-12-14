/**
 * core/verify-block — the M118 code answer verification planner.
 *
 * M118 (milestones/M118.md): "Offer a Verify action that
 * typechecks/compiles/lints a snippet in an isolated temp workspace and
 * reports results next to the block."
 *
 * Acceptance criteria encoded here (milestones/M118.md, quoted verbatim):
 * - "Verification never modifies the real workspace." — the plan
 *   materializes the snippet ONLY as an overlay inside a generated temp
 *   root. Every planned write carries a temp-relative path; the overlay
 *   path grammar rejects escapes (absolute, `..`, `~`, drive letters,
 *   UNC, control bytes) BEFORE any bytes exist, so the companion's
 *   materializer can trust the planner blindly.
 * - "Results correct on the corpus for TS/Python/Rust/Go." — the recipe
 *   table plans valid and broken snippets per first-wave language and
 *   pins the exact scaffold + argv the companion executes.
 * - "Timeouts handled." — the wall-clock budget is clamped into the plan
 *   (min/default/max) and the engine outcome maps to the honest
 *   `timeout` badge through summarizeVerifyRun.
 *
 * Scope tasks served: per-language recipes using workspace tooling
 * versions where possible (the recipe names the toolchain; the companion
 * resolves workspace-local node_modules/.bin first and PATH second),
 * resource and time limits via sandbox (the limits ride the plan into
 * the M76/M77 engine: output caps, env allowlist, rlimits/sandbox
 * decision stay the engine's contract), caching by content hash (the
 * stable pure key below — no node: crypto, purity beats strength here:
 * the cache only saves re-runs, it never guards a boundary).
 *
 * The planner decides, the engine spawns (the M76 discipline): the
 * companion builds the temp root, writes the recipe's scaffold + overlay
 * and calls runCommandEngine with THIS plan's argv/limits and the temp
 * root as the workspace root — the real workspace is never the spawn
 * cwd, so a toolchain cannot see files the snippet did not bring.
 *
 * Pure logic only: no `node:` imports, no DOM.
 */

/** The first-wave verify languages (the plan: "Results correct on the
 * corpus for TS/Python/Rust/Go" — js rides the ts toolchain). */
export const VERIFY_LANGUAGES = ['ts', 'js', 'python', 'rust', 'go'] as const

export type VerifyLanguage = (typeof VERIFY_LANGUAGES)[number]

/** The plan budgets — plan-pinned caps, not tunables. */
export const VERIFY_LIMITS = {
  /** The largest snippet one Verify action accepts (~50k lines). */
  maxCodeBytes: 200_000,
  /** The smallest wall-clock budget accepted from the caller. */
  minTimeoutMs: 1_000,
  /** The default wall-clock budget (30 s) when the caller omits one. */
  defaultTimeoutMs: 30_000,
  /** The largest wall-clock budget a verify run may ask for. */
  maxTimeoutMs: 120_000,
  /** Per-stream output capture cap; the engine stops reading past it. */
  maxOutputBytes: 1_048_576,
  /** The findings list cap per report (bounded, honest truncation). */
  maxFindings: 40,
  /** The per-finding line cap (toolchains print very long lines). */
  maxFindingChars: 400,
} as const

/** The overlay/scaffold path grammar: a safe relative POSIX-ish path. */
const OVERLAY_PATH_RE =
  /^(?!\/)[A-Za-z0-9][A-Za-z0-9._@-]{0,63}(\/[A-Za-z0-9][A-Za-z0-9._@-]{0,63}){0,7}$/

/** The fence/path tokens each language accepts (bounded, lowercase). */
const LANGUAGE_TOKENS: Record<VerifyLanguage, readonly string[]> = {
  ts: ['ts', 'typescript'],
  js: ['js', 'javascript', 'jsx', 'mjs', 'cjs'],
  python: ['python', 'py', 'python3'],
  rust: ['rust', 'rs'],
  go: ['go', 'golang'],
}

const LANGUAGE_EXTENSIONS: Record<VerifyLanguage, readonly string[]> = {
  ts: ['.ts', '.tsx', '.mts', '.cts'],
  js: ['.js', '.jsx', '.mjs', '.cjs'],
  python: ['.py'],
  rust: ['.rs'],
  go: ['.go'],
}

/** Detect the verify language from a fence token or a file path. */
export function detectVerifyLanguage(tokenOrPath: string): VerifyLanguage | null {
  const value = tokenOrPath.trim().toLowerCase()
  if (value === '') return null
  for (const language of VERIFY_LANGUAGES) {
    if (LANGUAGE_TOKENS[language].includes(value)) return language
  }
  const dot = value.lastIndexOf('.')
  if (dot <= 0 || dot === value.length - 1) return null
  const ext = value.slice(dot)
  for (const language of VERIFY_LANGUAGES) {
    if (LANGUAGE_EXTENSIONS[language].includes(ext)) return language
  }
  return null
}

/** The toolchain binary each recipe runs (the companion resolves it). */
export type VerifyToolchain = 'tsc' | 'python3' | 'cargo' | 'go'

export interface VerifyScaffoldFile {
  /** Temp-root-relative path (validated by the same grammar). */
  path: string
  content: string
}

export interface VerifyRecipe {
  language: VerifyLanguage
  toolchain: VerifyToolchain
  /** The overlay target inside the temp root (the snippet's home). */
  overlayPath: string
  /** Generated workspace scaffolding (toolchain manifests/config). */
  scaffoldFiles: VerifyScaffoldFile[]
  /** The exact argv after the toolchain binary (never a shell string). */
  argv: string[]
  /** The env keys the engine may inherit (allowlist discipline). */
  envKeys: string[]
}

/** A denied verify: stable code + the reason the client renders. */
export type VerifyDenialCode =
  | 'E_LANGUAGE'
  | 'E_EMPTY'
  | 'E_TOO_LARGE'
  | 'E_PATH_ESCAPE'
  | 'E_TIMEOUT'

export interface VerifyDenial {
  ok: false
  code: VerifyDenialCode
  reason: string
}

/** A planned verify — everything the companion executes, nothing more. */
export interface VerifyPlan {
  ok: true
  language: VerifyLanguage
  recipe: VerifyRecipe
  /** The overlay target inside the temp root (the snippet's home). */
  overlayPath: string
  /** The clamped wall-clock budget (the engine kills the tree past it). */
  timeoutMs: number
  /** Per-stream capture cap the engine enforces. */
  maxOutputBytes: number
  /** The stable content-hash cache key (see verifyCacheKey). */
  cacheKey: string
}

/** The strict tsconfig the ts/js recipes verify against. */
const TSCONFIG_STRICT = [
  '{',
  '  "compilerOptions": {',
  '    "strict": true,',
  '    "noEmit": true,',
  '    "noUncheckedIndexedAccess": true,',
  '    "exactOptionalPropertyTypes": false,',
  '    "target": "es2022",',
  '    "lib": ["es2022", "dom"],',
  '    "module": "esnext",',
  '    "moduleResolution": "bundler",',
  '    "skipLibCheck": true,',
  '    "allowJs": true,',
  '    "checkJs": true',
  '  },',
  '  "include": ["src/**/*", "lib/**/*"]',
  '}',
  '',
].join('\n')

/** The standalone crate manifest (the [workspace] table stops a parent
 * workspace from leaking into the temp root's resolution). */
const CARGO_STANDALONE = [
  '[package]',
  'name = "vexel-verify"',
  'version = "0.0.0"',
  'edition = "2021"',
  '',
  '[workspace]',
  '',
].join('\n')

/** The standalone Go module (stdlib-only snippets verify offline). */
const GO_STANDALONE = ['module vexel_verify', '', 'go 1.22', ''].join('\n')

/** The default overlay target per language when the caller has none. */
const DEFAULT_OVERLAY: Record<VerifyLanguage, string> = {
  ts: 'src/index.ts',
  js: 'src/index.js',
  python: 'main.py',
  rust: 'src/main.rs',
  go: 'main.go',
}

/** Build the per-language recipe (the corpus-shaped scaffold + argv). */
function buildRecipe(language: VerifyLanguage, overlayPath: string): VerifyRecipe {
  if (language === 'ts' || language === 'js') {
    const includeDir = overlayPath.includes('/')
      ? overlayPath.slice(0, overlayPath.lastIndexOf('/'))
      : '.'
    const tsconfig = TSCONFIG_STRICT.replace(
      '"include": ["src/**/*", "lib/**/*"]',
      '"include": ["' + includeDir + '/**/*"]'
    )
    return {
      language,
      toolchain: 'tsc',
      overlayPath,
      scaffoldFiles: [{ path: 'tsconfig.json', content: tsconfig }],
      argv: ['tsc', '--noEmit', '--pretty', 'false', '--project', 'tsconfig.json'],
      envKeys: ['PATH', 'HOME', 'LANG'],
    }
  }
  if (language === 'python') {
    return {
      language,
      toolchain: 'python3',
      overlayPath,
      scaffoldFiles: [],
      argv: ['python3', '-m', 'py_compile', overlayPath],
      envKeys: ['PATH', 'HOME', 'LANG', 'PYTHONPATH'],
    }
  }
  if (language === 'rust') {
    return {
      language,
      toolchain: 'cargo',
      overlayPath,
      scaffoldFiles: [{ path: 'Cargo.toml', content: CARGO_STANDALONE }],
      argv: ['cargo', 'check', '--offline', '--message-format', 'short'],
      envKeys: ['PATH', 'HOME', 'LANG'],
    }
  }
  return {
    language: 'go',
    toolchain: 'go',
    overlayPath,
    scaffoldFiles: [{ path: 'go.mod', content: GO_STANDALONE }],
    argv: ['go', 'vet', './...'],
    envKeys: ['PATH', 'HOME', 'LANG', 'GOPATH', 'GOCACHE'],
  }
}

/**
 * Validate the overlay path against the escape grammar. The rules are
 * the planner half of "Verification never modifies the real workspace":
 * relative only, no `..` segment, no absolute / tilde / drive / UNC
 * shapes, bounded length and depth, printable bytes only.
 */
function overlayPathEscape(path: string): boolean {
  if (path.length === 0 || path.length > 240) return true
  for (const ch of path) {
    const code = ch.charCodeAt(0)
    if (code < 0x20 || code === 0x7f) return true
  }
  if (path.startsWith('~') || path.includes('\\')) return true
  if (/^[A-Za-z]:/.test(path)) return true
  if (path.startsWith('//')) return true
  if (path.startsWith('/')) return true
  if (!OVERLAY_PATH_RE.test(path)) return true
  for (const segment of path.split('/')) {
    if (segment === '..' || segment === '.') return true
  }
  return false
}

/**
 * The M118 cache key: a stable, printable, content-derived key. Two
 * independent FNV-1a rounds (different offsets) stand in for a hash
 * function because the core stays pure (no node: crypto) — the cache
 * only saves re-runs, so collision resistance needs are modest and the
 * length + language tail keeps the key self-describing.
 */
export function verifyCacheKey(input: {
  language: VerifyLanguage
  code: string
  path?: string
}): string {
  const basis = input.language + '\u0000' + (input.path ?? '') + '\u0000' + input.code
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < basis.length; i++) {
    const byte = basis.charCodeAt(i) & 0xff
    h1 = (h1 ^ byte) >>> 0
    h1 = (h1 * 0x01000193) >>> 0
    h2 = (h2 ^ (byte + i)) >>> 0
    h2 = (h2 * 0x0193) >>> 0
  }
  const hex1 = h1.toString(16).padStart(8, '0')
  const hex2 = h2.toString(16).padStart(8, '0')
  return 'v1-' + input.language + '-' + hex1 + hex2 + '-' + input.code.length
}

/**
 * The M118 decision table. `language` (or a resolvable `path`) plus the
 * snippet are the caller inputs; everything else (scaffold, argv, env
 * allowlist, budgets, cache key) comes from the plan constants. The
 * overlay path is validated BEFORE the plan exists — a denied escape
 * never produces bytes anywhere.
 */
export function planVerifyRun(input: {
  /** The raw caller language — validated here (E_LANGUAGE gate). */
  language?: string | null
  path?: string | null
  code: string
  timeoutMs?: number
}): VerifyPlan | VerifyDenial {
  const raw =
    typeof input.language === 'string' && input.language.trim() !== ''
      ? input.language.trim().toLowerCase()
      : null
  const language =
    raw !== null && (VERIFY_LANGUAGES as readonly string[]).includes(raw)
      ? (raw as VerifyLanguage)
      : raw !== null
        ? null
        : input.path
          ? detectVerifyLanguage(input.path)
          : null
  if (language === null || !VERIFY_LANGUAGES.includes(language)) {
    return {
      ok: false,
      code: 'E_LANGUAGE',
      reason:
        'No verification recipe for this language — the first-wave packs are ' +
        VERIFY_LANGUAGES.join(', '),
    }
  }
  if (input.code.trim().length === 0) {
    return { ok: false, code: 'E_EMPTY', reason: 'Nothing to verify — the snippet is empty' }
  }
  if (input.code.length > VERIFY_LIMITS.maxCodeBytes) {
    return {
      ok: false,
      code: 'E_TOO_LARGE',
      reason:
        'Snippet exceeds the ' +
        VERIFY_LIMITS.maxCodeBytes +
        ' byte verify cap (' +
        input.code.length +
        ' bytes)',
    }
  }
  const overlayPath =
    input.path && input.path.trim() !== '' ? input.path.trim() : DEFAULT_OVERLAY[language]
  if (overlayPathEscape(overlayPath)) {
    return {
      ok: false,
      code: 'E_PATH_ESCAPE',
      reason:
        'Overlay path escapes the verify workspace (' +
        JSON.stringify(overlayPath) +
        ') — use a relative path inside the temp root',
    }
  }
  let timeoutMs: number = VERIFY_LIMITS.defaultTimeoutMs
  if (typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs)) {
    timeoutMs = Math.min(
      VERIFY_LIMITS.maxTimeoutMs,
      Math.max(VERIFY_LIMITS.minTimeoutMs, Math.round(input.timeoutMs))
    )
  }
  const recipe = buildRecipe(language, overlayPath)
  return {
    ok: true,
    language,
    recipe,
    overlayPath,
    timeoutMs,
    maxOutputBytes: VERIFY_LIMITS.maxOutputBytes,
    cacheKey: verifyCacheKey({ language, code: input.code, path: overlayPath }),
  }
}

/** The engine result shape this module maps (structural, not imported). */
export interface VerifyEngineRun {
  status: 'ok' | 'timeout' | 'cancelled' | 'output-cap' | 'spawn-error'
  exitCode: number | null
  signal: string | null
  stdout: string
  stderr: string
  truncated: boolean
  durationMs: number
  pid: number | null
}

/** The verify badge vocabulary the UI renders. */
export type VerifyStatus = 'pass' | 'fail' | 'timeout' | 'unavailable' | 'error'

export interface VerifyReport {
  status: VerifyStatus
  language: VerifyLanguage
  exitCode: number | null
  /** The bounded diagnostics lines ("expandable output"). */
  findings: string[]
  truncated: boolean
  durationMs: number
}

/** The bounded output → findings extraction (first lines, capped chars). */
function extractFindings(
  run: VerifyEngineRun,
  cap: number
): { lines: string[]; truncated: boolean } {
  const merged = (run.stderr + (run.stderr !== '' && run.stdout !== '' ? '\n' : '') + run.stdout)
    .split('\n')
    .map((line) => {
      const trimmed = line.trim()
      return trimmed.length > VERIFY_LIMITS.maxFindingChars
        ? trimmed.slice(0, VERIFY_LIMITS.maxFindingChars) + '…'
        : trimmed
    })
    .filter((line) => line !== '')
  return { lines: merged.slice(0, cap), truncated: merged.length > cap }
}

/** The toolchain-unavailable messaging (the plan's risk mitigation:
 * "clear unavailable messaging and per-workspace recipes"). */
export function describeToolchainUnavailable(
  toolchain: VerifyToolchain,
  language: VerifyLanguage
): string {
  return (
    'The ' +
    toolchain +
    ' toolchain for ' +
    language +
    ' verification is not available on this ' +
    'machine (resolved workspace-local first, then PATH). Install it, or add it to the ' +
    'workspace (node_modules/.bin for tsc) to enable the Verify action.'
  )
}

/**
 * Map one engine run to the report the badge renders. Never throws — a
 * cancelled run answers the honest `error` badge (the plan's timeout
 * criterion names timeouts; cancellation is its sibling honesty).
 */
export function summarizeVerifyRun(
  run: VerifyEngineRun,
  planned: { language: VerifyLanguage }
): VerifyReport {
  if (run.status === 'spawn-error') {
    return {
      status: 'unavailable',
      language: planned.language,
      exitCode: null,
      findings: [
        describeToolchainUnavailable(
          planned.language === 'python'
            ? 'python3'
            : planned.language === 'rust'
              ? 'cargo'
              : planned.language === 'go'
                ? 'go'
                : 'tsc',
          planned.language
        ),
      ],
      truncated: false,
      durationMs: run.durationMs,
    }
  }
  const { lines, truncated: findingsTruncated } = extractFindings(run, VERIFY_LIMITS.maxFindings)
  const truncated = run.truncated || findingsTruncated
  if (run.status === 'timeout') {
    return {
      status: 'timeout',
      language: planned.language,
      exitCode: null,
      findings: [
        'Verification killed at ' +
          (run.durationMs / 1000).toFixed(1) +
          's — the wall-clock budget stopped the run.',
        ...lines,
      ],
      truncated,
      durationMs: run.durationMs,
    }
  }
  if (run.status === 'cancelled') {
    return {
      status: 'error',
      language: planned.language,
      exitCode: null,
      findings: ['Verification cancelled before completion.'],
      truncated,
      durationMs: run.durationMs,
    }
  }
  const failed = run.status === 'output-cap' || run.exitCode !== 0
  return {
    status: failed ? 'fail' : 'pass',
    language: planned.language,
    exitCode: run.exitCode,
    findings: failed
      ? lines.length > 0
        ? lines
        : [
            'The toolchain reported failure without diagnostics (exit ' +
              String(run.exitCode) +
              ').',
          ]
      : lines,
    truncated,
    durationMs: run.durationMs,
  }
}

/**
 * The cache port the companion binds (bounded LRU + TTL on its side).
 * The planner only defines the shape — the cache lives where the runs
 * live, so the extension never grows one.
 */
export interface VerifyCachePort {
  get(key: string): VerifyReport | null
  set(key: string, report: VerifyReport): void
}
