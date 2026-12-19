/**
 * core/a11y-conformance — the M174 accessibility conformance engine (pure).
 *
 *   M174 (milestones/M174.md): "Commission an external WCAG 2.2 AA audit,
 *   remediate findings, test with NVDA/JAWS/VoiceOver/TalkBack and publish
 *   a VPAT/ACR."
 *
 * Scope pinned here (quoted verbatim), minus the auditor commissioning —
 * that is the human escalation (ROADMAP §4.1.7: "third-party audits and
 * vendor selection"), and the report carries the pending sign-off honestly
 * instead of pretending it happened:
 * - "Select auditor and scope all surfaces." — the SURFACE REGISTRY is the
 *   scope: every MV3 page the manifest ships, the M30 component gallery
 *   and the stamped AI-Mode composition surface (the content overlay the
 *   browser suite drives through the real content boot). The auditor row
 *   stays `pending-external-audit` until a human selects the vendor.
 * - "Remediation tracker and fixes." — the fail-closed tracker: findings
 *   move open → fixed → verified, `verify` refuses without evidence, and
 *   the M174 acceptance criterion "No open critical/serious findings" is a
 *   computed gate over the tracker, never a prose claim.
 * - "SR matrix testing scripts." — the screen-reader matrix over the core
 *   flows: NVDA / JAWS / VoiceOver / TalkBack × every registered flow,
 *   each card a concrete run sheet (real keys from docs/keyboard-model.md
 *   and docs/shortcuts.md, the expected announcement, the code seam), with
 *   the results validator that fails closed on unknown ids, on `fail`
 *   verdicts without a finding reference and on incomplete strict runs.
 * - "Publish conformance report." — the VPAT/ACR built from the WCAG 2.2
 *   Level A + AA registry (55 success criteria, 4.1.1 removed per the
 *   2.2 spec), the axe sweep over the registered surfaces and the SR
 *   matrix. Byte-deterministic markdown (the M51/M197 no-timestamp
 *   precedent) so the committed report only changes when the evidence
 *   does; `docs/a11y/vpat.json` is its machine twin.
 * - "Regression guard additions." — `ingestAxeReport` turns any
 *   serious/critical violation on ANY registered surface into an open
 *   remediation finding, so the browser-suite gate and this engine fail
 *   together (one report, one tracker, one gate).
 *
 * Acceptance criteria encoded here:
 * - "No open critical/serious findings." — `summarizeRemediation`
 *   computes it; a dirty sweep raises open findings and flips the gate.
 * - "VPAT/ACR published." — `renderVpatMarkdown` + `vpat.json`; the
 *   overall claim is capped at Partially Supports while
 *   `auditSignOff === 'pending-external-audit'` — internal evidence can
 *   never self-certify the audit.
 * - "SR scripts pass for core flows." — `validateSrResults` in strict
 *   mode refuses any pending card; the committed results file records the
 *   honest pending state until the runs happen on real hosts.
 *
 * Privacy model: everything here is LOCAL conformance plumbing — no
 * network primitives, no telemetry; the harness consumes axe/sr verdicts
 * and emits reports.
 *
 * Pure logic only: no `node:` imports, no DOM.
 */

/** Result schema version (bump when the shapes change). */
export const A11Y_CONFORMANCE_VERSION = 'vexel.a11y-conformance/v1'

/** The VPAT report schema (markdown + machine twin). */
export const VPAT_SCHEMA = 'vexel.vpat/v1'

/** The axe sweep artifact schema (written by the browser suite). */
export const AXE_REPORT_SCHEMA = 'vexel.axe-report/v1'

/** The remediation tracker file schema. */
export const REMEDIATION_SCHEMA = 'vexel.a11y-remediation/v1'

/** The screen-reader results file schema. */
export const SR_RESULTS_SCHEMA = 'vexel.sr-matrix/v1'

// ---------------------------------------------------------------------------
// The surface registry ("Select auditor and scope all surfaces")
// ---------------------------------------------------------------------------

export type SurfaceRole = 'extension-page' | 'component-gallery' | 'content-overlay'

export interface A11ySurface {
  /** Stable id; the axe sweep keys its results on it. */
  id: string
  /** The document the sweep loads. */
  page: string
  /** The document title (2.4.2 Page Titled). */
  title: string
  /** The module that mounts the surface (traceability). */
  mountedBy: string
  role: SurfaceRole
}

/** Every Vexel surface the WCAG 2.2 AA scope covers. */
export const A11Y_SURFACES: readonly A11ySurface[] = [
  {
    id: 'popup',
    page: 'popup.html',
    title: 'Vexel',
    mountedBy: 'packages/extension/src/popup.ts',
    role: 'extension-page',
  },
  {
    id: 'options',
    page: 'options.html',
    title: 'Vexel settings',
    mountedBy: 'packages/extension/src/options.ts',
    role: 'extension-page',
  },
  {
    id: 'side-panel',
    page: 'side-panel.html',
    title: 'Vexel workspace',
    mountedBy: 'packages/extension/src/side-panel/main.ts',
    role: 'extension-page',
  },
  {
    id: 'devtools-panel',
    page: 'devtools-panel.html',
    title: 'Vexel DevTools capture',
    mountedBy: 'packages/extension/src/devtools/panel.ts',
    role: 'extension-page',
  },
  {
    id: 'fs-host',
    page: 'fs-host.html?mode=pick (the visible pick window)',
    title: 'Vexel — Connect a folder',
    mountedBy: 'packages/extension/src/fs-host/main.ts (renderPickUi)',
    role: 'extension-page',
  },
  {
    id: 'deep-link',
    page: 'deep-link.html',
    title: 'Vexel import review',
    mountedBy: 'packages/extension/src/deep-link/main.ts',
    role: 'extension-page',
  },
  // vault.html is NOT a UI surface: it is the M20 offscreen document ("No
  // UI." — its own header comment) that owns the AES-GCM cache key. The
  // audit scope covers user-facing surfaces; a headless document has
  // nothing to audit.
  {
    id: 'component-gallery',
    page: 'gallery.html (packages/testkit gallery server)',
    title: 'M30 component gallery',
    mountedBy: 'packages/testkit/src/gallery/build.ts',
    role: 'component-gallery',
  },
  {
    id: 'ai-mode-overlay',
    page: 'www.google.com/search?udm=50 (M8 fixture via the real content boot)',
    title: 'AI-Mode composition surface',
    mountedBy: 'packages/extension/src/content/boot.ts',
    role: 'content-overlay',
  },
]

// ---------------------------------------------------------------------------
// The screen-reader matrix ("SR matrix testing scripts")
// ---------------------------------------------------------------------------

export interface ScreenReaderSpec {
  id: 'nvda' | 'jaws' | 'voiceover' | 'talkback'
  name: string
  os: string
  browser: string
  /** The SR modifier vocabulary the run sheets reference (NVDA key, VO key…). */
  modifier: string
}

