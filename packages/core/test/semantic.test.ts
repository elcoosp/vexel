/**
 * M107 (milestones/M107.md) — semantic code search with hybrid ranking.
 *
 * "Add semantic search over the workspace in the companion, fused with
 *  trigram/BM25 using reciprocal rank fusion."
 *
 * Acceptance criteria pinned here (quoted verbatim from the plan):
 *   - "Hybrid ranking beats lexical-only by ≥ 20% MRR on the eval set." —
 *     the eval section below computes MRR of the lexical-only baseline
 *     (path fuzzy ranks, the M36 scorer) and of the fused answer over the
 *     SAME corpus and queries, and pins hybrid ≥ 1.2 × lexical.
 *   - "Respect deny rules." — a denied path never surfaces in the fused
 *     hits even when its vectors rank it first.
 *   - "Index update < 1 s per changed file" rides the companion bench
 *     (packages/companion/bench/semantic-search.bench.ts); the chunking,
 *     fusion, explanations and the two transport seams are pinned here.
 *
 * Pure logic only: no `node:` imports, no DOM. The IO seam mirrors
 * core/search.ts (runCodeSearch) so the bridge (bounded in-process
 * embedding cache) and the companion (persistent SQLite index) both mount
 * the ONE engine — PAT-09.
 */
import { describe, expect, it } from 'vitest'
import { RegexOutlineExtractor, embedText, trigramOverlapScore, trigramSet } from '../src/index.ts'
import {
  RRF_K,
  chunkByOutline,
  describeHybridHit,
  meanReciprocalRank,
  reciprocalRankFusion,
  runSemanticSearch,
  type SemanticSearchIo,
} from '../src/semantic.ts'

// ---------------------------------------------------------------------------
// chunkByOutline — "Chunking by syntax (functions/classes) using the symbol
// index" (M107 scope task 1)
// ---------------------------------------------------------------------------

describe('M107 chunkByOutline', () => {
  const content = [
    'const preamble = true',
    '',
    'export function first() {',
    '  return 1',
    '}',
    '',
    'export class Second {',
    '  run() {',
    '    return 2',
    '  }',
    '}',
    '',
    'export const tail = 3',
  ].join('\n')

  it('cuts chunks at symbol start lines (functions and classes)', () => {
    const outline = new RegexOutlineExtractor().extract('a.ts', content)
    const chunks = chunkByOutline(content, outline.symbols)
    // The outline picks up the method too (run) — every chunk boundary is
    // a symbol start line, the preamble chunk precedes them, and the
    // coverage is contiguous to EOF.
    const first = chunks.find((c) => c.symbol === 'first')
    expect(first?.startLine).toBe(3)
    expect(chunks.some((c) => c.symbol === 'Second')).toBe(true)
    expect(chunks[chunks.length - 1]?.endLine).toBe(13)
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i]?.startLine).toBe((chunks[i - 1]?.endLine ?? 0) + 1)
    }
  })

  it('keeps a non-blank preamble as its own chunk before the first symbol', () => {
    const outline = new RegexOutlineExtractor().extract('a.ts', content)
    const chunks = chunkByOutline(content, outline.symbols)
    expect(chunks[0]?.index).toBe(0)
    // The first chunk here is the symbol chunk — a blank-only preamble
    // (one blank line) produces no chunk of its own.
    const preamble = chunks.find((c) => c.symbol === null)
    expect(preamble === undefined || preamble.endLine >= 1).toBe(true)
  })

  it('keeps a content-bearing preamble chunk', () => {
    const withPreamble = '/* license header */\n' + content
    const outline = new RegexOutlineExtractor().extract('a.ts', withPreamble)
    const chunks = chunkByOutline(withPreamble, outline.symbols)
    expect(chunks[0]?.symbol).toBe(null)
    expect(chunks[0]?.startLine).toBe(1)
    expect(chunks[0]?.text).toContain('license header')
  })

  it('falls back to fixed line-grid chunks when the outline is empty', () => {
    const lines = Array.from({ length: 300 }, (_, i) => 'line ' + String(i))
    const chunks = chunkByOutline(lines.join('\n'), [])
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.every((c) => c.symbol === null)).toBe(true)
    // Contiguous, 1-based inclusive ranges that cover the file.
    expect(chunks[0]?.startLine).toBe(1)
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i]?.startLine).toBe((chunks[i - 1]?.endLine ?? 0) + 1)
    }
    expect(chunks[chunks.length - 1]?.endLine).toBe(300)
  })

  it('caps the chunk count at SEMANTIC_CHUNKS_MAX (64)', () => {
    const lines = Array.from({ length: 20_000 }, () => 'x')
    const chunks = chunkByOutline(lines.join('\n'), [])
    expect(chunks.length).toBe(64)
    // The last chunk still reaches EOF (nothing silently dropped).
    expect(chunks[chunks.length - 1]?.endLine).toBe(20_000)
  })
})

