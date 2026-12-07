/**
 * core/repo-map — the M44 repo map engine (token-efficient outlines).
 *
 * M44 (milestones/M44.md): "Generate language-aware outlines (signatures,
 * types, exports, call graph hints) with tree-sitter WASM, so large
 * codebases fit as a map plus selected files." This module is the pure,
 * dependency-free half of the milestone (the `@vexel/core` invariant:
 * no `node:`/DOM imports, so the same engine runs in the bridge, the
 * extension and the companion):
 *
 *  - {@link OutlineExtractor} is the seam the tree-sitter loader plugs
 *    into (the bridge ships it: `packages/bridge/src/repo-map/`). The
 *    bundled {@link RegexOutlineExtractor} is the plan's required
 *    "Fallback to regex outline for unsupported languages" and the
 *    default extractor, with golden-tested tables for TypeScript/TSX,
 *    JavaScript, Python, Rust and Go plus a generic fallback.
 *  - Ranking is the plan's "Ranking by reference graph (PageRank-like) to
 *    pick the most central symbols under a budget": file→file edges are
 *    resolved identifier references, run through a damped PageRank.
 *  - "Cache by content hash; incremental updates": outlines are keyed by
 *    an FNV-1a 64 content hash, so a rebuild re-extracts only changed
 *    files — the seam that keeps the incremental budget (< 100 ms/file)
 *    reachable when extraction means loading a WASM grammar.
 *  - "Output format with file headers and elided bodies": the rendered
 *    document is file-path headers plus one signature line per symbol
 *    (docs attached when present); bodies are never rendered (property
 *    tested) and files the budget can no longer pay for are elided with
 *    an explicit count.
 *
 * Acceptance bar (M44): "Map of a 100k-LOC repo ≤ 8k tokens with ≥ 90% of
 * public symbols of the top modules" and "Cold build < 5 s, incremental
 * < 100 ms/file" — pinned by test (test/repo-map.test.ts) and by bench
 * (bench/repo-map.bench.ts).
 */

import { estimateTokens } from './tokens.ts'

/** Declaration kinds an outline symbol can carry. */
export type OutlineKind =
  | 'function'
  | 'method'
  | 'class'
  | 'interface'
  | 'type'
  | 'enum'
  | 'struct'
  | 'trait'
  | 'impl'
  | 'const'
  | 'module'

/** Visibility of a declaration (M44: "extracting declarations with docs and visibility"). */
export type OutlineVisibility = 'public' | 'private' | 'protected' | 'package'

export interface OutlineSymbol {
  name: string
  kind: OutlineKind
  /** 1-based source line of the declaration. */
  line: number
  visibility: OutlineVisibility
  /** First line of the attached doc comment/docstring, when present. */
  doc?: string
  /** Single-line signature the map renders — never the body. */
  signature: string
}

/** What an extractor returns for one file (the engine adds the metadata). */
export interface ExtractedOutline {
  symbols: OutlineSymbol[]
  /** Identifiers referenced anywhere in the file (reference-graph edges). */
  references: readonly string[]
}

/** One mapped file's outline with its incremental-cache metadata. */
export interface FileOutline {
  relPath: string
  /** Language id from {@link languageIdFromPath} (e.g. `typescript`). */
  lang: string
  /** Name of the extractor that produced it (provenance). */
  extractor: string
  symbols: OutlineSymbol[]
  references: readonly string[]
  /** FNV-1a 64 content hash — the cache key (M44: "Cache by content hash"). */
  contentHash: string
}

/**
 * The extraction seam. Core bundles the regex fallback; the bridge
 * implements it over tree-sitter WASM grammars (lazy + cached per
 * language, M44: "Grammar load is lazy and cached").
 */
export interface OutlineExtractor {
  /** Provenance name recorded on every outline it produces. */
  readonly name: string
  /** Language ids this extractor handles natively. */
  readonly languages: ReadonlySet<string>
  extract(relPath: string, content: string): ExtractedOutline
}

/** Files handed to {@link buildRepoMap}. */
export interface RepoMapFileInput {
  relPath: string
  content: string
}