/** The M174 doc's matrix: "test with NVDA/JAWS/VoiceOver/TalkBack". */
export const SCREEN_READERS: readonly ScreenReaderSpec[] = [
  { id: 'nvda', name: 'NVDA', os: 'Windows 11', browser: 'Chrome', modifier: 'Insert' },
  { id: 'jaws', name: 'JAWS', os: 'Windows 11', browser: 'Chrome', modifier: 'INSERT' },
  {
    id: 'voiceover',
    name: 'VoiceOver',
    os: 'macOS 15',
    browser: 'Chrome',
    modifier: 'VO (Control+Option)',
  },
  { id: 'talkback', name: 'TalkBack', os: 'Android 15', browser: 'Chrome', modifier: 'local menu' },
]

export interface SrFlow {
  id: string
  /** The registered surface the flow runs on. */
  surface: string
  name: string
  /** What the flow must accomplish (the pass condition). */
  goal: string
  /** The keyboard path, in order, from docs/keyboard-model.md / docs/shortcuts.md. */
  keyboardPath: readonly string[]
  /** What the screen reader must announce for the flow to pass. */
  announcement: string
  /** The code seam that owns the interaction (traceability). */
  entryPoint: string
}

/**
 * The core flows ("SR scripts pass for core flows"). The keyboard paths
 * quote the pinned tables in docs/keyboard-model.md and docs/shortcuts.md
 * — this registry never invents a binding.
 */
export const SR_FLOWS: readonly SrFlow[] = [
  {
    id: 'paste-attach',
    surface: 'ai-mode-overlay',
    name: 'Paste-to-attachment',
    goal: 'A large clipboard paste becomes an announced .txt attachment instead of a truncated paste.',
    keyboardPath: [
      'Focus the Google AI Mode composer (Tab from the page body)',
      'Paste the > 8,000-character fixture (Ctrl+V / Cmd+V)',
      'Tab to the attachment chip Vexel inserted',
    ],
    announcement:
      'The attachment chip announces its file name and size; the composer keeps focus and the paste is not truncated.',
    entryPoint: 'packages/extension/src/features/file-upload.ts',
  },
  {
    id: 'palette-inject',
    surface: 'ai-mode-overlay',
    name: 'Skill palette search and inject',
    goal: 'A skill is found by search and injected without leaving the composer.',
    keyboardPath: [
      'Press / to open the palette',
      'Type the query in the focused search input',
      'ArrowDown / ArrowUp walk the rows (roving tabindex)',
      'Enter inserts the selected row',
      'Esc dismisses the palette (focus returns to the composer)',
    ],
    announcement:
      'The palette opens announced as a dialog with the row count; the focused row announces its name and selection state.',
    entryPoint: 'packages/extension/src/features/palette (machine + rows)',
  },
  {
    id: 'rail-navigate',
    surface: 'ai-mode-overlay',
    name: 'Thread outline navigation',
    goal: 'A long thread is walked by turns/sections/code without scrolling the page.',
    keyboardPath: [
      'Tab into the thread rail (role=tree, "Thread outline")',
      'ArrowDown / ArrowUp walk the visible entries',
      'ArrowRight / ArrowLeft expand/collapse a turn group',
      'Enter jumps to the turn; n / p run next/prev prompt; c runs next code block',
    ],
    announcement:
      'The rail announces the tree with levels; the jumped-to turn or code block is announced on arrival.',
    entryPoint: 'packages/extension/src/features/thread-model.ts',
  },
  {
    id: 'copy-turn',
    surface: 'ai-mode-overlay',
    name: 'Copy turn via the shortcut',
    goal: 'The current turn is copied as clean Markdown with a spoken confirmation.',
    keyboardPath: [
      'Move selection through the rail (ArrowDown/ArrowUp) or stay on the last turn',
      'Press Alt+Shift+C (thread.copyTurn — the M37 registry)',
    ],
    announcement: 'The M33 toast (role=status) announces the copy result with the size in KB.',
    entryPoint: 'packages/extension/src/features/copy-actions.ts',
  },
  {
    id: 'code-save-drawer',
    surface: 'ai-mode-overlay',
    name: 'Save code block to file',
    goal: 'A code block is saved through the drawer with autocomplete and a spoken result.',
    keyboardPath: [
      'Tab to the code block toolbar and activate Save',
      'The path input takes focus with the basename preselected',
      'ArrowDown / ArrowUp walk autocomplete; Tab accepts the suggestion',
      'Enter commits the save; Esc closes the drawer',
    ],
    announcement:
      '"Saving…" is announced through the live region; the result arrives through the role=status toast.',
    entryPoint: 'packages/extension/src/features/code-save.ts',
  },
  {
    id: 'settings-save',
    surface: 'options',
    name: 'Change and save a setting',
    goal: 'A setting is changed and persisted from the keyboard with the group label announced.',
    keyboardPath: [
      'Open the settings page (popup → settings entry)',
      'Tab through the IA groups (M183 registry) to the target control',
      'Change the control (Space toggles switches)',
      'Activate Save (Enter)',
    ],
    announcement:
      'Each group announces its label (3.2.3/2.4.6); the save confirmation arrives through the live region.',
    entryPoint: 'packages/extension/src/options.ts',
  },
  {
    id: 'workspace-view-switch',
    surface: 'side-panel',
    name: 'Switch workspace views',
    goal: 'A workspace view is switched from the keyboard with the guarded decision table.',
    keyboardPath: [
      'Open the side panel workspace (popup → workspace entry)',
      'ArrowDown / ArrowUp move between the six registered views',
      'Enter opens the focused view; Esc falls back / closes',
    ],
    announcement:
      'The view list announces the focused view name; the opened view announces its heading.',
    entryPoint: 'packages/extension/src/side-panel/keyboard.ts',
  },
  {
    id: 'devtools-capture',
    surface: 'devtools-panel',
    name: 'Capture console/network to composer',
    goal: 'A DevTools capture is composed and attached with redaction applied.',
    keyboardPath: [
      'Open the DevTools panel page',
      'Tab to the capture selector and choose the collector (ArrowDown/ArrowUp)',
      'Enter runs the capture',
      'Tab to Attach and activate (Enter)',
    ],
    announcement:
      'The capture result announces the item count and the redaction note before the attach lands.',
    entryPoint: 'packages/extension/src/features/devtools-capture.ts',
  },
  {
    id: 'folder-grant',
    surface: 'fs-host',
    name: 'Grant a workspace folder',
    goal: 'A folder is granted through the host page with the scope stated before confirm.',
    keyboardPath: [
      'Open the folder-host page',
      'Tab to the folder picker and activate (Enter)',
      'Tab to the scope summary; the grant policy is read by the SR',
      'Activate Confirm (Enter) — or Esc to refuse',
    ],
    announcement:
      'The grant dialog announces the workspace path and the requested capability before Confirm.',
    entryPoint: 'packages/extension/src/fs-host/main.ts',
  },
  {
    id: 'deep-link-review',
    surface: 'deep-link',
    name: 'Review a deep-link import',
    goal: 'An imported skill/pack is reviewed and confirmed or refused from the keyboard.',
    keyboardPath: [
      'Open the import-review page from a deep link',
      'Tab through the review list (the payload summary is read)',
      'Enter on Accept confirms; Esc (or Accept on the refusal) declines',
    ],
    announcement:
      'The review page announces the source and the payload size before Accept; refusal is the first focus.',
    entryPoint: 'packages/extension/src/deep-link/main.ts',
  },
  {
    id: 'gallery-primitives',
    surface: 'component-gallery',
    name: 'Drive the M30 primitives',
    goal: 'Every primitive in its interactive states is operable by keyboard and announced.',
    keyboardPath: [
      'Tab through the gallery in DOM order',
      'On the listbox/tab examples, ArrowDown / ArrowLeft walk the options',
      'On the dialog example, Enter opens, Tab cycles the trap, Esc restores focus',
    ],
    announcement:
      'Each primitive announces its role and name (switch, tab, option, dialog); focus restore is announced on Esc.',
    entryPoint: 'packages/testkit/src/gallery/build.ts',
  },
]

