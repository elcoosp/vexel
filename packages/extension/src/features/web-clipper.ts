/**
 * M129 (milestones/M129.md) — the web-clipper semantics.
 *
 *   "Capture the current page or selection as clean Markdown (readability
 *    extraction) with explicit user action and secret/PII scanning."
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Optional host permission requested on demand (activeTab)." → the
 *     background clipper never holds a host permission at rest (the M121
 *     discipline); the capture rides the browser-action/command gesture
 *     (activeTab) or the on-demand per-origin grant, and this module only
 *     models the decision — the transport lives in background/clipper-net.
 *   "Readability-style extraction with images omitted by default." → the
 *     block vocabulary has NO image member and the builder never emits
 *     one; the extraction filtering is a pure block pass so the in-page
 *     harvester (the only DOM-aware piece) stays a thin tag walker.
 *   "Preview and edit before attach." → the run decision table consumes
 *     the EDITED text; the secret scan (the M18 outbound policy) runs on
 *     exactly the bytes about to be attached.
 *   "Source URL and timestamp header." → every clip opens with the title,
 *     the `> Source:` line and the `> Clipped:` ISO timestamp line.
 *   "Respect sensitive page warnings (banking, email) with confirmation."
 *     → the URL heuristic flags the sensitive classes and the run table
 *     refuses until the user confirms.
 *
 * Acceptance criteria pinned here:
 *   - "Only runs on user gesture." → `planClipRun` answers
 *     `gesture-required` without the gesture evidence; the background
 *     command/action listener is the only producer of that evidence.
 *   - "Sensitive-site heuristic warns." → `sensitiveSiteVerdict` +
 *     `sensitive-confirm-required`.
 *   - "Output Markdown clean on the corpus." → `filterClipBlocks` strips
 *     the banner/nav noise and `buildClipMarkdown` emits only semantic
 *     blocks; the fixture corpus itself lives in the dom suite (it needs a
 *     real HTML parser), the cleanliness contract is pinned here.
 *
 * PURE module (no DOM, no chrome.* — exactly the intake.ts discipline):
 * the harvester (in-page), the background gate, the preview card and the
 * attach path share one seam.
 */
import { applySecretPolicy, fence, type SecretFinding } from '@vexel/core'
import type { SecretScanMode } from '../settings/schema'

// ---------------------------------------------------------------------------
// Shapes (the pure block vocabulary — no image member by construction)
// ---------------------------------------------------------------------------

export type ClipBlockKind = 'heading' | 'paragraph' | 'list-item' | 'code' | 'quote'

export interface ClipBlock {
  kind: ClipBlockKind
  /** Heading level 1..6 (headings only). */
  level?: number
  text: string
}

export interface ClipOutline {
  title: string
  blocks: readonly ClipBlock[]
}

export interface ClipSourceMeta {
  sourceUrl: string
  /** Epoch ms — rendered as the ISO `> Clipped:` header line. */
  capturedAt: number
}

export interface ClipBuildOptions {
  /** The edited title (the preview card renames the clip before attach). */
  title?: string
}

/**
 * The raw harvester kinds (the in-page walker reads TAG NAMES; this module
 * normalizes them). The canonical clip kinds are accepted too — the filter
 * is idempotent over its own output (a filtered outline passes through
 * unchanged), which the panel's edit loop relies on.
 */
export type ClipRawBlockKind = 'heading' | 'para' | 'li' | 'pre' | 'quote' | ClipBlockKind

export interface ClipRawBlock {
  kind: ClipRawBlockKind
  level?: number
  text: string
}

export interface ClipRawOutline {
  title: string
  blocks: readonly ClipRawBlock[]
}

/** The clip size cap (a whole-page capture is bounded, never unbounded). */
export const CLIP_MAX_CHARS = 512_000

// ---------------------------------------------------------------------------
// The sensitive-site heuristic (acceptance 2: "Sensitive-site heuristic
// warns.")
// ---------------------------------------------------------------------------

export type ClipSensitiveReason = 'banking' | 'webmail' | 'health'

/**
 * Host/path tokens per sensitive class. Provenance-commented, deliberately
 * narrow (a false positive costs the user one confirmation click; a false
 * negative costs privacy), matched case-insensitively on hostname labels
 * and the path — never the query string (a `?next=/inbox` param must not
 * flag a docs page).
 */
const SENSITIVE_HOST_TOKENS: readonly (readonly [ClipSensitiveReason, readonly string[]])[] = [
  ['banking', ['bank', 'banking', 'paypal', 'stripe', 'wise', 'revolut', 'klarna', 'venmo']],
  ['webmail', ['mail', 'gmail', 'outlook', 'inbox', 'webmail', 'owa']],
  ['health', ['health', 'patient', 'medical', 'clinic', 'pharmacy']],
]

