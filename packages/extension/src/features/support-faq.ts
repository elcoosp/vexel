/**
 * support-faq — the M193 searchable local FAQ with Doctor links.
 *
 *   M193 (milestones/M193.md), scope task 3: "FAQ with search and
 *   Doctor links." (the milestone goal's "searchable local FAQ/assistant
 *   for common problems")
 *
 * The corpus is DATA shipped with the extension (the M58 capability-
 * matrix / M175 cookbook discipline: content corpora are data, the UI
 * chrome around them is localized) — searched locally with weighted
 * token overlap, answered by the error viewer's suggestion block, and
 * linked to the Doctor: every entry that addresses a checkable failure
 * carries `doctorCheck`, the id of a REAL `doctor.ts` check
 * (`DoctorCheckId`), so a suggestion always names a check the Doctor
 * page can actually run — the link cannot 404 inside the product (the
 * unit suite validates every id against the exported id list).
 *
 * The search is deterministic: weighted token overlap (keywords ×3,
 * title ×2, body ×1) with a scope bonus, stable tie-break by corpus
 * order, and a zero-overlap query answers NOTHING — an honest empty
 * result, never a filler hit (the M49 payload-first honesty rule).
 *
 * PURE module (no DOM, no chrome.*, no network — the PRIV-04 source
 * guard scans every `src/features/` module).
 */
import type { ErrorGroup } from './error-capture.ts'

// ---------------------------------------------------------------------------
// The Doctor check ids (the real doctor.ts engine's vocabulary)
// ---------------------------------------------------------------------------

/** The ids `doctor.ts` runs — FAQ doctor links validate against this list. */
export const DOCTOR_CHECK_IDS = [
  'bridge.current',
  'bridge.paired',
  'bridge.reachable',
  'browser.support',
  'features.healthy',
  'folder.connected',
  'folder.permission',
  'storage.quota',
] as const

export type DoctorCheckId = (typeof DOCTOR_CHECK_IDS)[number]

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

export interface FaqEntry {
  /** Stable kebab id (the docs anchor + the triage corpus key). */
  id: string
  title: string
  body: string
  keywords: readonly string[]
  /** The M171 error scopes (and feature names) the entry covers. */
  scopes: readonly string[]
  /** The Doctor check that verifies the entry's fix — undefined when none applies. */
  doctorCheck?: DoctorCheckId
}

export interface FaqHit {
  entry: FaqEntry
  score: number
}

/** Suggestions rendered per viewer refresh (the suggestion block's cap). */
export const FAQ_SUGGESTION_LIMIT = 3

// ---------------------------------------------------------------------------
// The corpus (authored from the real surfaces: the M38 Doctor checks,
// the M171 scopes, the M7 adapter, the M39 paste pipeline, the M17 write path)
// ---------------------------------------------------------------------------

export const FAQ_ENTRIES: readonly FaqEntry[] = [
  {
    id: 'bridge-unreachable',
    title: 'The bridge is unreachable',
    body: 'The local bridge answers the health check on loopback only. Restart the bridge process, confirm no firewall blocks 127.0.0.1 on the bridge port, then run the Doctor reachability check from the options page.',
    keywords: [
      'bridge',
      'unreachable',
      'health',
      'loopback',
      'refused',
      'connection',
      'offline',
      'background',
    ],
    scopes: ['bridge', 'background'],
    doctorCheck: 'bridge.reachable',
  },
  {
    id: 'bridge-pairing',
    title: 'The bridge is not paired (or pairing expired)',
    body: 'Pairing grants the extension its request token. Re-run the pairing step on the options page; the Doctor pairing check shows whether a valid, unexpired pair exists.',
    keywords: ['bridge', 'pairing', 'paired', 'expired', 'token', 'pair', 'unpaired'],
    scopes: ['bridge'],
    doctorCheck: 'bridge.paired',
  },
  {
    id: 'folder-permission',
    title: 'The workspace folder refused access',
    body: 'A folder the page cannot reach is usually a permission or confinement refusal. Reconnect the folder, confirm the path stays inside the registered workspace, then run the Doctor permission check.',
    keywords: [
      'folder',
      'permission',
      'access',
      'denied',
      'workspace',
      'confinement',
      'path',
      'register',
    ],
    scopes: ['fs', 'workspace'],
    doctorCheck: 'folder.permission',
  },
  {
    id: 'folder-disconnected',
    title: 'The connected folder went away',
    body: 'Folder handles do not survive every browser restart. Reconnect the folder from the composer; the Doctor connection check verifies a handle is live before you attach files again.',
    keywords: ['folder', 'disconnected', 'handle', 'reconnect', 'attach', 'files', 'missing'],
    scopes: ['fs'],
    doctorCheck: 'folder.connected',
  },
  {
    id: 'storage-quota',
    title: 'The storage quota check keeps failing',
    body: 'The Doctor storage check reads navigator.storage.estimate for the extension origin. A persistent quota failure usually means the origin storage was evicted — clear the extension storage from the options page and let it rebuild.',
    keywords: [
      'storage',
      'quota',
      'estimate',
      'evicted',
      'persist',
      'navigator',
      'usage',
      'rebuild',
    ],
    scopes: ['storage'],
    doctorCheck: 'storage.quota',
  },
  {
    id: 'browser-support',
    title: 'This browser may not be supported',
    body: 'Vexel targets Chromium-family browsers (Chrome, Edge) and Firefox. Features that need APIs the browser lacks degrade with a visible notice; the Doctor support check lists what the current browser can run.',
    keywords: [
      'browser',
      'support',
      'chrome',
      'edge',
      'firefox',
      'chromium',
      'compatible',
      'version',
    ],
    scopes: ['platform', 'browser'],
    doctorCheck: 'browser.support',
  },
  {
    id: 'repair-failed',
    title: 'A code block did not repair (or repaired wrongly)',
    body: 'Repair v2 is model-driven and idempotent: it only rewrites fenced code blocks it can parse, and a failed repair leaves the original untouched. Check that the block has a language fence, then try the repair action again; persistent failures on one block are a great repro-bundle candidate.',
    keywords: ['repair', 'code', 'block', 'fence', 'highlight', 'broken', 'parse', 'render', 'fix'],
    scopes: ['repair', 'code'],
  },
  {
    id: 'paste-lost',
    title: 'A paste did not land in the composer',
    body: 'The paste pipeline never drops content: a paste that cannot attach is held in the paste plan and restorable from the attachment panel. If a paste vanished, reopen the attachment panel — the held paste is listed there with its restore action.',
    keywords: [
      'paste',
      'clipboard',
      'lost',
      'attach',
      'attachment',
      'composer',
      'restore',
      'drop',
      'drag',
    ],
    scopes: ['paste', 'input'],
  },
  {
    id: 'adapter-drift',
    title: 'Features stopped finding the page (adapter drift)',
    body: 'The adapter is the only code that knows the site DOM, and a site redesign can move anchors. Vexel detects drift with canaries and ships signed selector hot-patches — keep the drift channel enabled on the options page and report the missing anchors with a repro bundle.',
    keywords: [
      'adapter',
      'dom',
      'drift',
      'selector',
      'anchors',
      'composer',
      'detect',
      'missing',
      'google',
    ],
    scopes: ['adapter', 'dom'],
  },
  {
    id: 'repro-bundle-howto',
    title: 'How to build and share a repro bundle',
    body: 'Open the error log on the options page, press Build repro bundle, review the preview (page outline, captured errors, settings digest — content is stripped), then copy or download it and attach it to your GitHub issue yourself. Nothing is sent automatically.',
    keywords: [
      'repro',
      'bundle',
      'report',
      'bug',
      'share',
      'preview',
      'github',
      'support',
      'diagnostics',
      'build',
    ],
    scopes: ['support', 'errors'],
  },
]