export interface SrRunCard {
  /** `${screenReader}/${flow}` — the results file keys on it. */
  cardId: string
  screenReader: string
  flow: string
  surface: string
  /** The concrete run steps for this screen reader (mode activation first). */
  steps: readonly string[]
  /** The pass condition spoken-content-wise. */
  announceExpected: string
  goal: string
  entryPoint: string
}

/** Build the full matrix: every registered screen reader × every core flow. */
export function buildSrMatrix(): SrRunCard[] {
  const cards: SrRunCard[] = []
  for (const sr of SCREEN_READERS) {
    for (const flow of SR_FLOWS) {
      cards.push({
        cardId: sr.id + '/' + flow.id,
        screenReader: sr.name,
        flow: flow.name,
        surface: flow.surface,
        goal: flow.goal,
        entryPoint: flow.entryPoint,
        announceExpected: flow.announcement,
        steps: [
          'Start ' +
            sr.name +
            ' on ' +
            sr.os +
            ' + ' +
            sr.browser +
            ' (use ' +
            sr.modifier +
            ' for SR commands).',
          ...flow.keyboardPath,
          'Listen: ' + flow.announcement,
        ],
      })
    }
  }
  return cards
}

// ---------------------------------------------------------------------------
// SR results validation (fail-closed)
// ---------------------------------------------------------------------------

export type SrVerdict = 'pass' | 'fail' | 'pending'

export interface SrResultRow {
  cardId: string
  verdict: SrVerdict
  /** ISO date of the run (present unless pending). */
  recordedOn?: string
  /** The host the run happened on (present unless pending). */
  host?: string
  /** The SR version the run happened under (present unless pending). */
  srVersion?: string
  /** REQUIRED for `fail`: the remediation finding ids covering the failure. */
  findingRefs?: readonly string[]
}

export interface SrResultsFile {
  schema: string
  /** Strict = the gate: every card must carry a pass/fail verdict. */
  requireComplete: boolean
  results: readonly SrResultRow[]
}

export interface SrValidation {
  ok: boolean
  problems: readonly string[]
  pass: readonly string[]
  fail: readonly string[]
  pending: readonly string[]
  /** True only when every matrix card carries a pass/fail verdict. */
  complete: boolean
}

const SR_VERDICTS: readonly SrVerdict[] = ['pass', 'fail', 'pending']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validate a results file against the CURRENT matrix. Never throws:
 * malformed input answers `ok: false` with the problems listed. Fail-closed
 * rules: unknown ids, duplicate rows, a `fail` verdict without findingRefs,
 * recorded rows without date/host/version, and — in strict mode
 * (`requireComplete`) — any pending card.
 */
export function validateSrResults(file: unknown): SrValidation {
  const problems: string[] = []
  const pass: string[] = []
  const fail: string[] = []
  const pending: string[] = []
  if (!isRecord(file)) {
    return {
      ok: false,
      problems: ['results file must be an object'],
      pass,
      fail,
      pending,
      complete: false,
    }
  }
  if (file['schema'] !== SR_RESULTS_SCHEMA) {
    problems.push('schema must be ' + SR_RESULTS_SCHEMA + ', got ' + String(file['schema']))
  }
  const requireComplete = file['requireComplete'] === true
  const rows = file['results']
  if (!Array.isArray(rows)) {
    problems.push('results must be an array')
    return { ok: false, problems, pass, fail, pending, complete: false }
  }
  const known = new Set(buildSrMatrix().map((c) => c.cardId))
  const seen = new Set<string>()
  for (const row of rows as unknown[]) {
    if (!isRecord(row)) {
      problems.push('result row must be an object')
      continue
    }
    const cardId = typeof row['cardId'] === 'string' ? row['cardId'] : ''
    const verdict = row['verdict']
    if (!known.has(cardId)) {
      problems.push('unknown cardId: ' + cardId + ' (stale against the current matrix)')
      continue
    }
    if (seen.has(cardId)) {
      problems.push('duplicate result for ' + cardId)
      continue
    }
    seen.add(cardId)
    if (!SR_VERDICTS.includes(verdict as SrVerdict)) {
      problems.push('invalid verdict for ' + cardId + ': ' + String(verdict))
      continue
    }
    if (verdict === 'pass') pass.push(cardId)
    else if (verdict === 'pending') pending.push(cardId)
    else fail.push(cardId)
    if (verdict === 'fail') {
      const refs = row['findingRefs']
      if (!Array.isArray(refs) || refs.length === 0) {
        problems.push(
          'fail verdict for ' + cardId + ' requires findingRefs (a tracked remediation finding)'
        )
      }
    }
    if (verdict !== 'pending') {
      for (const field of ['recordedOn', 'host', 'srVersion'] as const) {
        if (typeof row[field] !== 'string' || (row[field] as string).length === 0) {
          problems.push('recorded verdict ' + cardId + ' requires ' + field)
        }
      }
    }
  }
  const strictComplete =
    known.size > 0 && pass.length + fail.length === known.size && pending.length === 0
  if (requireComplete && !strictComplete) {
    problems.push(
      'strict run incomplete: ' +
        String(pending.length) +
        ' card(s) still pending, ' +
        String(known.size - pass.length - fail.length - pending.length) +
        ' card(s) missing results'
    )
  }
  return {
    ok: problems.length === 0,
    problems,
    pass,
    fail,
    pending,
    complete: strictComplete,
  }
}