const SENSITIVE_PATH_PATTERNS: readonly (readonly [ClipSensitiveReason, RegExp])[] = [
  ['banking', /\/(?:account|accounts|statement|transfer|pay|wallet|billing)\b/i],
  ['webmail', /\/(?:inbox|message|compose|folder)\b/i],
  ['health', /\/(?:patient|record|prescription|appointment)\b/i],
  ['banking', /(?:sign-?in|log-?in|signin|login|authenticate)/i],
]

/**
 * "Sensitive-site heuristic warns." — banking / webmail / health classes
 * over hostname labels and path segments. Hostile input (non-URLs) answers
 * not-sensitive, never throws.
 */
export function sensitiveSiteVerdict(url: string): {
  sensitive: boolean
  reason: ClipSensitiveReason | null
} {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { sensitive: false, reason: null }
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { sensitive: false, reason: null }
  }
  const host = parsed.hostname.toLowerCase()
  const labels = host.split('.')
  const path = parsed.pathname
  for (const [reason, tokens] of SENSITIVE_HOST_TOKENS) {
    if (labels.some((label) => tokens.includes(label))) return { sensitive: true, reason }
  }
  // A path match only counts when the host itself is not clearly neutral
  // documentation infrastructure (a /login on a docs portal is still a
  // credential surface — the heuristic warns, one click confirms).
  for (const [reason, pattern] of SENSITIVE_PATH_PATTERNS) {
    if (pattern.test(path) || pattern.test(host)) return { sensitive: true, reason }
  }
  return { sensitive: false, reason: null }
}

// ---------------------------------------------------------------------------
// Readability block filtering (scope: "Readability-style extraction")
// ---------------------------------------------------------------------------

/**
 * The junk noise the extraction drops (the "Output Markdown clean on the
 * corpus." acceptance). Provenance-commented patterns — banner/consent/
 * newsletter/skip-link boilerplate — matched on the NORMALIZED text.
 */
const JUNK_PATTERNS: readonly RegExp[] = [
  /^we use cookies\b/i, // consent banners
  /^this (?:site|website) uses cookies\b/i,
  /^accept (?:all )?cookies?\b/i,
  /^skip to (?:main )?content$/i, // a11y skip links
  /^subscribe (?:to|for)\b/i, // newsletter prompts
  /^sign up for (?:our )?newsletter\b/i,
  /^share (?:this|it) (?:on|with)\b/i, // share rails
  /^follow (?:us|me) on\b/i,
  /^(?:advertisement|sponsored)\b/i, // ad frames that leak text
]

/** Collapse whitespace runs — headings/paragraphs render on one line. */
function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function isJunk(text: string): boolean {
  for (const pattern of JUNK_PATTERNS) {
    if (pattern.test(text)) return true
  }
  return false
}

/**
 * The pure filter over the harvester's raw blocks: normalize whitespace,
 * drop empties and the junk patterns, map the raw kinds onto the clip
 * vocabulary. Code blocks ride VERBATIM (whitespace inside a pre is
 * content — only the outer blank edges are trimmed).
 */
export function filterClipBlocks(raw: readonly ClipRawBlock[]): ClipBlock[] {
  const out: ClipBlock[] = []
  for (const block of raw) {
    if (block.kind === 'pre' || block.kind === 'code') {
      const text = block.text.replace(/^\n+|\n+$/g, '')
      if (text !== '') out.push({ kind: 'code', text })
      continue
    }
    const text = normalizeText(block.text)
    if (text === '' || isJunk(text)) continue
    if (block.kind === 'heading') {
      out.push({ kind: 'heading', level: Math.min(6, Math.max(1, block.level ?? 1)), text })
    } else if (block.kind === 'li' || block.kind === 'list-item') {
      out.push({ kind: 'list-item', text })
    } else if (block.kind === 'quote') {
      out.push({ kind: 'quote', text })
    } else {
      out.push({ kind: 'paragraph', text })
    }
  }
  return out
}

/**
 * The harvester → clip outline seam: normalize the raw kinds, drop the
 * junk, and default the title. The preview card consumes this; the
 * attach path never sees a raw block.
 */
export function normalizeClipOutline(raw: ClipRawOutline, meta: ClipSourceMeta): ClipOutline {
  void meta
  return { title: normalizeText(raw.title), blocks: filterClipBlocks(raw.blocks) }
}

// ---------------------------------------------------------------------------
// Markdown building (scope: "Source URL and timestamp header.")
// ---------------------------------------------------------------------------

function headingLine(block: ClipBlock, demoteBy: number): string {
  const level = Math.min(6, Math.max(2, (block.level ?? 1) + demoteBy))
  return '#'.repeat(level) + ' ' + block.text
}

