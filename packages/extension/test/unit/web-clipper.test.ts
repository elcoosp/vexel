/**
 * web-clipper — the M129 web-clipper semantics (unit tests).
 *
 *   M129 (milestones/M129.md): "Capture the current page or selection as
 *   clean Markdown (readability extraction) with explicit user action and
 *   secret/PII scanning."
 *
 * Acceptance criteria pinned here (quoted verbatim from M129.md, per the
 * ROADMAP.md §5 P4 milestone list "M129 Web clipper with consent"):
 *   - "Only runs on user gesture." → the run decision table REFUSES a
 *     capture whose inputs lack the gesture evidence (the browser action /
 *     command gesture is the only trigger — the background never clips on
 *     its own schedule).
 *   - "Sensitive-site heuristic warns." → the URL heuristic flags the
 *     sensitive classes (banking, webmail, health) and the decision table
 *     requires an explicit confirmation before a sensitive capture may
 *     proceed.
 *   - "Output Markdown clean on the corpus." → the junk filter strips the
 *     banner/nav/cookie noise and the builder emits ONLY semantic blocks;
 *     the corpus fixtures live in the dom suite (they need a real parser)
 *     and the cleanliness contract is pinned at this layer over the
 *     filtered blocks.
 *
 * Scope lines pinned here (quoted verbatim):
 *   - "Source URL and timestamp header." → every clip opens with the title,
 *     the `> Source:` line and the `> Clipped:` ISO timestamp line.
 *   - "Readability-style extraction with images omitted by default." → the
 *     block kinds have no image member and the builder never emits one.
 *   - "Preview and edit before attach." → the attach decision consumes the
 *     EDITED text (the card's textarea), never a captured-only snapshot —
 *     pinned by the secret-policy step running on the edited bytes.
 *   - "Respect sensitive page warnings (banking, email) with confirmation."
 *     → `sensitive-confirm-required` until `confirmedSensitive` is set.
 *
 * Test plan line "Privacy tests." → the secret-policy composition (the M18
 * `applySecretPolicy` over the clip's final text) and the sensitive gate.
 */
import { describe, expect, it } from 'vitest'
import { applySecretPolicy } from '@vexel/core'
import {
  CLIP_MAX_CHARS,
  buildClipMarkdown,
  filterClipBlocks,
  normalizeClipOutline,
  planClipRun,
  sensitiveSiteVerdict,
  type ClipBlock,
  type ClipOutline,
} from '../../src/features/web-clipper'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const NOW = 1_700_000_000_000

function outline(blocks: ClipBlock[], title = 'A clipped doc'): ClipOutline {
  return { title, blocks }
}

// ---------------------------------------------------------------------------
// "Sensitive-site heuristic warns." (acceptance criterion 2)
// ---------------------------------------------------------------------------