export interface RepoMapInput {
  /** Token budget of the rendered map (M44 acceptance: ≤ 8k for 100k LOC). */
  budgetTokens: number
  /** Extraction override; default is the regex fallback extractor. */
  extractor?: OutlineExtractor
  /**
   * Incremental outline cache keyed by relPath (M44: "Cache by content
   * hash"). The caller owns the map across builds; unchanged files skip
   * extraction entirely.
   */
  cache?: Map<string, FileOutline>
  /** Display label for the document header. */
  label?: string
  /** Hard cap on rendered files (rank cut; default 4096). */
  maxFiles?: number
}

export interface RepoMapRank {
  relPath: string
  /** PageRank score (higher = more central under the reference graph). */
  score: number
  /** Distinct resolved references this file makes into other files. */
  outReferences: number
}

export interface RepoMapResult {
  /** The rendered map document (header + file headers + signature lines). */
  doc: string
  tokens: number
  budgetTokens: number
  withinBudget: boolean
  /** Candidates considered (had a known language). */
  candidates: number
  /** Candidates whose language was unknown (never mapped, e.g. binaries). */
  skippedFiles: number
  /** Files that made it into the ranking with at least one symbol. */
  ranks: readonly RepoMapRank[]
  /** Files rendered in the doc (received at least one symbol line). */
  shownFiles: number
  /** Files with symbols the budget could no longer pay for. */
  elidedFiles: number
  /** Outlines freshly extracted on this build. */
  extracted: number
  /** Outlines served from the content-hash cache (incremental path). */
  reused: number
  /** Extractor that actually ran (the override name or `regex`). */
  extractorUsed: string
}

// ---------------------------------------------------------------------------
// Language mapping + content hash
// ---------------------------------------------------------------------------

const EXT_TO_LANGUAGE: Readonly<Record<string, string>> = {
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'tsx',
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'javascript',
  '.py': 'python',
  '.pyi': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.cc': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.hh': 'cpp',
  '.cs': 'c_sharp',
  '.rb': 'ruby',
  '.php': 'php',
  '.kt': 'kotlin',
  '.kts': 'kotlin',
  '.swift': 'swift',
  '.lua': 'lua',
  '.sh': 'bash',
  '.bash': 'bash',
}

/**
 * The tree-sitter language id a file path maps to, or `null` when the
 * file is not an outlineable code file (docs, binaries, unknown types).
 */