/**
 * The clip document: `# <title>`, the `> Source:` and `> Clipped:` header
 * lines, then the semantic blocks. Headings are demoted BELOW the title
 * (the clip's own heading is the title), lists merge into runs, quotes
 * render as one `>` block, and code goes through the M1 core `fence` —
 * collision-safe by construction. Images are omitted by default (there is
 * no image block kind to render — the scope's default is structural).
 */
export function buildClipMarkdown(
  outline: ClipOutline,
  meta: ClipSourceMeta,
  opts?: ClipBuildOptions
): string {
  const title = (opts?.title ?? outline.title).trim() || 'Clipped page'
  const lines: string[] = [
    '# ' + title,
    '',
    '> Source: ' + meta.sourceUrl,
    '> Clipped: ' + new Date(meta.capturedAt).toISOString(),
    '',
  ]
  // Demote everything found in the page by the clip title's own level (1):
  // an H1 in the page must not fight the clip's H1.
  const demoteBy = 1
  let lastWasListItem = false
  for (const block of outline.blocks) {
    if (block.kind === 'heading') {
      lines.push('', headingLine(block, demoteBy))
      lastWasListItem = false
    } else if (block.kind === 'list-item') {
      if (!lastWasListItem) lines.push('')
      lines.push('- ' + block.text)
      lastWasListItem = true
    } else if (block.kind === 'quote') {
      lines.push('', '> ' + block.text)
      lastWasListItem = false
    } else if (block.kind === 'code') {
      lines.push('', fence(block.text))
      lastWasListItem = false
    } else {
      lines.push('', block.text)
      lastWasListItem = false
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n') + '\n'
}

// ---------------------------------------------------------------------------
// The run decision table (acceptance 1: "Only runs on user gesture.")
// ---------------------------------------------------------------------------

export interface ClipRunInputs {
  /** The browser action / command gesture evidence (never fabricated). */
  gesture: boolean
  /** The heuristic verdict over the capture's source URL. */
  sensitiveReason: ClipSensitiveReason | null
  /** The user confirmed the sensitive-page warning in the preview card. */
  confirmedSensitive: boolean
  /** The EDITED markdown about to attach (the preview card's text). */
  markdown: string
  /** The M18 outbound scan mode (`secrets.scanMode`). */
  secretMode: SecretScanMode
  now?: number
}

export type ClipRunPlan =
  | {
      ok: true
      markdown: string
      redacted: boolean
      secretFindings: readonly SecretFinding[]
    }
  | {
      ok: false
      reason:
        | 'gesture-required'
        | 'sensitive-confirm-required'
        | 'empty'
        | 'over-cap'
        | 'blocked-secrets'
    }

/**
 * The attach gate, in order: gesture → sensitive confirm → empty → cap →
 * the M18 outbound secret policy (off/warn/redact/block — the redact mode
 * rewrites the attached text, block refuses with `blocked-secrets`). Every
 * refusal is a typed reason the card surfaces, never a silent drop.
 */
export function planClipRun(inputs: ClipRunInputs): ClipRunPlan {
  if (inputs.gesture !== true) return { ok: false, reason: 'gesture-required' }
  if (inputs.sensitiveReason !== null && inputs.confirmedSensitive !== true) {
    return { ok: false, reason: 'sensitive-confirm-required' }
  }
  const markdown = inputs.markdown
  if (markdown.trim() === '') return { ok: false, reason: 'empty' }
  if (markdown.length > CLIP_MAX_CHARS) return { ok: false, reason: 'over-cap' }
  const policy = applySecretPolicy(markdown, inputs.secretMode)
  if (policy.action === 'blocked') return { ok: false, reason: 'blocked-secrets' }
  return {
    ok: true,
    markdown: policy.action === 'redacted' ? policy.content : markdown,
    redacted: policy.action === 'redacted',
    secretFindings: policy.findings,
  }
}

// ---------------------------------------------------------------------------
// The present decision table (the background → page hand-off)
// ---------------------------------------------------------------------------

export interface ClipPresentInputs {
  /** The command/action gesture that harvested the page. */
  gesture: boolean
  /** The harvester produced at least one content block. */
  hasBlocks: boolean
  sensitiveReason: ClipSensitiveReason | null
}

export type ClipPresentPlan =
  | { ok: true; sensitiveReason: ClipSensitiveReason | null }
  | { ok: false; reason: 'gesture-required' | 'empty-capture' }

/**
 * Whether a harvested capture may open the preview card AT ALL: the same
 * gesture rule (the background never pushes a card on its own schedule)
 * plus the empty-capture refusal — a harvest that found nothing content
 * shaped opens nothing instead of an empty editor.
 */
export function planClipPresent(inputs: ClipPresentInputs): ClipPresentPlan {
  if (inputs.gesture !== true) return { ok: false, reason: 'gesture-required' }
  if (!inputs.hasBlocks) return { ok: false, reason: 'empty-capture' }
  return { ok: true, sensitiveReason: inputs.sensitiveReason }
}