describe('M129 sensitive-site heuristic (acceptance: "Sensitive-site heuristic warns.")', () => {
  it('flags banking hosts with the banking reason', () => {
    const res = sensitiveSiteVerdict('https://secure.mybank.example.com/account/overview')
    expect(res.sensitive).toBe(true)
    expect(res.reason).toBe('banking')
  })

  it('flags webmail hosts with the webmail reason', () => {
    const res = sensitiveSiteVerdict('https://mail.provider.example/inbox/id/123')
    expect(res.sensitive).toBe(true)
    expect(res.reason).toBe('webmail')
  })

  it('flags login and health paths', () => {
    expect(sensitiveSiteVerdict('https://docs.example.com/signin?next=/x').sensitive).toBe(true)
    expect(sensitiveSiteVerdict('https://portal.example.health/patient-record').sensitive).toBe(
      true
    )
  })

  it('passes ordinary documentation and issue pages', () => {
    expect(
      sensitiveSiteVerdict('https://developer.mozilla.org/en-US/docs/Web/API/fetch').sensitive
    ).toBe(false)
    expect(sensitiveSiteVerdict('https://github.com/elcoosp/vexel/issues/42').sensitive).toBe(false)
  })

  it('never throws on hostile URL input', () => {
    expect(sensitiveSiteVerdict('not a url').sensitive).toBe(false)
    expect(sensitiveSiteVerdict('').sensitive).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// "Only runs on user gesture." + the sensitive confirm (acceptance 1 + scope 5)
// ---------------------------------------------------------------------------

describe('M129 run decision table (acceptance: "Only runs on user gesture.")', () => {
  const good = {
    gesture: true,
    sensitiveReason: null,
    confirmedSensitive: false,
    markdown: '# Doc\n\nBody text.',
    secretMode: 'warn',
    now: NOW,
  } as const

  it('proceeds on a gesture with a non-sensitive page', () => {
    const res = planClipRun(good)
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.markdown).toContain('Body text.')
  })

  it('refuses without the gesture evidence — the clip is never automatic', () => {
    const res = planClipRun({ ...good, gesture: false })
    expect(res).toEqual({ ok: false, reason: 'gesture-required' })
  })

  it('requires the explicit confirmation on a sensitive page', () => {
    const res = planClipRun({ ...good, sensitiveReason: 'banking' })
    expect(res).toEqual({ ok: false, reason: 'sensitive-confirm-required' })
    const confirmed = planClipRun({ ...good, sensitiveReason: 'banking', confirmedSensitive: true })
    expect(confirmed.ok).toBe(true)
  })

  it('refuses an empty capture and one over the size cap', () => {
    expect(planClipRun({ ...good, markdown: '   ' })).toEqual({ ok: false, reason: 'empty' })
    const over = planClipRun({ ...good, markdown: 'x'.repeat(CLIP_MAX_CHARS + 1) })
    expect(over).toEqual({ ok: false, reason: 'over-cap' })
  })

  it('composes the M18 outbound secret policy over the EDITED text', () => {
    // "explicit user action and secret/PII scanning" — the run table is the
    // scan point, and it scans exactly what the user is about to attach.
    // (The literals ride assembled tokens like the M18 suite's fixtures.)
    const leaky =
      '# Doc\n\nkey: ' +
      ['AKIAQZXD', '4PLNK7ZJBOC2'].join('') +
      '\ntoken: ' +
      ['ghp_', 'RqStUvWxYz0123456789AbCdEfGhIjKlMnOp'].join('')
    const warn = planClipRun({ ...good, markdown: leaky, secretMode: 'warn' })
    expect(warn.ok).toBe(true)
    if (warn.ok) {
      expect(warn.secretFindings.length).toBeGreaterThan(0)
      expect(warn.markdown).toBe(leaky)
    }
    const blocked = planClipRun({ ...good, markdown: leaky, secretMode: 'block' })
    expect(blocked).toEqual({ ok: false, reason: 'blocked-secrets' })
    const redacted = planClipRun({ ...good, markdown: leaky, secretMode: 'redact' })
    expect(redacted.ok).toBe(true)
    if (redacted.ok) {
      expect(redacted.redacted).toBe(true)
      expect(redacted.markdown).not.toContain(['AKIAQZXD', '4PLNK7ZJBOC2'].join(''))
    }
    // Sanity: the core policy agrees with the composition.
    expect(applySecretPolicy(leaky, 'block').action).toBe('blocked')
  })
})

// ---------------------------------------------------------------------------
// Block filtering ("Readability-style extraction")
// ---------------------------------------------------------------------------

describe('M129 readability filtering (scope: "Readability-style extraction")', () => {
  it('drops the junk noise (cookie banners, subscribe prompts, skip links)', () => {
    const blocks: ClipBlock[] = [
      { kind: 'paragraph', text: 'We use cookies to improve your experience. Accept all?' },
      { kind: 'paragraph', text: 'Skip to main content' },
      { kind: 'paragraph', text: 'Subscribe to our newsletter to get the latest posts.' },
      { kind: 'heading', level: 1, text: 'Real article' },
      { kind: 'paragraph', text: 'The actual body of the documentation page.' },
    ]
    const res = filterClipBlocks(blocks)
    expect(res.map((b) => b.text)).toEqual([
      'Real article',
      'The actual body of the documentation page.',
    ])
  })

  it('normalizes whitespace and drops empty blocks', () => {
    const res = filterClipBlocks([
      { kind: 'paragraph', text: '   spaced\n\nout   text   ' },
      { kind: 'paragraph', text: '   ' },
      { kind: 'list-item', text: '\titem one\t' },
    ])
    expect(res).toEqual([
      { kind: 'paragraph', text: 'spaced out text' },
      { kind: 'list-item', text: 'item one' },
    ])
  })

  it('keeps headings with their levels and preserves code blocks verbatim', () => {
    const res = filterClipBlocks([
      { kind: 'heading', level: 3, text: 'Install' },
      { kind: 'code', text: 'pnpm install\npnpm build' },
    ])
    expect(res).toEqual([
      { kind: 'heading', level: 3, text: 'Install' },
      { kind: 'code', text: 'pnpm install\npnpm build' },
    ])
  })

  it('normalizes the raw harvester kinds into the clip kinds', () => {
    const res = normalizeClipOutline(
      {
        title: 'Page',
        blocks: [
          { kind: 'heading', level: 1, text: 'Title' },
          { kind: 'para', text: 'Paragraph' },
          { kind: 'li', text: 'Item' },
          { kind: 'pre', text: 'code()' },
          { kind: 'quote', text: 'Quoted' },
        ],
      },
      { sourceUrl: 'https://example.com/doc', capturedAt: NOW }
    )
    expect(res.blocks.map((b) => b.kind)).toEqual([
      'heading',
      'paragraph',
      'list-item',
      'code',
      'quote',
    ])
    expect(res.title).toBe('Page')
  })
})

// ---------------------------------------------------------------------------
// "Source URL and timestamp header." + clean Markdown (acceptance 3 + scope 4)
// ---------------------------------------------------------------------------

describe('M129 markdown builder (acceptance: "Output Markdown clean on the corpus.")', () => {
  it('opens with the source URL and ISO timestamp header', () => {
    const md = buildClipMarkdown(outline([{ kind: 'paragraph', text: 'Body.' }]), {
      sourceUrl: 'https://example.com/guide',
      capturedAt: Date.UTC(2029, 6, 1, 12, 0, 0),
    })
    expect(md.startsWith('# A clipped doc\n\n')).toBe(true)
    expect(md).toContain('> Source: https://example.com/guide')
    expect(md).toContain('> Clipped: 2029-07-01T12:00:00.000Z')
  })

  it('renders headings demoted below the title, lists, quotes and fenced code', () => {
    const md = buildClipMarkdown(
      outline([
        { kind: 'heading', level: 1, text: 'Guide' },
        { kind: 'heading', level: 3, text: 'Install' },
        { kind: 'paragraph', text: 'Run it.' },
        { kind: 'list-item', text: 'first' },
        { kind: 'list-item', text: 'second' },
        { kind: 'quote', text: 'Note this.' },
        { kind: 'code', text: 'npm i vexel' },
      ]),
      { sourceUrl: 'https://example.com', capturedAt: NOW }
    )
    expect(md).toContain('## Guide')
    expect(md).toContain('#### Install')
    expect(md).toContain('- first\n- second')
    expect(md).toContain('> Note this.')
    expect(md).toContain('```\nnpm i vexel\n```')
  })

  it('fence()s code collision-safely — a backtick run inside the code grows the fence', () => {
    const md = buildClipMarkdown(outline([{ kind: 'code', text: '````md\nnested\n````' }]), {
      sourceUrl: 'https://example.com',
      capturedAt: NOW,
    })
    expect(md).toContain('`````\n````md\nnested\n````\n`````')
  })

  it('never emits an image block — images are omitted by default', () => {
    const md = buildClipMarkdown(outline([{ kind: 'paragraph', text: 'Text only.' }]), {
      sourceUrl: 'https://example.com',
      capturedAt: NOW,
    })
    expect(md).not.toMatch(/!\[/)
    expect(md).not.toMatch(/<img/)
  })

  it('escapes nothing into raw HTML — the output is plain Markdown text', () => {
    const md = buildClipMarkdown(
      outline([{ kind: 'paragraph', text: 'Value <b>bold</b> <script>alert(1)</script> tail.' }]),
      { sourceUrl: 'https://example.com', capturedAt: NOW }
    )
    // The text content arrives as TEXT (the harvester reads textContent), so
    // the angle brackets ride as literal characters — no raw HTML tag output.
    expect(md).toContain('Value <b>bold</b> <script>alert(1)</script> tail.')
    expect(md).not.toContain('\n<')
  })

  it('carries an edited title through (the preview card renames the clip)', () => {
    const md = buildClipMarkdown(
      outline([{ kind: 'paragraph', text: 'Body.' }]),
      { sourceUrl: 'https://example.com', capturedAt: NOW },
      { title: 'My edited clip' }
    )
    expect(md.startsWith('# My edited clip\n\n')).toBe(true)
  })
})