/** Render the printable run sheets (what the tester executes). */
export function renderSrMatrixMarkdown(cards: readonly SrRunCard[]): string {
  const lines: string[] = []
  lines.push('# Screen-reader matrix run sheets (M174)')
  lines.push('')
  lines.push(
    'Generated by the M174 conformance engine — one card per registered screen reader × core flow.'
  )
  lines.push('Keys quote the pinned tables in `docs/keyboard-model.md` and `docs/shortcuts.md`.')
  lines.push(
    'Record results in `docs/a11y/sr-matrix.json`; strict validation refuses pending cards.'
  )
  lines.push('')
  for (const card of cards) {
    lines.push('## ' + card.cardId + ' — ' + card.flow)
    lines.push('')
    lines.push('- Screen reader: ' + card.screenReader + ' · surface: ' + card.surface)
    lines.push('- Goal: ' + card.goal)
    lines.push('- Seam: `' + card.entryPoint + '`')
    lines.push('- Steps:')
    card.steps.forEach((step, i) => lines.push('  ' + String(i + 1) + '. ' + step))
    lines.push('- Expected announcements: ' + card.announceExpected)
    lines.push('')
  }
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// The remediation tracker ("Remediation tracker and fixes")
// ---------------------------------------------------------------------------

export type FindingSeverity = 'critical' | 'serious' | 'moderate' | 'minor'
export type FindingSource = 'axe' | 'external-audit' | 'manual'
export type FindingStatus = 'open' | 'fixed' | 'verified'

export interface RemediationFindingInput {
  id: string
  surface: string
  severity: FindingSeverity
  source: FindingSource
  /** The WCAG success criterion the finding maps to (e.g. "1.4.3"). */
  criteria: string
  description: string
  /**
   * Present in persisted tracker files. `createRemediationTracker.add`
   * normalizes every new finding to `open` regardless of this field.
   */
  status?: FindingStatus
  fixedIn?: string
  fixEvidence?: string
  verifiedBy?: string
  verifyEvidence?: string
}

export type RemediationFinding = RemediationFindingInput & { status: FindingStatus }

const SEVERITIES: readonly FindingSeverity[] = ['critical', 'serious', 'moderate', 'minor']
const SOURCES: readonly FindingSource[] = ['axe', 'external-audit', 'manual']

export class RemediationTracker {
  private readonly byId = new Map<string, RemediationFinding>()

  constructor(seed: readonly RemediationFindingInput[] = []) {
    for (const finding of seed) this.add(finding)
  }

  /** Add a finding; every new finding starts `open` (the fail-closed default). */
  add(input: RemediationFindingInput): void {
    if (this.byId.has(input.id)) throw new Error('finding already tracked: ' + input.id)
    for (const field of ['id', 'surface', 'criteria', 'description'] as const) {
      if (typeof input[field] !== 'string' || input[field].length === 0) {
        throw new Error('finding requires a non-empty ' + field)
      }
    }
    if (!SEVERITIES.includes(input.severity))
      throw new Error('invalid severity: ' + String(input.severity))
    if (!SOURCES.includes(input.source)) throw new Error('invalid source: ' + String(input.source))
    this.byId.set(input.id, { ...input, status: 'open' })
  }

  markFixed(id: string, meta: { fixedIn: string; evidence: string }): void {
    const finding = this.mustGet(id)
    if (finding.status !== 'open')
      throw new Error('finding ' + id + ' is ' + finding.status + ', not open')
    if (meta.fixedIn.length === 0 || meta.evidence.length === 0) {
      throw new Error('markFixed requires fixedIn and evidence')
    }
    this.byId.set(id, {
      ...finding,
      status: 'fixed',
      fixedIn: meta.fixedIn,
      fixEvidence: meta.evidence,
    })
  }

  /**
   * Move a fixed finding to `verified`. Fail-closed: the finding must be
   * `fixed` and both the verifier and non-empty evidence are required —
   * a fix without evidence is not a verification.
   */
  verify(id: string, meta: { verifiedBy?: string; evidence?: string }): void {
    const finding = this.mustGet(id)
    if (finding.status !== 'fixed') {
      throw new Error('finding ' + id + ' must be fixed before verify (is ' + finding.status + ')')
    }
    if (
      !meta.verifiedBy ||
      meta.verifiedBy.length === 0 ||
      !meta.evidence ||
      meta.evidence.length === 0
    ) {
      throw new Error('verify requires verifiedBy and evidence')
    }
    this.byId.set(id, {
      ...finding,
      status: 'verified',
      verifiedBy: meta.verifiedBy,
      verifyEvidence: meta.evidence,
    })
  }

  findings(): readonly RemediationFinding[] {
    return [...this.byId.values()]
  }

  private mustGet(id: string): RemediationFinding {
    const finding = this.byId.get(id)
    if (!finding) throw new Error('unknown finding: ' + id)
    return finding
  }
}

export function createRemediationTracker(
  seed: readonly RemediationFindingInput[] = []
): RemediationTracker {
  return new RemediationTracker(seed)
}

export interface RemediationSummary {
  total: number
  open: number
  fixed: number
  verified: number
  /** The M174 gate: open findings at critical/serious severity. */
  openCriticalSerious: number
}

/** Normalize parsed tracker files (missing status = open). */
function normalizeFindings(
  findings: readonly (RemediationFinding | RemediationFindingInput)[]
): RemediationFinding[] {
  return findings.map((f) => (f.status ? (f as RemediationFinding) : { ...f, status: 'open' }))
}

export function summarizeRemediation(
  findings: readonly (RemediationFinding | RemediationFindingInput)[]
): RemediationSummary {
  const summary: RemediationSummary = {
    total: findings.length,
    open: 0,
    fixed: 0,
    verified: 0,
    openCriticalSerious: 0,
  }
  for (const finding of normalizeFindings(findings)) {
    if (finding.status === 'open') {
      summary.open++
      if (finding.severity === 'critical' || finding.severity === 'serious') {
        summary.openCriticalSerious++
      }
    } else if (finding.status === 'fixed') summary.fixed++
    else summary.verified++
  }
  return summary
}

// ---------------------------------------------------------------------------
// The axe sweep ingestion ("Regression guard additions")
// ---------------------------------------------------------------------------

export interface AxeViolation {
  id: string
  impact?: string
  nodes: number
}

export interface AxeSurfaceResult {
  surface: string
  violations: readonly AxeViolation[]
}

export interface AxeReportFile {
  schema: string
  generatedBy?: string
  surfaces: readonly AxeSurfaceResult[]
}

export interface AxeIngestion {
  ok: boolean
  problems: readonly string[]
  /** True when every registered surface reported zero violations. */
  allClean: boolean
  /** serious/critical violations, deduped per surface+rule, ready to track. */
  seriousFindings: readonly RemediationFindingInput[]
  /** moderate/minor violations (recorded, not gating). */
  minorFindings: readonly RemediationFindingInput[]
}

/**
 * Ingest a browser-suite axe report. Serious/critical violations become
 * OPEN remediation findings (id `axe-<rule>-<surface>`), so the M174 gate
 * "No open critical/serious findings" fails together with the sweep.
 */
export function ingestAxeReport(report: unknown): AxeIngestion {
  const problems: string[] = []
  if (!isRecord(report)) {
    return {
      ok: false,
      problems: ['axe report must be an object'],
      allClean: false,
      seriousFindings: [],
      minorFindings: [],
    }
  }
  if (report['schema'] !== AXE_REPORT_SCHEMA) {
    problems.push('schema must be ' + AXE_REPORT_SCHEMA + ', got ' + String(report['schema']))
  }
  const surfaces = report['surfaces']
  if (!Array.isArray(surfaces)) {
    problems.push('surfaces must be an array')
    return { ok: false, problems, allClean: false, seriousFindings: [], minorFindings: [] }
  }
  const known = new Set(A11Y_SURFACES.map((s) => s.id))
  const serious: RemediationFindingInput[] = []
  const minor: RemediationFindingInput[] = []
  const seenFindings = new Set<string>()
  const seenSurfaces = new Set<string>()
  let allClean = true
  for (const entry of surfaces as unknown[]) {
    if (!isRecord(entry)) {
      problems.push('surface entry must be an object')
      continue
    }
    const surface = typeof entry['surface'] === 'string' ? entry['surface'] : ''
    if (!known.has(surface)) {
      problems.push(
        'unknown surface: ' +
          surface +
          ' (the registry scopes the sweep — extend A11Y_SURFACES first)'
      )
      continue
    }
    if (seenSurfaces.has(surface)) {
      problems.push('duplicate surface entry: ' + surface)
      continue
    }
    seenSurfaces.add(surface)
    const violations = entry['violations']
    if (!Array.isArray(violations)) {
      problems.push('violations for ' + surface + ' must be an array')
      continue
    }
    for (const raw of violations as unknown[]) {
      if (!isRecord(raw)) {
        problems.push('violation must be an object')
        continue
      }
      const id = typeof raw['id'] === 'string' ? raw['id'] : ''
      const impact = typeof raw['impact'] === 'string' ? raw['impact'] : 'unknown'
      const nodes = typeof raw['nodes'] === 'number' ? raw['nodes'] : 0
      if (id.length === 0) {
        problems.push('violation for ' + surface + ' requires an axe rule id')
        continue
      }
      const finding: RemediationFindingInput = {
        id: 'axe-' + id + '-' + surface,
        surface,
        severity: impact === 'critical' || impact === 'serious' ? impact : 'minor',
        source: 'axe',
        criteria: AXE_RULE_TO_CRITERION[id] ?? '4.1.2',
        description: 'axe rule ' + id + ' reported ' + String(nodes) + ' node(s) on ' + surface,
      }
      // One finding per surface+rule — the nodes count rides the first row.
      if (seenFindings.has(finding.id)) continue
      seenFindings.add(finding.id)
      if (impact === 'critical' || impact === 'serious') {
        serious.push(finding)
        allClean = false
      } else {
        minor.push(finding)
      }
    }
  }
  if (seenSurfaces.size !== known.size) {
    problems.push(
      'the sweep must cover every registered surface: missing ' +
        [...known].filter((s) => !seenSurfaces.has(s)).join(', ')
    )
    allClean = false
  }
  return {
    ok: problems.length === 0,
    problems,
    allClean,
    seriousFindings: serious,
    minorFindings: minor,
  }
}

/** The axe rules the sweep can report, mapped to their WCAG criterion. */
const AXE_RULE_TO_CRITERION: Readonly<Record<string, string>> = {
  'image-alt': '1.1.1',
  'input-image-alt': '1.1.1',
  'svg-img-alt': '1.1.1',
  'aria-required-children': '1.3.1',
  'aria-required-parent': '1.3.1',
  'aria-roles': '4.1.2',
  'aria-allowed-attr': '4.1.2',
  'aria-valid-attr-value': '4.1.2',
  'aria-valid-attr': '4.1.2',
  'aria-hidden-focus': '4.1.2',
  'autocomplete-valid': '1.3.5',
  'color-contrast': '1.4.3',
  'color-contrast-enhanced': '1.4.6',
  'meta-viewport': '1.4.4',
  bypass: '2.4.1',
  region: '2.4.1',
  'landmark-one-main': '2.4.1',
  'document-title': '2.4.2',
  'focus-order-semantics': '2.4.3',
  'frame-focusable-content': '2.4.3',
  'link-name': '2.4.4',
  'button-name': '4.1.2',
  label: '3.3.2',
  'page-has-heading-one': '2.4.6',
  'heading-order': '2.4.6',
  'html-has-lang': '3.1.1',
  'html-lang-valid': '3.1.1',
  'html-xml-lang-mismatch': '3.1.1',
  keyboard: '2.1.1',
  'scrollable-region-focusable': '2.1.1',
  'nested-interactive': '4.1.2',
  'duplicate-id-aria': '4.1.2',
  'target-size': '2.5.8',
}

// ---------------------------------------------------------------------------
// The VPAT/ACR ("Publish conformance report")
// ---------------------------------------------------------------------------

export type VpatStatus =
  | 'supports'
  | 'partiallySupports'
  | 'doesNotSupport'
  | 'notEvaluated'
  | 'notApplicable'

export interface WcagCriterion {
  id: string
  name: string
  level: 'A' | 'AA'
  /** The real seams that evidence the criterion (paths, rules, docs). */
  evidence: readonly string[]
  /** Present when the evidence is partial → partiallySupports. */
  manualNote?: string
  /** Present when Vexel ships no such content → notApplicable. */
  notApplicableReason?: string
}

/**
 * WCAG 2.2 Level A + Level AA (the VPAT scope). Numbers, names and levels
 * transcribed from the W3C Recommendation (https://www.w3.org/TR/WCAG22/):
 * 55 criteria at A/AA (31 A + 24 AA); 4.1.1 Parsing was REMOVED in 2.2 and
 * does not appear; the six criteria new at A/AA (2.4.11, 2.5.7, 2.5.8,
 * 3.2.6, 3.3.7, 3.3.8) are present. Evidence seams are the REAL artifacts
 * listed — axe rules the sweep runs, the pinned test files and docs.
 */
export const WCAG_22_CRITERIA: readonly WcagCriterion[] = [
  // ----- Principle 1: Perceivable -----
  {
    id: '1.1.1',
    name: 'Non-text Content',
    level: 'A',
    evidence: [
      'axe image-alt/input-image-alt/svg-img-alt over every registered surface',
      'packages/ui/test/components/controls.test.ts (icon-only controls carry an accessible name)',
    ],
  },
  {
    id: '1.2.1',
    name: 'Audio-only and Video-only (Prerecorded)',
    level: 'A',
    evidence: [],
    notApplicableReason: 'There is no audio-only or video-only content in any registered surface.',
  },
  {
    id: '1.2.2',
    name: 'Captions (Prerecorded)',
    level: 'A',
    evidence: [],
    notApplicableReason: 'There is no video content in any registered surface.',
  },
  {
    id: '1.2.3',
    name: 'Audio Description or Media Alternative (Prerecorded)',
    level: 'A',
    evidence: [],
    notApplicableReason: 'There is no video content in any registered surface.',
  },
  {
    id: '1.2.4',
    name: 'Captions (Live)',
    level: 'AA',
    evidence: [],
    notApplicableReason: 'There is no audio or video content in any registered surface.',
  },
  {
    id: '1.2.5',
    name: 'Audio Description (Prerecorded)',
    level: 'AA',
    evidence: [],
    notApplicableReason: 'There is no video content in any registered surface.',
  },
  {
    id: '1.3.1',
    name: 'Info and Relationships',
    level: 'A',
    evidence: [
      'axe aria-required-children/aria-allowed-attr/aria-valid-attr-value over every registered surface',
      'packages/ui (vx-switch role=switch, vx-tabs tablist, vx-dialog aria-modal — docs/keyboard-model.md)',
    ],
  },
  {
    id: '1.3.2',
    name: 'Meaningful Sequence',
    level: 'A',
    evidence: ['packages/ui (DOM order is the visual order in every primitive)'],
    manualNote:
      'A manual reading-order pass over the composed surfaces is scheduled with the external audit.',
  },
  {
    id: '1.3.3',
    name: 'Sensory Characteristics',
    level: 'A',
    evidence: [],
    manualNote:
      'No automated rule; the microcopy lint (M182) rejects shape-only references, manual pass scheduled with the external audit.',
  },
  {
    id: '1.3.4',
    name: 'Orientation',
    level: 'AA',
    evidence: [
      'packages/ui/bench/responsive.bench.ts (portrait + landscape rendering)',
      'no orientation locks in packages/ui styles',
    ],
  },
  {
    id: '1.3.5',
    name: 'Identify Input Purpose',
    level: 'AA',
    evidence: [],
    manualNote:
      'The axe autocomplete-valid rule covers the settings forms; a programmatic input-purpose pass is scheduled with the external audit.',
  },
  {
    id: '1.4.1',
    name: 'Use of Color',
    level: 'A',
    evidence: [
      'packages/ui (notification severity pairs the icon with a text label — M33 primitives)',
    ],
    manualNote: 'A manual color-independence pass is scheduled with the external audit.',
  },
  {
    id: '1.4.2',
    name: 'Audio Control',
    level: 'A',
    evidence: [],
    notApplicableReason: 'There is no audio that plays automatically in any registered surface.',
  },
  {
    id: '1.4.3',
    name: 'Contrast (Minimum)',
    level: 'AA',
    evidence: [
      'axe color-contrast (WCAG AA tag set) over every registered surface',
      'docs/design-tokens.md (the calibrated token palette)',
    ],
  },
  {
    id: '1.4.4',
    name: 'Resize Text',
    level: 'AA',
    evidence: [
      'axe meta-viewport (zoom never disabled) over every registered surface',
      'packages/ui (relative units throughout)',
    ],
    manualNote: 'The manual 200% resize pass is scheduled with the external audit.',
  },
  {
    id: '1.4.5',
    name: 'Images of Text',
    level: 'AA',
    evidence: [
      'packages/ui (the M182 sprite renders vector glyphs with currentColor; no raster text images ship)',
    ],
  },
  {
    id: '1.4.10',
    name: 'Reflow',
    level: 'AA',
    evidence: ['packages/ui/bench/responsive.bench.ts (narrow-width rendering)'],
    manualNote: 'The 320 px manual reflow pass is scheduled with the external audit.',
  },
  {
    id: '1.4.11',
    name: 'Non-text Contrast',
    level: 'AA',
    evidence: ['docs/design-tokens.md (component-boundary tokens from the calibrated palette)'],
    manualNote:
      'The axe color-contrast rule covers text only; a dedicated non-text-contrast pass is scheduled with the external audit.',
  },
  {
    id: '1.4.12',
    name: 'Text Spacing',
    level: 'AA',
    evidence: [],
    manualNote:
      'No automated rule in the gating tag set; a text-spacing pass is scheduled with the external audit.',
  },
  {
    id: '1.4.13',
    name: 'Content on Hover or Focus',
    level: 'AA',
    evidence: [
      'packages/ui/test/components/overlays.test.ts (vx-tooltip shows on focus, Esc dismisses)',
    ],
    manualNote:
      'The hoverable/dismissable passes on composed tooltips are scheduled with the external audit.',
  },
  // ----- Principle 2: Operable -----
  {
    id: '2.1.1',
    name: 'Keyboard',
    level: 'A',
    evidence: [
      'docs/keyboard-model.md (every surface operable keyboard-only, row-pinned by tests)',
      'packages/ui/test/components (roving tabindex, collection movement)',
      'axe keyboard/scrollable-region-focusable over every registered surface',
    ],
  },
  {
    id: '2.1.2',
    name: 'No Keyboard Trap',
    level: 'A',
    evidence: [
      'packages/ui/test/components/overlays.test.ts (the dialog trap cycles and Esc restores focus)',
      'docs/keyboard-model.md',
    ],
  },
  {
    id: '2.1.4',
    name: 'Character Key Shortcuts',
    level: 'A',
    evidence: [
      'packages/core/src/keymap.ts (the M37 remappable registry)',
      'docs/shortcuts.md (remapping in settings → Shortcuts)',
    ],
    manualNote:
      'Single-character triggers (/) exist and are remappable; the mechanism allows turning them off — the character-key audit is scheduled with the external audit.',
  },
  {
    id: '2.2.1',
    name: 'Timing Adjustable',
    level: 'A',
    evidence: [],
    notApplicableReason: 'There is no timed content or time limit in any registered surface.',
  },
  {
    id: '2.2.2',
    name: 'Pause, Stop, Hide',
    level: 'A',
    evidence: [
      'docs/motion-audit.md (prefers-reduced-motion disables every spring/tween)',
      'docs/keyboard-model.md (notification timers pause on hover/focus)',
    ],
    manualNote:
      'An explicit pause control for auto-updating streamed answers is scheduled with the external audit.',
  },
  {
    id: '2.3.1',
    name: 'Three Flashes or Below Threshold',
    level: 'A',
    evidence: [
      'docs/motion-audit.md (the M181 registry keeps every interaction in the 120–320 ms band on compositor-safe channels)',
      'no strobing content ships',
    ],
  },
  {
    id: '2.4.1',
    name: 'Bypass Blocks',
    level: 'A',
    evidence: [
      'axe bypass/region/landmark-one-main over every registered surface',
      'docs/keyboard-model.md (the Skip turn navigation link)',
    ],
  },
  {
    id: '2.4.2',
    name: 'Page Titled',
    level: 'A',
    evidence: [
      'axe document-title over every registered surface',
      'the M174 surface registry pins every MV3 page <title>',
    ],
  },
  {
    id: '2.4.3',
    name: 'Focus Order',
    level: 'A',
    evidence: [
      'axe focus-order-semantics over every registered surface',
      'packages/ui/test/components (roving tabindex order pinned)',
    ],
  },
  {
    id: '2.4.4',
    name: 'Link Purpose (In Context)',
    level: 'A',
    evidence: [
      'axe link-name over every registered surface',
      'docs/keyboard-model.md (the skip link names its purpose)',
    ],
  },
  {
    id: '2.4.5',
    name: 'Multiple Ways',
    level: 'AA',
    evidence: [
      'docs/ia.md (the M183 IA registry)',
      'packages/extension/src/features/palette (search) and the thread rail (navigation)',
    ],
    manualNote: 'A site-map conformance pass is scheduled with the external audit.',
  },
  {
    id: '2.4.6',
    name: 'Headings and Labels',
    level: 'AA',
    evidence: [
      'axe page-has-heading-one/heading-order/label over every registered surface',
      'docs/ia.md (descriptive group labels)',
    ],
  },
  {
    id: '2.4.7',
    name: 'Focus Visible',
    level: 'AA',
    evidence: [
      'docs/design-tokens.md (focus ring tokens)',
      'packages/ui (focus-visible styles on every primitive)',
    ],
    manualNote:
      'No automated rule in the gating tag set; the manual focus-visibility pass is scheduled with the external audit.',
  },
  {
    id: '2.4.11',
    name: 'Focus Not Obscured (Minimum)',
    level: 'AA',
    evidence: [],
    manualNote:
      'New in WCAG 2.2; no automated rule in the gating tag set. The manual focus-not-obscured pass is scheduled with the external audit.',
  },
  {
    id: '2.5.1',
    name: 'Pointer Gestures',
    level: 'A',
    evidence: [
      'packages/extension/src/features/attachment-panel.ts (every drag-drop action has a picker/button alternative — M48/M41)',
    ],
  },
  {
    id: '2.5.2',
    name: 'Pointer Cancellation',
    level: 'A',
    evidence: [],
    manualNote:
      'The M30 primitives activate on pointer-up, not pointer-down; no automated rule — manual pass scheduled with the external audit.',
  },
  {
    id: '2.5.3',
    name: 'Label in Name',
    level: 'A',
    evidence: [
      'axe label/button-name over every registered surface (accessible names come from the M182 visible-label vocabulary)',
    ],
  },
  {
    id: '2.5.4',
    name: 'Motion Actuation',
    level: 'A',
    evidence: [],
    notApplicableReason:
      'There is no device-motion-triggered functionality in any registered surface.',
  },
  {
    id: '2.5.7',
    name: 'Dragging Movements',
    level: 'AA',
    evidence: [
      'packages/extension/src/features/attachment-panel.ts (drag-drop intake never requires dragging — the picker and palette perform the same actions)',
    ],
  },
  {
    id: '2.5.8',
    name: 'Target Size (Minimum)',
    level: 'AA',
    evidence: [],
    manualNote:
      'New in WCAG 2.2; the axe target-size rule sits outside the gating tag set. The target-size pass is scheduled with the external audit.',
  },
  // ----- Principle 3: Understandable -----
  {
    id: '3.1.1',
    name: 'Language of Page',
    level: 'A',
    evidence: ['axe html-has-lang/html-lang-valid over every registered surface'],
  },
  {
    id: '3.1.2',
    name: 'Language of Parts',
    level: 'AA',
    evidence: ['packages/extension/src/i18n.ts (the M173 locale platform with RTL catalogs)'],
    manualNote:
      'Per-part language marks inside mixed-script strings are scheduled with the external audit.',
  },
  {
    id: '3.2.1',
    name: 'On Focus',
    level: 'A',
    evidence: ['packages/ui/test/components (overlays open on activation, never on focus)'],
  },
  {
    id: '3.2.2',
    name: 'On Input',
    level: 'A',
    evidence: [
      'packages/extension/src/options.ts (settings apply on explicit save; no auto-submit)',
    ],
  },
  {
    id: '3.2.3',
    name: 'Consistent Navigation',
    level: 'AA',
    evidence: [
      'docs/ia.md (the M183 registry is the single navigation source with one redirect-aware anchor resolver)',
    ],
  },
  {
    id: '3.2.4',
    name: 'Consistent Identification',
    level: 'AA',
    evidence: [
      'docs/design-language.md (the M182 icon catalog is the single source — one sprite, currentColor)',
    ],
  },
  {
    id: '3.2.6',
    name: 'Consistent Help',
    level: 'A',
    evidence: [
      'docs/shortcuts.md (the cheat sheet, Alt+/ and the browser command)',
      'docs/keyboard-model.md',
    ],
    manualNote:
      'New in WCAG 2.2. The consistent-location pass over all help entry points is scheduled with the external audit.',
  },
  {
    id: '3.3.1',
    name: 'Error Identification',
    level: 'A',
    evidence: [
      'packages/core/src/write-plan.ts (refusal verdicts carry reasons)',
      'docs/keyboard-model.md (the code-save drawer announces the save result)',
    ],
    manualNote:
      'A dedicated input-error pass over every form is scheduled with the external audit.',
  },
  {
    id: '3.3.2',
    name: 'Labels or Instructions',
    level: 'A',
    evidence: [
      'axe label over every registered surface',
      'docs/keyboard-model.md (labels and instructions per surface)',
    ],
  },
  {
    id: '3.3.3',
    name: 'Error Suggestion',
    level: 'AA',
    evidence: ['packages/core/src/apply-plan.ts (ranked candidate paths on save conflicts)'],
    manualNote: 'A dedicated error-suggestion pass is scheduled with the external audit.',
  },
  {
    id: '3.3.4',
    name: 'Error Prevention (Legal, Financial, Data)',
    level: 'AA',
    evidence: [
      'packages/core/src/write-plan.ts (the M17 preview → confirm → atomic → undo pipeline gates every write)',
      'packages/extension/src/fs-host (the folder-host confirm page states the scope before Confirm)',
    ],
  },
  {
    id: '3.3.7',
    name: 'Redundant Entry',
    level: 'A',
    evidence: [
      'docs/keyboard-model.md (Alt+1…4 insert recent folders)',
      'docs/settings.md (the M63 profiles persist settings)',
    ],
    manualNote:
      'New in WCAG 2.2. A redundant-entry pass over multi-step forms is scheduled with the external audit.',
  },
  {
    id: '3.3.8',
    name: 'Accessible Authentication (Minimum)',
    level: 'AA',
    evidence: [],
    notApplicableReason: 'There is no authentication or sign-in step in any registered surface.',
  },
  // ----- Principle 4: Robust -----
  {
    id: '4.1.2',
    name: 'Name, Role, Value',
    level: 'A',
    evidence: [
      'axe aria-allowed-attr/aria-valid-attr-value/button-name over every registered surface',
      'packages/ui/test/components (name/role/value pinned per primitive)',
    ],
  },
  {
    id: '4.1.3',
    name: 'Status Messages',
    level: 'AA',
    evidence: [
      'packages/ui/src/a11y (the M31 live-region service)',
      'docs/keyboard-model.md (Saving… through the live region; M33 toasts carry role=status)',
    ],
  },
]

export type AuditSignOff = 'pending-external-audit' | 'verified-external-audit'

export interface VpatCriterionRow {
  id: string
  name: string
  level: 'A' | 'AA'
  status: VpatStatus
  remarks: string
  evidence: readonly string[]
}

export interface VpatReport {
  schema: string
  version: string
  standard: string
  auditSignOff: AuditSignOff
  overall: VpatStatus
  criteria: readonly VpatCriterionRow[]
  counts: Readonly<Record<VpatStatus, number>>
  gates: {
    axeAllSurfacesClean: boolean
    srComplete: boolean
    noOpenCriticalSerious: boolean
  }
}

export interface VpatInput {
  /** The axe report file shape (validated before use). */
  axe: unknown
  /** The SR results file shape (validated before use). */
  sr: unknown
  /** Persisted tracker findings (missing status = open). */
  remediation?: readonly (RemediationFinding | RemediationFindingInput)[]
  auditSignOff?: AuditSignOff
}

const VPAT_LABELS: Readonly<Record<VpatStatus, string>> = {
  supports: 'Supports',
  partiallySupports: 'Partially Supports',
  doesNotSupport: 'Does Not Support',
  notEvaluated: 'Not Evaluated',
  notApplicable: 'Not Applicable',
}

/** Derive the per-criterion status from the registry's evidence basis. */
function deriveStatus(criterion: WcagCriterion): VpatStatus {
  if (criterion.notApplicableReason !== undefined) return 'notApplicable'
  if (criterion.evidence.length === 0) return 'notEvaluated'
  if (criterion.manualNote !== undefined) return 'partiallySupports'
  return 'supports'
}

export function buildVpat(input: VpatInput): VpatReport {
  const axe = ingestAxeReport(input.axe)
  if (!axe.ok) {
    throw new Error('invalid axe report: ' + axe.problems.join('; '))
  }
  const sr = validateSrResults(input.sr)
  if (!sr.ok) {
    throw new Error('invalid SR results: ' + sr.problems.join('; '))
  }
  const remediation: RemediationFinding[] = normalizeFindings(input.remediation ?? [])
  // Findings from the sweep itself count even when the tracker file has
  // not been regenerated yet — the gate reads the evidence, not the file.
  const tracked = new Set(remediation.map((f) => f.id))
  for (const finding of axe.seriousFindings) {
    if (!tracked.has(finding.id)) remediation.push({ ...finding, status: 'open' })
  }
  const summary = summarizeRemediation(remediation)
  const auditSignOff: AuditSignOff = input.auditSignOff ?? 'pending-external-audit'

  const criteria: VpatCriterionRow[] = WCAG_22_CRITERIA.map((criterion) => ({
    id: criterion.id,
    name: criterion.name,
    level: criterion.level,
    status: deriveStatus(criterion),
    remarks:
      criterion.notApplicableReason ??
      criterion.manualNote ??
      'Evidenced by: ' +
        criterion.evidence.join('; ') +
        '. External verification pending the audit.',
    evidence: criterion.evidence,
  }))

  const counts: Record<VpatStatus, number> = {
    supports: 0,
    partiallySupports: 0,
    doesNotSupport: 0,
    notEvaluated: 0,
    notApplicable: 0,
  }
  for (const row of criteria) counts[row.status]++

  const gates = {
    axeAllSurfacesClean: axe.allClean,
    srComplete: sr.complete,
    noOpenCriticalSerious: summary.openCriticalSerious === 0,
  }
  // The overall claim is CAPPED while the external audit is pending:
  // internal evidence can never self-certify conformance (M174 honesty).
  const overall: VpatStatus =
    auditSignOff === 'verified-external-audit' &&
    gates.noOpenCriticalSerious &&
    gates.axeAllSurfacesClean &&
    counts.doesNotSupport === 0
      ? 'supports'
      : 'partiallySupports'

  return {
    schema: VPAT_SCHEMA,
    version: A11Y_CONFORMANCE_VERSION,
    standard: 'WCAG 2.2 Level A + Level AA (55 success criteria; 4.1.1 removed per the 2.2 spec)',
    auditSignOff,
    overall,
    criteria,
    counts,
    gates,
  }
}

/** Render the publishable VPAT/ACR markdown. Byte-deterministic: no timestamps. */
export function renderVpatMarkdown(report: VpatReport): string {
  const lines: string[] = []
  lines.push('# Vexel — VPAT™ / ACR (WCAG 2.2)')
  lines.push('')
  lines.push('Voluntary Product Accessibility Template, WCAG 2.2 edition — generated by the M174')
  lines.push('conformance engine (`pnpm a11y:report`) from `docs/a11y/axe-results.json`,')
  lines.push('`docs/a11y/sr-matrix.json` and `docs/a11y/remediation.json`. Byte-deterministic')
  lines.push('(no timestamps): the committed report changes only when the evidence does.')
  lines.push('')
  lines.push('| Field | Value |')
  lines.push('|---|---|')
  lines.push('| Report version | ' + report.version + ' |')
  lines.push('| Standard | ' + report.standard + ' |')
  lines.push('| Overall conformance | ' + VPAT_LABELS[report.overall] + ' |')
  lines.push(
    '| External audit sign-off | ' +
      (report.auditSignOff === 'pending-external-audit'
        ? 'Pending external audit — the vendor selection is a ROADMAP §4.1.7 human escalation; the automated and internal evidence below is real but not yet independently verified'
        : 'Verified external audit') +
      ' |'
  )
  lines.push('')
  lines.push('## Automated gates (M174: "No open critical/serious findings.")')
  lines.push('')
  lines.push('| Gate | State |')
  lines.push('|---|---|')
  lines.push(
    '| axe sweep clean on every registered surface | ' +
      (report.gates.axeAllSurfacesClean ? 'PASS' : 'FAIL') +
      ' |'
  )
  lines.push(
    '| Screen-reader matrix complete (strict) | ' +
      (report.gates.srComplete
        ? 'PASS'
        : 'PENDING — real NVDA/JAWS/VoiceOver/TalkBack runs not yet recorded') +
      ' |'
  )
  lines.push(
    '| Open critical/serious findings | ' +
      (report.gates.noOpenCriticalSerious ? 'NONE (PASS)' : 'OPEN (FAIL)') +
      ' |'
  )
  lines.push('')
  lines.push('## Status summary')
  lines.push('')
  lines.push('| Status | Criteria |')
  lines.push('|---|---|')
  for (const status of Object.keys(VPAT_LABELS) as VpatStatus[]) {
    lines.push('| ' + VPAT_LABELS[status] + ' | ' + String(report.counts[status]) + ' |')
  }
  lines.push('')
  lines.push('## Level A criteria')
  lines.push('')
  lines.push('| Criterion | Name | Status | Remarks |')
  lines.push('|---|---|---|---|')
  for (const row of report.criteria.filter((r) => r.level === 'A')) {
    lines.push(
      '| ' +
        row.id +
        ' | ' +
        row.name +
        ' | ' +
        VPAT_LABELS[row.status] +
        ' | ' +
        row.remarks +
        ' |'
    )
  }
  lines.push('')
  lines.push('## Level AA criteria')
  lines.push('')
  lines.push('| Criterion | Name | Status | Remarks |')
  lines.push('|---|---|---|---|')
  for (const row of report.criteria.filter((r) => r.level === 'AA')) {
    lines.push(
      '| ' +
        row.id +
        ' | ' +
        row.name +
        ' | ' +
        VPAT_LABELS[row.status] +
        ' | ' +
        row.remarks +
        ' |'
    )
  }
  lines.push('')
  lines.push('## Evaluation methods')
  lines.push('')
  lines.push('- Automated: axe-core (wcag2a/wcag2aa/wcag21a/wcag21aa tag set) in the real-browser')
  lines.push('  suite over every registered surface — `pnpm test:browser` with')
  lines.push('  `VEXEL_AXE_REPORT=1` regenerates `docs/a11y/axe-results.json`.')
  lines.push('- Manual: the screen-reader matrix run sheets (`pnpm a11y:sr --print`) over the')
  lines.push('  core flows, executed on real NVDA/JAWS/VoiceOver/TalkBack hosts and recorded')
  lines.push('  in `docs/a11y/sr-matrix.json`.')
  lines.push('- Remediation: every finding is tracked in `docs/a11y/remediation.json`; fixes')
  lines.push('  are verified against re-run evidence before the status moves to verified.')
  lines.push('- Pending: the external audit itself (vendor selection is a human escalation,')
  lines.push('  ROADMAP §4.1.7). Until it signs off, the overall claim stays Partially')
  lines.push('  Supports regardless of the per-criterion statuses.')
  lines.push('')
  return lines.join('\n')
}