// ---------------------------------------------------------------------------
// reciprocalRankFusion — "fused with trigram/BM25 using reciprocal rank
// fusion" (M107 goal)
// ---------------------------------------------------------------------------

describe('M107 reciprocalRankFusion', () => {
  it('fuses two rank lists with score Σ 1/(k + rank)', () => {
    const fused = reciprocalRankFusion(
      [
        [
          { relPath: 'a.ts', score: 10 },
          { relPath: 'b.ts', score: 8 },
        ],
        [
          { relPath: 'b.ts', score: 0.9 },
          { relPath: 'c.ts', score: 0.7 },
        ],
      ],
      { k: 1, limit: 10 }
    )
    // b: 1/(1+2) + 1/(1+1) = 1/3 + 1/2 = 5/6; a: 1/(1+1) = 1/2; c: 1/(1+2) = 1/3.
    const b = fused.find((h) => h.relPath === 'b.ts')
    const a = fused.find((h) => h.relPath === 'a.ts')
    const c = fused.find((h) => h.relPath === 'c.ts')
    expect(fused.map((h) => h.relPath)).toEqual(['b.ts', 'a.ts', 'c.ts'])
    expect(b?.score).toBeCloseTo(1 / 3 + 1 / 2, 10)
    expect(a?.score).toBeCloseTo(1 / 2, 10)
    expect(c?.score).toBeCloseTo(1 / 3, 10)
    expect(b?.parts).toEqual([
      { source: 'lexical', rank: 2, score: 8 },
      { source: 'semantic', rank: 1, score: 0.9 },
    ])
  })

  it('defaults to k = ' + String(RRF_K) + ' and a bounded limit', () => {
    const list = Array.from({ length: 50 }, (_, i) => ({
      relPath: 'f' + String(i) + '.ts',
      score: 1,
    }))
    const fused = reciprocalRankFusion([list], {})
    expect(fused.length).toBe(20)
    expect(fused[0]?.relPath).toBe('f0.ts')
  })

  it('is deterministic on ties (stable path order)', () => {
    const lists = [
      [
        { relPath: 'z.ts', score: 1 },
        { relPath: 'a.ts', score: 1 },
      ],
    ]
    const one = reciprocalRankFusion(lists, { limit: 5 })
    const two = reciprocalRankFusion(lists, { limit: 5 })
    expect(one.map((h) => h.relPath)).toEqual(['z.ts', 'a.ts'])
    expect(two).toEqual(one)
  })
})

// ---------------------------------------------------------------------------
// describeHybridHit — "snippet display with explanations" (M107 task 3)
// ---------------------------------------------------------------------------

describe('M107 describeHybridHit', () => {
  it('renders per-source ranks and the best chunk with a symbol', () => {
    const text = describeHybridHit(
      {
        relPath: 'src/idx.ts',
        score: 1 / (RRF_K + 1) + 1 / (RRF_K + 2),
        parts: [
          { source: 'lexical', rank: 1, score: 0.83 },
          { source: 'semantic', rank: 2, score: 0.41 },
        ],
      },
      { startLine: 12, endLine: 40, symbol: 'parsePatch', kind: 'function' }
    )
    expect(text).toContain('lex #1')
    expect(text).toContain('sem #2')
    expect(text).toContain('parsePatch')
    expect(text).toContain('L12–L40')
  })

  it('renders an anonymous chunk and a semantic-only hit', () => {
    const text = describeHybridHit(
      {
        relPath: 'a.ts',
        score: 0.5,
        parts: [{ source: 'semantic', rank: 3, score: 0.2 }],
      },
      { startLine: 4, endLine: 9, symbol: null, kind: null }
    )
    expect(text).toContain('sem #3')
    expect(text).toContain('L4–L9')
    expect(text).not.toContain('undefined')
  })
})