export function languageIdFromPath(relPath: string): string | null {
  const base = relPath.slice(relPath.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return null
  return EXT_TO_LANGUAGE[base.slice(dot).toLowerCase()] ?? null
}

/**
 * FNV-1a 64-bit content hash as 16 hex chars — the pure, dependency-free
 * change detector behind the incremental cache (M44: "Cache by content
 * hash"). Two 32-bit lanes because JS numbers are doubles.
 */
export function fnv1a64Hex(content: string): string {
  const bytes = new TextEncoder().encode(content)
  // 64-bit state as two 32-bit lanes; all arithmetic stays under 2^53.
  let hi = 0xcbf29ce4 as number
  let lo = 0x84222325 as number
  for (let i = 0; i < bytes.length; i++) {
    lo = (lo ^ (bytes[i] ?? 0)) >>> 0
    // (hi,lo) × 0x00000100000001b3 in 16-bit limbs (schoolbook, low 4 limbs).
    const a0 = lo & 0xffff
    const a1 = lo >>> 16
    const a2 = hi & 0xffff
    const a3 = hi >>> 16
    const b0 = 0x01b3
    const b1 = 0x0000
    const b2 = 0x0100
    const b3 = 0x0000
    const c0 = a0 * b0
    const c1 = a0 * b1 + a1 * b0 + (c0 >>> 16)
    const c2 = a0 * b2 + a1 * b1 + a2 * b0 + (c1 >>> 16)
    const c3 = a0 * b3 + a1 * b2 + a2 * b1 + a3 * b0 + (c2 >>> 16)
    lo = ((c0 & 0xffff) | ((c1 & 0xffff) << 16)) >>> 0
    hi = ((c2 & 0xffff) | ((c3 & 0xffff) << 16)) >>> 0
  }
  return (hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0')).toLowerCase()
}

// ---------------------------------------------------------------------------
// The regex fallback extractor (M44: "Fallback to regex outline")
// ---------------------------------------------------------------------------

/** Languages with dedicated golden-tested regex tables. */
const REGEX_LANGUAGES: ReadonlySet<string> = new Set([
  'typescript',
  'tsx',
  'javascript',
  'python',
  'rust',
  'go',
])

const IDENT_RE = /[A-Za-z_$][A-Za-z0-9_$]{2,}/g

const KEYWORDS: ReadonlySet<string> = new Set([
  'function',
  'return',
  'const',
  'let',
  'var',
  'class',
  'extends',
  'implements',
  'interface',
  'type',
  'enum',
  'import',
  'export',
  'from',
  'default',
  'async',
  'await',
  'this',
  'super',
  'new',
  'typeof',
  'instanceof',
  'void',
  'public',
  'private',
  'protected',
  'static',
  'readonly',
  'namespace',
  'declare',
  'abstract',
  'override',
  'yield',
  'delete',
  'switch',
  'case',
  'break',
  'continue',
  'while',
  'for',
  'if',
  'else',
  'try',
  'catch',
  'finally',
  'throw',
  'def',
  'elif',
  'lambda',
  'pass',
  'raise',
  'with',
  'global',
  'nonlocal',
  'assert',
  'yield',
  'self',
  'cls',
  'struct',
  'impl',
  'trait',
  'pub',
  'mod',
  'match',
  'where',
  'unsafe',
  'dyn',
  'use',
  'mut',
  'func',
  'package',
  'chan',
  'defer',
  'go',
  'range',
  'select',
  'map',
  'nil',
  'true',
  'false',
  'null',
  'undefined',
  'string',
  'number',
  'boolean',
  'object',
  'any',
  'unknown',
  'never',
  'int',
  'float',
  'str',
  'bool',
  'double',
  'char',
  'long',
  'short',
  'error',
  'Error',
  'None',
  'True',
  'False',
  'Option',
  'Some',
  'Result',
  'Ok',
  'Err',
  'Vec',
  'String',
  'Promise',
  'Record',
  'Partial',
  'Array',
  'Set',
  'Map',
  'WeakMap',
  'Uint8Array',
  'TextEncoder',
  'performance',
  'console',
  'Object',
  'JSON',
  'Math',
  'Number',
  'Boolean',
  'Symbol',
  'Proxy',
  'Reflect',
  'Intl',
  'Date',
  'RegExp',
  'Function',
  'globalThis',
  'require',
  'module',
  'exports',
])

/**
 * The bundled fallback extractor (M44 task: "Fallback to regex outline for
 * unsupported languages"). Dedicated golden-tested tables for the flagship
 * languages, a generic keyword outline for everything else — and body
 * content never enters a signature (the signature-only property).
 */
export class RegexOutlineExtractor implements OutlineExtractor {
  readonly name = 'regex'
  readonly languages = REGEX_LANGUAGES

  /**
   * Which regex strategy a path takes: `language` (dedicated table) or
   * `generic` (keyword outline for unsupported languages).
   */
  modeFor(relPath: string): 'language' | 'generic' {
    const lang = languageIdFromPath(relPath)
    return lang !== null && REGEX_LANGUAGES.has(lang) ? 'language' : 'generic'
  }

  extract(relPath: string, content: string): ExtractedOutline {
    const lang = languageIdFromPath(relPath)
    const lines = content.split('\n')
    const symbols =
      lang !== null && REGEX_LANGUAGES.has(lang)
        ? extractByLanguage(lang, lines)
        : extractGeneric(lines)
    return { symbols, references: collectReferences(lines, symbols) }
  }
}

// -- shared helpers -----------------------------------------------------------

/** Collapse whitespace runs and cap a signature to one renderable line. */
/**
 * Shared signature-line cleaner: collapse whitespace, cut at the first brace
 * (bodies never render — the M44 signature-only property) and cap at 120
 * chars. Exported because the bridge tree-sitter extractor renders the
 * exact same signature lines as the bundled regex extractor.
 */
export function cleanSignatureLine(raw: string): string {
  let line = raw.replace(/\s+/g, ' ').trim()
  // The signature-only property (M44 test plan): a declaration line that
  // opens a block carries no body — cut at the first brace.
  const brace = line.indexOf('{')
  if (brace !== -1) line = line.slice(0, brace + 1).trim()
  if (line.length <= 120) return line
  return line.slice(0, 119) + '…'
}

/** Capitalized identifiers are exported in Go (and C#-family). */
function goVisibility(name: string): OutlineVisibility {
  return /^[A-Z]/.test(name) ? 'public' : 'package'
}

function visibilityOfName(name: string, fallback: OutlineVisibility): OutlineVisibility {
  return name.startsWith('_') ? 'private' : fallback
}

function docFromPreceding(lines: readonly string[], index: number): string | undefined {
  // A doc comment must be IMMEDIATELY above the declaration (no blank).
  if (index === 0) return undefined
  const prev = lines[index - 1] ?? ''
  const block = /^\s*\/\*\*\s*(.*?)\s*\*\/\s*$/.exec(prev)
  if (block?.[1]) return block[1]
  const triple = /^\s*\/\/\/\s?(.*?)\s*$/.exec(prev)
  if (triple?.[1]) return triple[1]
  const hash = /^\s*#\s?(.*?)\s*$/.exec(prev)
  if (hash?.[1] && !/^\s*#!/.test(prev)) return hash[1]
  return undefined
}

function docFromStringBody(lines: readonly string[], declIndex: number): string | undefined {
  // Python docstring: first non-blank line inside the body.
  for (let i = declIndex + 1; i < Math.min(lines.length, declIndex + 5); i++) {
    const line = lines[i] ?? ''
    if (line.trim() === '') continue
    const doc = /^\s*("""|''')\s*(.*?)\s*$/.exec(line)
    if (!doc) return undefined
    if (doc[2] && doc[2].endsWith(doc[1] ?? '')) return doc[2].slice(0, -3).trim()
    return doc[2] === '' ? undefined : doc[2]
  }
  return undefined
}

function collectReferences(
  lines: readonly string[],
  symbols: readonly OutlineSymbol[]
): readonly string[] {
  // Language-agnostic identifier scan; the ranking resolves identifiers
  // against the DECLARED symbol names of other files, so junk identifiers
  // are dropped by construction. Capped per file for deterministic cost.
  const own = new Set(symbols.map((s) => s.name))
  const out: string[] = []
  const seen = new Set<string>()
  for (const line of lines) {
    IDENT_RE.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = IDENT_RE.exec(line)) !== null) {
      const id = match[0]
      if (id.length < 3 || KEYWORDS.has(id) || seen.has(id) || own.has(id)) continue
      seen.add(id)
      out.push(id)
      if (out.length >= 512) return out
    }
  }
  return out
}

// -- TypeScript / TSX / JavaScript --------------------------------------------

interface ScopeState {
  /** Kind of the open top-level block (`class`, `interface`, null). */
  block: 'class' | 'interface' | 'enum' | null
  /** Indentation depth the block closes at. */
  blockIndent: number
}

function extractTsLike(lines: readonly string[]): OutlineSymbol[] {
  const symbols: OutlineSymbol[] = []
  const scope: ScopeState = { block: null, blockIndent: -1 }

  lines.forEach((raw, index) => {
    const line = raw.trim()
    const indent = raw.length - raw.trimStart().length
    if (line === '' || line.startsWith('//') || line.startsWith('/*') || line.startsWith('*')) {
      return
    }

    // Inside a class body: method-ish lines carry a name followed by `(`.
    if (scope.block === 'class' && indent > scope.blockIndent) {
      const method =
        /^\s*(?:(public|private|protected)\s+)?(?:static\s+|async\s+|readonly\s+|get\s+|set\s+)*([#$A-Za-z_][\w$]*)\s*(?:<[^>]*>)?\s*\(/.exec(
          raw
        )
      if (
        method?.[2] &&
        !['if', 'for', 'while', 'switch', 'catch', 'function'].includes(method[2])
      ) {
        const visibility = (method[1] as OutlineVisibility | undefined) ?? 'public'
        symbols.push({
          name: method[2],
          kind: 'method',
          line: index + 1,
          visibility,
          doc: docFromPreceding(lines, index),
          signature: cleanSignatureLine(line),
        })
        return
      }
    }

    if (indent === 0 || indent <= (scope.blockIndent < 0 ? 0 : scope.blockIndent)) {
      scope.block = null
      scope.blockIndent = -1
    }

    const decl =
      /^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(function|class|interface|enum|type)\s+([A-Za-z_$][\w$]*)/.exec(
        line
      )
    if (decl?.[1] && decl[2]) {
      const kind = decl[1] as 'function' | 'class' | 'interface' | 'enum' | 'type'
      const exported = /^(export|default)\b/.test(line)
      symbols.push({
        name: decl[2],
        kind,
        line: index + 1,
        visibility: exported ? 'public' : 'package',
        doc: docFromPreceding(lines, index),
        signature: cleanSignatureLine(line),
      })
      if (kind === 'class' || kind === 'interface') {
        scope.block = kind
        scope.blockIndent = indent
      }
      return
    }

    // Exported const/let/var with an initializer (incl. arrow functions).
    const constant = /^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/.exec(line)
    if (constant?.[1]) {
      symbols.push({
        name: constant[1],
        kind: 'const',
        line: index + 1,
        visibility: 'public',
        doc: docFromPreceding(lines, index),
        signature: cleanSignatureLine(line),
      })
      return
    }
  })
  return symbols
}

// -- Python ---------------------------------------------------------------------

function extractPython(lines: readonly string[]): OutlineSymbol[] {
  const symbols: OutlineSymbol[] = []
  let classIndent = -1
  lines.forEach((raw, index) => {
    if (raw.trim() === '') return
    const indent = raw.length - raw.trimStart().length
    if (classIndent >= 0 && indent <= classIndent) classIndent = -1
    const line = raw.trim()
    if (line.startsWith('#') || line.startsWith('"""') || line.startsWith("'''")) return
    const def = /^(?:async\s+)?def\s+([A-Za-z_][\w]*)\s*\(/.exec(line)
    if (def?.[1]) {
      const isMethod = classIndent >= 0 && indent > classIndent
      symbols.push({
        name: def[1],
        kind: isMethod ? 'method' : 'function',
        line: index + 1,
        visibility: visibilityOfName(def[1], 'public'),
        doc: docFromStringBody(lines, index),
        signature: cleanSignatureLine(line),
      })
      return
    }
    const klass = /^class\s+([A-Za-z_][\w]*)/.exec(line)
    if (klass?.[1]) {
      symbols.push({
        name: klass[1],
        kind: 'class',
        line: index + 1,
        visibility: visibilityOfName(klass[1], 'public'),
        doc: docFromStringBody(lines, index),
        signature: cleanSignatureLine(line),
      })
      classIndent = indent
    }
  })
  return symbols
}

// -- Rust -------------------------------------------------------------------------

function extractRust(lines: readonly string[]): OutlineSymbol[] {
  const symbols: OutlineSymbol[] = []
  lines.forEach((raw, index) => {
    const line = raw.trim()
    if (line === '' || line.startsWith('//')) return
    const item =
      /^(?:(pub)(?:\([^)]*\))?\s+)?(async\s+)?(fn|struct|enum|trait|impl|const|static|type|mod)\s+/.exec(
        line
      )
    if (!item) return
    const visibility: OutlineVisibility = item[1] === 'pub' ? 'public' : 'package'
    const kindWord = item[3] ?? ''
    if (kindWord === 'impl') {
      const target = /^impl(?:<[^>]*>)?\s+(.+?)(?:\s+for\s+.+)?\s*\{/.exec(line)
      const name = target?.[1]?.trim().split(/<|::|\s/)[0]
      if (name) {
        symbols.push({
          name,
          kind: 'impl',
          line: index + 1,
          visibility,
          doc: docFromPreceding(lines, index),
          signature: cleanSignatureLine(line),
        })
      }
      return
    }
    const named = new RegExp(
      '^(?:(pub)(?:\\([^)]*\\))?\\s+)?(?:async\\s+)?' + kindWord + '\\s+([A-Za-z_][\\w]*)'
    ).exec(line)
    if (!named?.[2]) return
    const kind =
      kindWord === 'fn'
        ? 'function'
        : kindWord === 'struct'
          ? 'struct'
          : kindWord === 'enum'
            ? 'enum'
            : kindWord === 'trait'
              ? 'trait'
              : kindWord === 'const' || kindWord === 'static'
                ? 'const'
                : kindWord === 'mod'
                  ? 'module'
                  : 'type'
    symbols.push({
      name: named[2],
      kind,
      line: index + 1,
      visibility,
      doc: docFromPreceding(lines, index),
      signature: cleanSignatureLine(line),
    })
  })
  return symbols
}

// -- Go ------------------------------------------------------------------------------

function extractGo(lines: readonly string[]): OutlineSymbol[] {
  const symbols: OutlineSymbol[] = []
  lines.forEach((raw, index) => {
    const line = raw.trim()
    if (line === '' || line.startsWith('//')) return
    const method = /^func\s+\([^)]+\s+\*?([A-Za-z_][\w]*)\)\s+([A-Za-z_][\w]*)/.exec(line)
    if (method?.[2]) {
      symbols.push({
        name: method[2],
        kind: 'method',
        line: index + 1,
        visibility: goVisibility(method[2]),
        doc: docFromPreceding(lines, index),
        signature: cleanSignatureLine(line),
      })
      return
    }
    const fn = /^func\s+([A-Za-z_][\w]*)\s*\(/.exec(line)
    if (fn?.[1]) {
      symbols.push({
        name: fn[1],
        kind: 'function',
        line: index + 1,
        visibility: goVisibility(fn[1]),
        doc: docFromPreceding(lines, index),
        signature: cleanSignatureLine(line),
      })
      return
    }
    const type = /^type\s+([A-Za-z_][\w]*)\s+(struct|interface)\b/.exec(line)
    if (type?.[1] && type[2]) {
      symbols.push({
        name: type[1],
        kind: type[2] === 'struct' ? 'struct' : 'interface',
        line: index + 1,
        visibility: goVisibility(type[1]),
        doc: docFromPreceding(lines, index),
        signature: cleanSignatureLine(line),
      })
    }
  })
  return symbols
}

// -- generic fallback -------------------------------------------------------------------

const GENERIC_PATTERNS: ReadonlyArray<{ re: RegExp; kind: OutlineKind }> = [
  {
    re: /^\s*(?:pub\s+|export\s+|async\s+)*(?:def|fn|func|function|sub)\s+([A-Za-z_][\w]*)/,
    kind: 'function',
  },
  {
    re: /^\s*(?:export\s+|abstract\s+|open\s+)*(?:class|struct)\s+([A-Za-z_][\w]*)/,
    kind: 'class',
  },
  { re: /^\s*(?:export\s+)?interface\s+([A-Za-z_][\w]*)/, kind: 'interface' },
  { re: /^\s*(?:pub\s+)?trait\s+([A-Za-z_][\w]*)/, kind: 'trait' },
  { re: /^\s*(?:pub\s+)?enum\s+([A-Za-z_][\w]*)/, kind: 'enum' },
]

function extractGeneric(lines: readonly string[]): OutlineSymbol[] {
  const symbols: OutlineSymbol[] = []
  lines.forEach((raw, index) => {
    const line = raw.trim()
    if (line === '') return
    for (const pattern of GENERIC_PATTERNS) {
      const match = pattern.re.exec(line)
      if (match?.[1]) {
        symbols.push({
          name: match[1],
          kind: pattern.kind,
          line: index + 1,
          visibility: visibilityOfName(match[1], 'public'),
          doc: docFromPreceding(lines, index),
          signature: cleanSignatureLine(line),
        })
        return
      }
    }
  })
  return symbols
}

function extractByLanguage(lang: string, lines: readonly string[]): OutlineSymbol[] {
  switch (lang) {
    case 'typescript':
    case 'tsx':
    case 'javascript':
      return extractTsLike(lines)
    case 'python':
      return extractPython(lines)
    case 'rust':
      return extractRust(lines)
    case 'go':
      return extractGo(lines)
    default:
      return extractGeneric(lines)
  }
}

// ---------------------------------------------------------------------------
// The engine: hash cache → PageRank → budgeted rendering
// ---------------------------------------------------------------------------

const VISIBILITY_ORDER: Readonly<Record<OutlineVisibility, number>> = {
  public: 0,
  package: 1,
  protected: 2,
  private: 3,
}

const DAMPING_FACTOR = 0.85
const PAGERANK_ITERATIONS = 20

function rankFiles(outlines: readonly FileOutline[]): RepoMapRank[] {
  // Name → declaring files (a name declared in several files splits its
  // reference weight across them, deterministically).
  const declIndex = new Map<string, number[]>()
  outlines.forEach((outline, index) => {
    for (const symbol of outline.symbols) {
      const holders = declIndex.get(symbol.name)
      if (holders) {
        if (!holders.includes(index)) holders.push(index)
      } else {
        declIndex.set(symbol.name, [index])
      }
    }
  })

  const weights = new Float64Array(outlines.length * outlines.length)
  const outDegree = new Float64Array(outlines.length)
  outlines.forEach((outline, index) => {
    const targets = new Map<number, number>()
    for (const ref of outline.references) {
      const holders = declIndex.get(ref)
      if (!holders) continue
      const share = 1 / holders.length
      for (const holder of holders) {
        if (holder === index) continue // self-edges carry no rank
        targets.set(holder, (targets.get(holder) ?? 0) + share)
      }
    }
    for (const [to, weight] of targets) {
      weights[index * outlines.length + to] = weight
      outDegree[index] += weight
    }
  })

  let scores = new Float64Array(outlines.length).fill(1 / outlines.length)
  for (let iter = 0; iter < PAGERANK_ITERATIONS; iter++) {
    const next = new Float64Array(outlines.length)
    let dangling = 0
    for (let i = 0; i < outlines.length; i++) {
      if ((outDegree[i] ?? 0) === 0) dangling += scores[i] ?? 0
    }
    const base = (1 - DAMPING_FACTOR + DAMPING_FACTOR * dangling) / outlines.length
    for (let from = 0; from < outlines.length; from++) {
      const degree = outDegree[from] ?? 0
      if (degree === 0) continue
      const share = ((scores[from] ?? 0) * DAMPING_FACTOR) / degree
      for (let to = 0; to < outlines.length; to++) {
        const w = weights[from * outlines.length + to]
        if (w > 0) next[to] += share * w
      }
    }
    for (let i = 0; i < outlines.length; i++) next[i] += base
    scores = next
  }

  const ranks = outlines.map((outline, index) => ({
    relPath: outline.relPath,
    score: scores[index] ?? 0,
    outReferences: outlines[index]?.references.length ?? 0,
  }))
  ranks.sort((a, b) => b.score - a.score || (a.relPath < b.relPath ? -1 : 1))
  return ranks
}

const DEFAULT_MAX_FILES = 4096

/**
 * Build the repo map (M44): extract outlines (cache-aware), rank files by
 * the reference graph, render signatures under the token budget. Bodies
 * never render — the map is file headers plus signature lines only. Files
 * outside the configured extractor's languages ride the bundled regex
 * fallback (M44: "Fallback to regex outline for unsupported languages").
 */
export function buildRepoMap(
  files: Iterable<RepoMapFileInput>,
  input: RepoMapInput
): RepoMapResult {
  const extractor = input.extractor ?? new RegexOutlineExtractor()
  const fallback =
    extractor instanceof RegexOutlineExtractor ? extractor : new RegexOutlineExtractor()
  const maxFiles = input.maxFiles ?? DEFAULT_MAX_FILES

  // 1. Extract (or reuse from the content-hash cache).
  const outlines: FileOutline[] = []
  let candidates = 0
  let skippedFiles = 0
  let extracted = 0
  let reused = 0
  for (const file of files) {
    const lang = languageIdFromPath(file.relPath)
    if (lang === null) {
      skippedFiles++
      continue
    }
    candidates++
    const contentHash = fnv1a64Hex(file.content)
    const producer = extractor.languages.has(lang) ? extractor : fallback
    const cached = input.cache?.get(file.relPath)
    if (
      cached &&
      cached.contentHash === contentHash &&
      cached.lang === lang &&
      cached.extractor === producer.name
    ) {
      outlines.push(cached)
      reused++
      continue
    }
    const produced = producer.extract(file.relPath, file.content)
    const outline: FileOutline = {
      relPath: file.relPath,
      lang,
      extractor: producer.name,
      symbols: produced.symbols,
      references: produced.references,
      contentHash,
    }
    input.cache?.set(file.relPath, outline)
    outlines.push(outline)
    extracted++
  }

  // 2. Rank by the reference graph (PageRank-like, M44).
  const ranks = rankFiles(outlines)
  const byPath = new Map(outlines.map((outline) => [outline.relPath, outline]))

  // 3. Render under the budget: file headers + signature lines, public
  //    symbols first. The token estimate rides the M42 calibrated engine.
  const lines: string[] = []
  let tokens = 0
  let shownFiles = 0
  let elidedFiles = 0

  const push = (line: string): boolean => {
    const cost = estimateTokens(line + '\n', 'map.txt')
    if (tokens + cost > input.budgetTokens) return false
    tokens += cost
    lines.push(line)
    return true
  }

  for (const rank of ranks) {
    const outline = byPath.get(rank.relPath)
    if (!outline || outline.symbols.length === 0) continue
    if (shownFiles >= maxFiles) {
      elidedFiles++
      continue
    }
    if (!push(outline.relPath)) {
      elidedFiles++
      break // the budget is exhausted; every later rank elides too
    }
    const ordered = [...outline.symbols].sort(
      (a, b) => VISIBILITY_ORDER[a.visibility] - VISIBILITY_ORDER[b.visibility] || a.line - b.line
    )
    let rendered = 0
    for (const symbol of ordered) {
      // Docs ride the map only for public symbols (private noise stays out).
      const symbolLines =
        symbol.doc && symbol.visibility === 'public'
          ? ['│ ' + symbol.doc, '│ ' + symbol.signature]
          : ['│ ' + symbol.signature]
      let ok = true
      for (const symbolLine of symbolLines) {
        if (!push(symbolLine)) {
          ok = false
          break
        }
      }
      if (!ok) break
      rendered++
    }
    if (rendered < ordered.length) {
      // An explicit elision marker keeps the map honest about what is
      // missing ("Output format with file headers and elided bodies").
      push('│ … (+' + String(ordered.length - rendered) + ' elided)')
    }
    if (rendered === 0) {
      // The header rendered but no symbol fit — the file gave the budget
      // nothing, so roll the header back and elide it.
      const header = lines.pop()
      if (header !== undefined) tokens -= estimateTokens(header + '\n', 'map.txt')
      elidedFiles++
      break
    }
    shownFiles++
  }

  const headerParts = [
    '### Repo Map: ' + (input.label ?? 'workspace'),
    '',
    '> ' +
      String(tokens) +
      '/' +
      String(input.budgetTokens) +
      ' tokens · ' +
      String(shownFiles) +
      '/' +
      String(ranks.length) +
      ' files shown · ' +
      String(elidedFiles) +
      ' elided · extractor ' +
      extractor.name,
  ]
  const doc = [...headerParts, '', ...lines].join('\n') + (lines.length > 0 ? '\n' : '')

  return {
    doc,
    tokens,
    budgetTokens: input.budgetTokens,
    withinBudget: tokens <= input.budgetTokens,
    candidates,
    skippedFiles,
    ranks,
    shownFiles,
    elidedFiles,
    extracted,
    reused,
    extractorUsed: extractor.name,
  }
}