// ---------------------------------------------------------------------------
// The search (weighted token overlap — deterministic, honest empties)
// ---------------------------------------------------------------------------

/** Lowercase word tokenizer (shared by querying and entry indexing). */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9_.:-]+/)
    .filter((token) => token.length > 0)
}

interface ScoredEntry {
  entry: FaqEntry
  score: number
}

function scoreEntry(entry: FaqEntry, queryTokens: readonly string[]): number {
  let score = 0
  const titleTokens = new Set(tokenize(entry.title))
  const bodyTokens = new Set(tokenize(entry.body))
  const keywordTokens = new Set(entry.keywords.map((keyword) => keyword.toLowerCase()))
  const scopeTokens = new Set(entry.scopes.map((scope) => scope.toLowerCase()))
  for (const token of queryTokens) {
    if (keywordTokens.has(token)) score += 3
    if (titleTokens.has(token)) score += 2
    if (bodyTokens.has(token)) score += 1
    if (scopeTokens.has(token)) score += 4
  }
  return score
}

/**
 * The deterministic FAQ search: weighted token overlap over keywords
 * (×3), title (×2) and body (×1) with a scope bonus (×4). Zero total
 * score is an honest empty answer; ties keep corpus order (stable, so
 * the viewer renders the same suggestions for the same state).
 */
export function searchFaq(
  query: string,
  opts: { entries?: readonly FaqEntry[]; limit?: number } = {}
): FaqHit[] {
  const entries = opts.entries ?? FAQ_ENTRIES
  const limit = opts.limit ?? FAQ_SUGGESTION_LIMIT
  const queryTokens = tokenize(typeof query === 'string' ? query : '')
  if (queryTokens.length === 0) return []
  const scored: ScoredEntry[] = []
  for (const entry of entries) {
    const score = scoreEntry(entry, queryTokens)
    if (score > 0) scored.push({ entry, score })
  }
  return scored
    .sort((a, b) => b.score - a.score || entries.indexOf(a.entry) - entries.indexOf(b.entry))
    .slice(0, Math.max(0, limit))
    .map((scored) => ({ entry: scored.entry, score: scored.score }))
}

// ---------------------------------------------------------------------------
// The error-viewer workflow (scope → suggestion routing)
// ---------------------------------------------------------------------------

/**
 * The suggestion routing the viewer drives: the group's scope, name and
 * message tokens query the corpus, the scope gets its bonus, and the
 * result is the same deterministic ranking `searchFaq` returns.
 */
export function faqForGroup(
  group: Pick<ErrorGroup, 'signature'> & {
    sample: Pick<ErrorGroup['sample'], 'name' | 'message' | 'scope'>
  },
  opts: { entries?: readonly FaqEntry[]; limit?: number } = {}
): FaqHit[] {
  const query = [group.sample.scope, group.sample.name, group.sample.message].join(' ')
  return searchFaq(query, opts)
}