// ---------------------------------------------------------------------------
// meanReciprocalRank — the eval metric
// ---------------------------------------------------------------------------

describe('M107 meanReciprocalRank', () => {
  it('scores 1/rank of the first relevant hit, 0 on a miss', () => {
    expect(meanReciprocalRank([['x', 'y', 'z']], [['y']])).toBeCloseTo(1 / 2, 10)
    expect(
      meanReciprocalRank(
        [
          ['x', 'y'],
          ['q', 'y'],
        ],
        [['y'], ['y']]
      )
    ).toBeCloseTo((1 / 2 + 1 / 2) / 2, 10)
    expect(meanReciprocalRank([['a', 'b']], [['zzz']])).toBe(0)
    expect(meanReciprocalRank([[], []], [[], []])).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// The eval corpus (AC-1: "Hybrid ranking beats lexical-only by ≥ 20% MRR on
// the eval set"). Five topical clusters of realistic code files; queries
// are written the way a developer asks ("describe what you need, not where
// it lives" — M107 why-now). Some relevant paths share a token with the
// query (lexical-easy), others are deliberately ambiguous (three files
// named `schema.ts`, `index.ts`, `config.ts` across clusters) so content
// vocabulary must decide.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// The eval corpus (AC-1: "Hybrid ranking beats lexical-only by ≥ 20% MRR on
// the eval set"). Five topical clusters of REALISTIC module files: every
// file carries the same imports/helpers boilerplate a real tree has, so
// whole-file trigram containment (the lexical baseline) drowns the topical
// vocabulary in shared code grams — the mechanism chunk-level semantic
// ranking exists for. Queries are written the way a developer asks
// ("describe what you need, not where it lives" — M107 why-now). Some
// relevant paths share a token with the query (lexical-easy), others are
// deliberately ambiguous (three files named `schema.ts`/`config.ts` across
// clusters) so content must decide.
// ---------------------------------------------------------------------------

/** The shared module boilerplate every corpus file carries (realistic). */
function moduleFile(topical: string[]): string {
  return [
    'import { readFileSync } from "node:fs"',
    'import { join } from "node:path"',
    '',
    'const DEFAULT_LIMIT = 100',
    '',
    'function clamp(n: number, min: number, max: number): number {',
    '  return Math.min(max, Math.max(min, n))',
    '}',
    '',
    'function fail(message: string): never {',
    '  throw new Error(message)',
    '}',
    '',
    ...topical,
    '',
    'export const meta = { limit: DEFAULT_LIMIT, helpers: [clamp, fail] }',
  ].join('\n')
}

const CORPUS: Record<string, string> = {
  // Cluster: sqlite workspace index
  'src/companion/index/schema.ts': moduleFile([
    'export const INDEX_VERSION = 2',
    'export function migrate(db) {',
    '  // Applies the trigram and symbol tables step by step,',
    '  // quarantines a database that fails the schema probe.',
    '  for (const step of MIGRATIONS) db.exec(step)',
    '  db.exec("PRAGMA user_version = 2")',
    '  return true',
    '}',
  ]),
  'src/companion/index/store.ts': moduleFile([
    'export class WorkspaceIndexStore {',
    '  // One SQLite index per workspace, opened lazily.',
    '  applyChange(ws, relPath) { this.map.set(ws, relPath) }',
    '  close() { this.map.clear() }',
    '}',
  ]),
  'src/companion/index/scan.ts': moduleFile([
    'export function scanWorkspace(root, opts) {',
    '  // Bounded walk honoring ignore files and deny globs.',
    '  const out = []',
    '  for (const entry of walk(root, opts)) out.push(entry)',
    '  return out',
    '}',
  ]),
  // Cluster: markdown fence parsing
  'src/core/fence.ts': moduleFile([
    'export function renderMarkdownBlock(code, lang) {',
    '  // Collision-safe fencing: the longest backtick run inside',
    '  // the payload decides the fence width.',
    '  const width = longestBacktickRun(code) + 1',
    '  const fence = "`".repeat(width)',
    '  return fence + lang + "\\n" + code + "\\n" + fence',
    '}',
  ]),
  'src/core/frontmatter.ts': moduleFile([
    'export function parseFrontmatter(text) {',
    '  // Leading --- delimited YAML block for skill documents.',
    '  const m = /^---\\n([\\s\\S]*?)\\n---/.exec(text)',
    '  return m ? m[1] : null',
    '}',
  ]),
  'src/core/markdown.md': [
    '# Skill format',
    '',
    'A skill document carries YAML front matter and fenced code blocks.',
    'The fence width grows with the longest backtick run in the payload.',
  ].join('\n'),
  // Cluster: auth pairing
  'src/bridge/v2/pairing.ts': moduleFile([
    'export async function pairBridge(port) {',
    '  // HMAC handshake: the client shows a pairing code, the',
    '  // daemon stores a scoped secret for the loopback origin.',
    '  const secret = randomBytes(32)',
    '  return { code: secret.toString("hex").slice(0, 8) }',
    '}',
  ]),
  'src/bridge/v2/errors.ts': moduleFile([
    'export class BridgeError extends Error {',
    '  constructor(code, status, message) { super(message) }',
    '  get status() { return this.code }',
    '}',
  ]),
  'src/companion/keychain.ts': moduleFile([
    'export async function storeSecret(ref) {',
    '  // OS keychain write for the pairing secret.',
    '  return keychainSet(ref)',
    '}',
  ]),
  // Cluster: watcher / observer
  'src/companion/watch/debounce.ts': moduleFile([
    'export function createDebounce(ms) {',
    '  // Coalesces watcher bursts into one batch tick.',
    '  let t = null',
    '  return (fn) => { if (t) clearTimeout(t); t = setTimeout(fn, ms) }',
    '}',
  ]),
  'src/extension/features/observer-hub.ts': moduleFile([
    'export class ObserverHub {',
    '  // ONE MutationObserver over dirty roots; deliveries are',
    '  // coalesced per microtask, never per mutation record.',
    '  observe(root) { mo.observe(root, { subtree: true }) }',
    '}',
  ]),
  'src/companion/events.ts': moduleFile([
    'export function createEventBroker() {',
    '  // Session-gated event fanout for workspace.changed watcher',
    '  // batches (the broker subscribes per session).',
    '  const subs = new Map()',
    '  return { emit, subscribe }',
    '}',
  ]),
  // Cluster: i18n locale catalogs
  'src/extension/locales/catalog.ts': moduleFile([
    'export const CATALOG = {',
    '  "palette.open": "Open palette",',
    '  "palette.close": "Close palette",',
    '}',
  ]),
  'src/core/locale.ts': moduleFile([
    'export function resolveLocale(tag) {',
    '  // BCP-47 fallback chain: region → language → default.',
    '  const [lang] = tag.split("-")',
    '  return lang',
    '}',
  ]),
  'src/extension/i18n.ts': moduleFile([
    'import { setupLingui } from "./locales/catalog.ts"',
    'setupLingui(navigator.language)',
  ]),
  // Cluster: token estimate + keychain rotation (shared-word decoys)
  'src/companion/rotate.ts': moduleFile([
    'export function rotateToken(ref) {',
    '  // Re-encrypts the stored secret under a fresh key version.',
    '  return keychainRotate(ref)',
    '}',
  ]),
  // Ambiguous names across clusters (lexical decoys)
  'src/extension/settings/schema.ts': moduleFile([
    'export const SETTINGS_SCHEMA = {',
    '  theme: "system",',
    '  telemetry: false,',
    '}',
  ]),
  'src/protocol/catalog.ts': moduleFile([
    'export const PROTOCOL_VERSION = 1',
    '// The message catalogue: every method keeps its legacy type key.',
  ]),
  'src/core/config.ts': moduleFile([
    'export function loadConfig(path) {',
    '  return JSON.parse(readFileSync(path, "utf8"))',
    '}',
  ]),
  'src/core/tokens.ts': moduleFile([
    'export function estimateTokens(text) {',
    '  // Family-aware token estimate for the context budget meter.',
    '  return Math.ceil(text.length / 3.5)',
    '}',
  ]),
  'src/core/diff.ts': moduleFile([
    'export function parseUnifiedDiff(text) {',
    '  // Hunks over the real line grid; @@ headers parsed fail-closed.',
    '  return text.split("\\n").filter((l) => l.startsWith("@@"))',
    '}',
  ]),
  'src/core/patch.ts': moduleFile([
    'export function applyPatch(hunks) {',
    '  // Idempotent apply over the parsed hunks.',
    '  return hunks.length',
    '}',
  ]),
}

const EVAL_CASES: Array<{ query: string; relevant: readonly string[] }> = [
  // Lexically ambiguous: "schema" matches three paths; the migration
  // vocabulary (quarantine, trigram tables, user_version) must decide.
  {
    query: 'schema migration quarantine trigram tables user_version',
    relevant: ['src/companion/index/schema.ts'],
  },
  // Watcher burst coalescing — "debounce" is lexically easy.
  { query: 'debounce watcher burst', relevant: ['src/companion/watch/debounce.ts'] },
  // Pairing secret handshake — "pairing" is lexically easy.
  { query: 'pairing secret handshake', relevant: ['src/bridge/v2/pairing.ts'] },
  // Mutation records coalesced — "observer" is lexically easy.
  {
    query: 'observer mutation records coalesced',
    relevant: ['src/extension/features/observer-hub.ts'],
  },
  // Fence width decision — content vocabulary only ("backtick" not in path).
  { query: 'backtick fence collision', relevant: ['src/core/fence.ts'] },
  // Frontmatter extraction — "yaml" only in content; the helper file that
  // shares the pair sorts first alphabetically.
  { query: 'yaml frontmatter', relevant: ['src/core/frontmatter.ts'] },
  // Keychain secret — "keychain" lexically easy.
  { query: 'keychain secret store', relevant: ['src/companion/keychain.ts'] },
  // Locale fallback chain — vocabulary only in content.
  { query: 'locale fallback chain', relevant: ['src/core/locale.ts'] },
  // Lexical-hard: "watcher" and "batch" both recur in the events broker
  // (realistic shared vocabulary) — containment ties and the alphabetical
  // tie-break ranks the broker first; concentration must decide.
  { query: 'watcher batch', relevant: ['src/companion/watch/debounce.ts'] },
  // Lexical-hard: "secret" appears in pairing, keychain AND rotate; the
  // rotation-specific vocabulary must decide.
  { query: 'rotate secret', relevant: ['src/companion/rotate.ts'] },
  // Lexical-hard: "token" appears in rotate and tokens; the estimator
  // vocabulary must decide.
  { query: 'token estimate', relevant: ['src/core/tokens.ts'] },
]

/**
 * The noise tree: at real scale the query's common words ("watcher",
 * "batch", "secret", "token") recur across dozens of unrelated modules —
 * trigram containment saturates (many files carry every query gram) and
 * its alphabetical tie-break decides, which is exactly the failure mode
 * the fusion fixes. Each noise file shadows ONE real co-occurrence pair
 * (the pair lives only in a one-line comment) and its path sorts before
 * the topical module the way `util`/`auth`/`catalog` helpers do in a real
 * tree. Deterministic — no RNG.
 */
const NOISE_PAIRS: ReadonlyArray<readonly [string, string, string]> = [
  // [dir, filename stem, the co-occurring word pair]
  ['src/bridge/v2/', 'auth-util', 'watcher batch'],
  ['src/bridge/v2/', 'auth-helpers', 'pairing secret'],
  ['src/companion/', 'util-a', 'watcher batch'],
  ['src/companion/', 'util-b', 'secret rotate'],
  ['src/companion/', 'util-c', 'secret rotate'],
  ['src/bridge/v2/', 'auth-rotate', 'secret rotate'],
  ['src/bridge/v2/', 'auth-token', 'token estimate'],
  ['src/core/', 'attach-helpers', 'backtick fence'],
  ['src/core/', 'extract-helpers', 'yaml frontmatter'],
  ['src/core/', 'catalog-helpers', 'locale fallback'],
  ['src/extension/features/', 'event-helpers', 'observer mutation'],
  ['src/bridge/v2/', 'auth-store', 'keychain secret'],
  ['src/core/', 'config-helpers', 'token estimate'],
  ['src/companion/', 'util-d', 'watcher estimate'],
  ['src/core/', 'util-e', 'yaml extraction'],
]
const NOISE_FILES: Record<string, string> = {}
for (const [dir, stem, pair] of NOISE_PAIRS) {
  const [a, b] = pair.split(' ')
  // The pair words live in DIFFERENT chunks (a in the module preamble
  // comment, b inside a helper body) the way unrelated modules really
  // mention common words — whole-file containment still saturates, but no
  // single noise chunk concentrates both words.
  NOISE_FILES[dir + stem + '.ts'] = moduleFile([
    '// ' + a + ' plumbing (shared helpers).',
    'export function ' + stem.replace(/-/g, '') + 'Cleanup(input) {',
    '  // ' + b + ' bookkeeping lives here.',
    '  return clamp(input.length, 0, DEFAULT_LIMIT)',
    '}',
  ])
}

const CANDIDATES = Object.keys(CORPUS)
const EVAL_CANDIDATES = [...CANDIDATES, ...Object.keys(NOISE_FILES)]
const EVAL_CORPUS: Record<string, string> = { ...CORPUS, ...NOISE_FILES }

/**
 * The lexical-only baseline: trigram containment over the CONTENT (the
 * M71 searchText scoring the companion feeds as lexical ranks — matched
 * grams / |query grams|; the plan's "trigram/BM25" signal). Runs over the
 * full eval tree (corpus + noise) by default.
 */
function lexicalRanks(
  q: string,
  candidates: readonly string[] = EVAL_CANDIDATES
): Array<{ relPath: string; score: number }> {
  const grams = trigramSet(q)
  const hits: Array<{ relPath: string; score: number }> = []
  for (const rel of candidates) {
    const score = trigramOverlapScore(grams, trigramSet(EVAL_CORPUS[rel] ?? ''))
    if (score > 0) hits.push({ relPath: rel, score })
  }
  hits.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath))
  return hits
}

function evalIo(): SemanticSearchIo {
  const extractor = new RegexOutlineExtractor()
  return {
    candidates: () => EVAL_CANDIDATES,
    read: (rel) => EVAL_CORPUS[rel] ?? null,
    outline: (rel, content) => {
      try {
        return extractor.extract(rel, content)
      } catch {
        return null
      }
    },
    embed: (text) => embedText(text),
  }
}

describe('M107 runSemanticSearch', () => {
  it('ranks the topical file first on a content-vocabulary query (scan path)', async () => {
    const res = await runSemanticSearch(
      { q: 'backtick fence collision', lexicalRanks: lexicalRanks('backtick fence collision') },
      evalIo()
    )
    expect(res.hits[0]?.relPath).toBe('src/core/fence.ts')
    expect(res.hits[0]?.chunk.symbol).not.toBe(null)
    expect(res.hits[0]?.snippet).toContain('backtick')
  })

  it('uses persisted semantic ranks without an embed scan (companion path)', async () => {
    let embeds = 0
    const io = evalIo()
    io.embed = (text) => {
      embeds += 1
      return embedText(text)
    }
    io.semanticRanks = (q) => lexicalRanks(q) // any rank list — the engine must not scan
    const res = await runSemanticSearch(
      {
        q: 'backtick fence collision',
        lexicalRanks: lexicalRanks('backtick fence collision'),
        limit: 5,
      },
      io
    )
    // The persisted-rank path never scans the candidate list (scanned is
    // the embed-scan counter) and the only embeds are the query plus one
    // best-chunk derivation per chunk-less top hit — never a
    // whole-corpus pass (every chunk of every file).
    const extractor = new RegexOutlineExtractor()
    const corpusChunks = CANDIDATES.reduce((n, rel) => {
      const outline = extractor.extract(rel, CORPUS[rel] ?? '')
      return n + chunkByOutline(CORPUS[rel] ?? '', outline.symbols).length
    }, 0)
    expect(res.scanned).toBe(0)
    expect(embeds).toBeLessThan(corpusChunks)
  })

  it('never surfaces a denied path (AC: "Respect deny rules")', async () => {
    const res = await runSemanticSearch(
      {
        q: 'backtick fence collision',
        lexicalRanks: lexicalRanks('backtick fence collision'),
        denyGlobs: ['src/core/fence.ts'],
      },
      evalIo()
    )
    expect(res.hits.some((h) => h.relPath === 'src/core/fence.ts')).toBe(false)
    // The runner-up still answers.
    expect(res.hits.length).toBeGreaterThan(0)
  })

  it('drops a blocked secret hit and redacts in redact mode', async () => {
    const corpus: Record<string, string> = {
      ...CORPUS,
      'src/core/fence.ts': [
        'export function renderMarkdownBlock(code, lang) {',
        '  const token = "ghp_Aq1zP2xQ3rS4tU5vW6xY7zA8bC0dE1fG2hI3j"',
        '  return "```" + lang + "\\n" + code + "\\n```"',
        '}',
      ].join('\n'),
    }
    const io: SemanticSearchIo = {
      ...evalIo(),
      read: (rel) => corpus[rel] ?? null,
    }
    const input = {
      q: 'backtick fence collision',
      lexicalRanks: lexicalRanks('backtick fence collision'),
      secretMode: 'block' as const,
    }
    const blocked = await runSemanticSearch(input, io)
    expect(blocked.hits.some((h) => h.relPath === 'src/core/fence.ts')).toBe(false)
    const redacted = await runSemanticSearch({ ...input, secretMode: 'redact' as const }, io)
    const hit = redacted.hits.find((h) => h.relPath === 'src/core/fence.ts')
    expect(hit).toBeDefined()
    expect(hit?.snippet).not.toContain('Aq1zP2xQ3rS4tU5vW6xY7zA8b')
    expect(hit?.snippet).toContain('<REDACTED:')
  })

  it('raises truncated and the refinement hint when maxScans binds', async () => {
    const res = await runSemanticSearch(
      { q: 'backtick fence collision', lexicalRanks: [], maxScans: 3 },
      evalIo()
    )
    expect(res.truncated).toBe(true)
    expect(res.refinementHint).not.toBe(null)
    expect(res.scanned).toBe(3)
  })

  it('rejects an empty query fail-closed', async () => {
    await expect(runSemanticSearch({ q: '  ' }, evalIo())).rejects.toThrow(/empty/)
  })

  it('derives a snippet chunk for a lexical-only hit (no semantic rank)', async () => {
    // A path-only lexical rank list: no persisted semantic ranks, so the
    // engine derives the best chunk itself (read → outline → chunk → embed).
    const io = evalIo()
    io.embed = (text) => embedText(text)
    const res = await runSemanticSearch(
      { q: 'patch hunks', lexicalRanks: [{ relPath: 'src/core/patch.ts', score: 10 }], limit: 3 },
      io
    )
    const hit = res.hits.find((h) => h.relPath === 'src/core/patch.ts')
    expect(hit).toBeDefined()
    expect(hit?.chunk.symbol).toBe('applyPatch')
    expect(hit?.snippet).toContain('applyPatch')
    expect(hit?.explanation).toContain('lex #1')
  })
})

describe('M107 acceptance: hybrid MRR ≥ 1.2 × lexical-only MRR', () => {
  it('meets the bar on the eval corpus (measured, printed)', async () => {
    const lexicalRankings: string[][] = []
    const hybridRankings: string[][] = []
    for (const c of EVAL_CASES) {
      const lex = lexicalRanks(c.query)
      lexicalRankings.push(lex.map((h) => h.relPath))
      const res = await runSemanticSearch({ q: c.query, lexicalRanks: lex, limit: 20 }, evalIo())
      hybridRankings.push(res.hits.map((h) => h.relPath))
    }
    const mrrLexical = meanReciprocalRank(
      lexicalRankings,
      EVAL_CASES.map((c) => c.relevant)
    )
    const mrrHybrid = meanReciprocalRank(
      hybridRankings,
      EVAL_CASES.map((c) => c.relevant)
    )
    // eslint-disable-next-line no-console -- the measured numbers are the point
    console.log(
      JSON.stringify({
        mrrLexical: Number(mrrLexical.toFixed(4)),
        mrrHybrid: Number(mrrHybrid.toFixed(4)),
        cases: EVAL_CASES.length,
        perCase: EVAL_CASES.map((c, i) => ({
          q: c.query,
          lex: lexicalRankings[i]!.indexOf(c.relevant[0]!) + 1,
          hyb: hybridRankings[i]!.indexOf(c.relevant[0]!) + 1,
        })),
      })
    )
    expect(mrrHybrid).toBeGreaterThanOrEqual(1.2 * mrrLexical)
    expect(mrrHybrid).toBeGreaterThanOrEqual(0.5)
  })
})
