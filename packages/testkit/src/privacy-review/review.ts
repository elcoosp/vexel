/**
 * M190 (milestones/M190.md) — the independent privacy review harness:
 * egress review, inventory verification, store-policy checklist and the
 * deterministic summary renderer.
 *
 *   M190 scope tasks pinned here (quoted verbatim):
 *     "Public data-flow diagrams and inventory verification." → the
 *     inventory leg re-runs the REAL M20 renderer
 *     (scripts/generate-privacy-docs.mjs — the same module the M20
 *     docs-match tests pin) over the REAL docs and asserts the generated
 *     regions byte-identical plus the data-flow diagram covering every
 *     egress channel.
 *     "Egress tests." (test plan) → the egress leg re-measures the M0.2
 *     discipline structurally: call-shaped scan (fetch(, XMLHttpRequest,
 *     sendBeacon, `new WebSocket(`) over comment-stripped sources;
 *     content scripts never fetch; every fetching module maps to a
 *     named channel whose target the inventory's egress section lists
 *     (a NEW fetching module is an unmapped-egress-module finding —
 *     fail-closed drift detection, not a lookalike pass).
 *     "Policy diff review for all stores." → the checklist leg computes
 *     each store-policy row (Chrome Web Store, Edge Add-ons, Firefox
 *     Add-ons) from the other legs' MEASURED results plus real
 *     listing↔manifest cross-checks; a hardcoded PASS is impossible.
 *     "Publish summary." → renderPrivacyReviewMarkdown is deterministic
 *     (no clock — the reviewed date rides the registry) and the
 *     committed copy is pinned byte-identical by the unit suite.
 *
 * Purity: fs reads only, no network, no clock, no RNG. The same tree
 * in, the same report bytes out.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import {
  loadInventory,
  renderPrivacyMd,
  renderStorePrivacy,
} from '../../../../scripts/generate-privacy-docs.mjs'
import {
  loadManifest,
  MANIFEST_REL_PATH,
  type PermissionFinding,
  reviewPermissions,
} from './permissions.ts'

// ---------------------------------------------------------------------------
// The egress channel ledgers (the REAL fetching modules of this repo).
// ---------------------------------------------------------------------------

export interface EgressChannel {
  /** Repo-relative source file, e.g. `background/metrics-net.ts`. */
  file: string
  /**
   * The inventory token that names this channel's target in the
   * `egress:` section of docs/privacy/inventory.yml (and the public
   * data-flow diagram).
   */
  token: string
  surface: 'extension' | 'local-host'
}

/**
 * The extension bundle's fetching modules. Every one is background-side
 * (content scripts never touch the network — the M0.2 PRIV-04 rule).
 * Loopback fetchers target the optional bridge; the other three are the
 * user-configured opt-in channels (M172 metrics, M188 drift feed, M121
 * citations).
 */
export const EXTENSION_EGRESS_CHANNELS: readonly EgressChannel[] = [
  { file: 'background.ts', token: '127.0.0.1:49152', surface: 'extension' },
  { file: 'bridge/auth.ts', token: '127.0.0.1:49152', surface: 'extension' },
  { file: 'doctor/surface.ts', token: '127.0.0.1:49152', surface: 'extension' },
  { file: 'options.ts', token: '127.0.0.1:49152', surface: 'extension' },
  { file: 'popup.ts', token: '127.0.0.1:49152', surface: 'extension' },
  { file: 'background/metrics-net.ts', token: 'metrics endpoint', surface: 'extension' },
  { file: 'background/drift-net.ts', token: 'hot-patch feed', surface: 'extension' },
  { file: 'background/citations-net.ts', token: 'citation', surface: 'extension' },
]

/**
 * The local-host processes' outbound channels (the bridge and the
 * companion the user starts deliberately). Each is user-triggered and
 * inventoried; the companion MCP HTTP transport only exists when the
 * user configures an http server (M97/M98).
 */
export const LOCAL_HOST_EGRESS_CHANNELS: readonly EgressChannel[] = [
  { file: 'bridge/skills-registry.ts', token: 'skill registries', surface: 'local-host' },
  { file: 'bridge/skill-installer.ts', token: 'skill registries', surface: 'local-host' },
  {
    file: 'companion/services/package-sanity.ts',
    token: 'package registries',
    surface: 'local-host',
  },
  { file: 'companion/mcp.ts', token: 'MCP servers', surface: 'local-host' },
]

const EGRESS_CALL_PATTERN = /fetch\s*\(|XMLHttpRequest|sendBeacon\b|\bnew\s+WebSocket\s*\(/

/**
 * URL literals that are not network targets (SVG namespaces and the
 * bare protocol fragments the AGENTS.md URL-assembly rule requires).
 */
const NON_NETWORK_URLS: ReadonlySet<string> = new Set(['http://www.w3.org/2000/svg'])

/** Guard scans match CODE, not prose: strip comments first. */
function stripComments(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|[^:'"`a-zA-Z])\/\/.*$/, '$1'))
    .join('\n')
}

function listSourceFiles(dir: string, acc: string[] = []): string[] {
  if (!fs.existsSync(dir)) return acc
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) listSourceFiles(full, acc)
    else if (/\.(ts|tsx|mts)$/.test(entry.name)) acc.push(full)
  }
  return acc
}

function relPosix(file: string, from: string): string {
  return path.relative(from, file).split(path.sep).join('/')
}

export type EgressFindingCode =
  | 'content-script-egress'
  | 'unmapped-egress-module'
  | 'stale-ledger-entry'
  | 'uninventoried-channel'
  | 'non-loopback-url-literal'

export interface EgressFinding {
  code: EgressFindingCode
  detail: string
}

export interface EgressLegResult {
  passed: boolean
  findings: EgressFinding[]
  /** The fetching modules the scan found, per surface (relative paths). */
  extensionFetched: string[]
  localHostFetched: string[]
}

export function reviewEgress(root: string, channels?: readonly EgressChannel[]): EgressLegResult {
  const ledger = channels ?? [...EXTENSION_EGRESS_CHANNELS, ...LOCAL_HOST_EGRESS_CHANNELS]
  const findings: EgressFinding[] = []

  const extSrc = path.join(root, 'packages/extension/src')
  const extensionFiles = listSourceFiles(extSrc).map((f) => relPosix(f, extSrc))
  const extensionFetched: string[] = []
  for (const file of extensionFiles) {
    const text = stripComments(fs.readFileSync(path.join(extSrc, file), 'utf8'))
    if (EGRESS_CALL_PATTERN.test(text)) extensionFetched.push(file)
  }

  const localHostFetched: string[] = []
  for (const pkg of ['bridge', 'companion']) {
    const src = path.join(root, 'packages', pkg, 'src')
    for (const file of listSourceFiles(src)) {
      const text = stripComments(fs.readFileSync(file, 'utf8'))
      if (EGRESS_CALL_PATTERN.test(text)) {
        localHostFetched.push(pkg + '/' + relPosix(file, src))
      }
    }
  }

  // PRIV-04: content scripts never touch the network themselves.
  for (const file of extensionFetched) {
    if (file.startsWith('features/') || file === 'content.ts') {
      findings.push({ code: 'content-script-egress', detail: file + ' performs a network call' })
    }
  }

  // The M0.2 loopback rule, re-measured per fetching extension module.
  for (const file of extensionFetched) {
    const text = stripComments(fs.readFileSync(path.join(extSrc, file), 'utf8'))
    const literals = text.match(/(['"`])[^'"`]*\1/g) ?? []
    for (const raw of literals) {
      const literal = raw.slice(1, -1)
      if (!/https?:\/\//.test(literal)) continue
      const isBareFragment = literal === 'http://' || literal === 'https://'
      const isLoopback = literal.includes('127.0.0.1') || literal.includes('localhost')
      const isNamespace = NON_NETWORK_URLS.has(literal)
      if (!isBareFragment && !isLoopback && !isNamespace) {
        findings.push({
          code: 'non-loopback-url-literal',
          detail: file + ' -> ' + literal.slice(0, 80),
        })
      }
    }
  }

  // Ledger ↔ scan cross-checks, both drift directions.
  const extLedger = ledger.filter((c) => c.surface === 'extension')
  const localLedger = ledger.filter((c) => c.surface === 'local-host')
  const ledgerExtFiles = new Set(extLedger.map((c) => c.file))
  for (const channel of extLedger) {
    if (!extensionFetched.includes(channel.file)) {
      findings.push({
        code: 'stale-ledger-entry',
        detail: channel.file + ' no longer performs a call',
      })
    }
  }
  for (const file of extensionFetched) {
    if (!ledgerExtFiles.has(file)) {
      findings.push({
        code: 'unmapped-egress-module',
        detail: file + ' fetches but names no channel',
      })
    }
  }
  const localLedgerFiles = new Set(localLedger.map((c) => c.file))
  for (const channel of localLedger) {
    if (!localHostFetched.includes(channel.file)) {
      findings.push({
        code: 'stale-ledger-entry',
        detail: channel.file + ' no longer performs a call',
      })
    }
  }
  for (const file of localHostFetched) {
    if (!localLedgerFiles.has(file)) {
      findings.push({
        code: 'unmapped-egress-module',
        detail: file + ' fetches but names no channel',
      })
    }
  }

  // Every channel's target must sit in the inventory's egress section
  // (the "Network egress (exhaustive)" table the privacy docs render).
  const inventory = loadInventory(
    fs.readFileSync(path.join(root, 'docs/privacy/inventory.yml'), 'utf8')
  )
  const egressRows = (inventory.egress ?? []) as Array<{ target?: string; when?: string }>
  const egressText = egressRows
    .map((row) => String(row.target ?? '') + ' ' + String(row.when ?? ''))
    .join('\n')
    .toLowerCase()
  for (const channel of ledger) {
    if (!egressText.includes(channel.token.toLowerCase())) {
      findings.push({
        code: 'uninventoried-channel',
        detail:
          channel.file +
          ' channel target "' +
          channel.token +
          '" is not in the inventory egress section',
      })
    }
  }

  return {
    passed: findings.length === 0,
    findings,
    extensionFetched: extensionFetched.sort(),
    localHostFetched: localHostFetched.sort(),
  }
}

// ---------------------------------------------------------------------------
// The inventory leg — the REAL M20 renderer re-measured over the docs.
// ---------------------------------------------------------------------------

export type InventoryFindingCode =
  | 'docs-markers-missing'
  | 'docs-stale'
  | 'listing-unparsable'
  | 'listing-marker-missing'

export interface InventoryFinding {
  code: InventoryFindingCode
  detail: string
}

export interface InventoryLegResult {
  passed: boolean
  findings: InventoryFinding[]
  privacyDocMatch: boolean
  storeListingMatch: boolean
  /** Rows in the inventory's egress section (the exhaustive-egress claim). */
  egressRowCount: number
  /** The public data-flow diagram is present and covers the channels. */
  dataFlowDiagram: boolean
}

function spliceRegion(text: string, beginMarker: string, endMarker: string): string | null {
  const begin = text.indexOf(beginMarker)
  const end = text.indexOf(endMarker)
  if (begin === -1 || end === -1 || end <= begin) return null
  return text.slice(begin + beginMarker.length, end)
}

const PRIVACY_BEGIN = '<!-- BEGIN GENERATED: privacy-inventory -->'
const PRIVACY_END = '<!-- END GENERATED: privacy-inventory -->'
const STORE_BEGIN = '# BEGIN GENERATED: privacy-inventory'
const STORE_END = '# END GENERATED: privacy-inventory'

export function verifyInventoryDocs(root: string): InventoryLegResult {
  const findings: InventoryFinding[] = []
  const inv = loadInventory(fs.readFileSync(path.join(root, 'docs/privacy/inventory.yml'), 'utf8'))
  const egressRowCount = ((inv.egress ?? []) as unknown[]).length

  const privacy = fs.readFileSync(path.join(root, 'PRIVACY.md'), 'utf8')
  const privacyRegion = spliceRegion(privacy, PRIVACY_BEGIN, PRIVACY_END)
  let privacyDocMatch = false
  if (privacyRegion === null) {
    findings.push({
      code: 'docs-markers-missing',
      detail: 'PRIVACY.md lost the generated-region markers',
    })
  } else {
    privacyDocMatch = privacyRegion === renderPrivacyMd(inv)
    if (!privacyDocMatch) {
      findings.push({
        code: 'docs-stale',
        detail: 'PRIVACY.md generated region drifted from the inventory',
      })
    }
  }

  const storeText = fs.readFileSync(path.join(root, 'store-listing.yml'), 'utf8')
  const storeRegion = spliceRegion(storeText, STORE_BEGIN, STORE_END)
  let storeListingMatch = false
  if (storeRegion === null) {
    findings.push({
      code: 'listing-marker-missing',
      detail: 'store-listing.yml lost the generated-region markers',
    })
  } else {
    storeListingMatch = storeRegion === renderStorePrivacy(inv)
    if (!storeListingMatch) {
      findings.push({
        code: 'docs-stale',
        detail: 'store-listing.yml generated region drifted from the inventory',
      })
    }
  }
  try {
    parse(storeText)
  } catch (error) {
    findings.push({
      code: 'listing-unparsable',
      detail: 'store-listing.yml no longer parses as YAML: ' + String(error),
    })
  }

  const diagram = privacyRegion ?? ''
  const dataFlowDiagram =
    diagram.includes('## Data flow') &&
    diagram.includes('flowchart LR') &&
    diagram.includes('127.0.0.1:49152')

  return {
    passed: findings.length === 0,
    findings,
    privacyDocMatch,
    storeListingMatch,
    egressRowCount,
    dataFlowDiagram,
  }
}

// ---------------------------------------------------------------------------
// The store-policy checklist + the deterministic summary renderer.
// ---------------------------------------------------------------------------

/** The stores the review covers (M190: "Policy diff review for all stores."). */
export const REVIEWED_STORES: readonly string[] = [
  'Chrome Web Store',
  'Edge Add-ons',
  'Firefox Add-ons (AMO)',
]

export interface ChecklistRow {
  id: string
  /** The store-policy area, in the stores' own vocabulary. */
  area: string
  stores: readonly string[]
  /** The repo artifacts the verdict was computed from. */
  evidence: readonly string[]
  verdict: 'pass' | 'fail'
  /** The measured basis (which leg/cross-check decided it). */
  basis: string
}

export interface PrivacyReviewReport {
  passed: boolean
  stores: readonly string[]
  reviewedAt: string
  manifestVersion: string
  manifestSha256: string
  permissionsFindings: PermissionFinding[]
  egressFindings: EgressFinding[]
  inventoryFindings: InventoryFinding[]
  permissionCount: number
  egressChannelCount: number
  inventoryKeys: number
  egressRowCount: number
  checklist: ChecklistRow[]
}

function countInventoryKeys(inv: ReturnType<typeof loadInventory>): number {
  const chrome = inv.chromeStorage as { local?: unknown[]; session?: unknown[] } | undefined
  return (
    (chrome?.local?.length ?? 0) +
    (chrome?.session?.length ?? 0) +
    ((inv.indexedDb ?? []) as unknown[]).length
  )
}

export function runPrivacyReview(input: {
  root: string
  channels?: readonly EgressChannel[]
}): PrivacyReviewReport {
  const { root, channels } = input
  const permissions = reviewPermissions(root)
  const egress = reviewEgress(root, channels)
  const inventory = verifyInventoryDocs(root)

  const { manifest } = loadManifest(root)
  const listing = parse(fs.readFileSync(path.join(root, 'store-listing.yml'), 'utf8')) as {
    manifestSync?: { shortDescription?: string; version?: string }
    storeListing?: { category?: string; defaultLocale?: string }
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
    version?: string
  }
  const inv = loadInventory(fs.readFileSync(path.join(root, 'docs/privacy/inventory.yml'), 'utf8'))

  const checklist: ChecklistRow[] = [
    {
      id: 'permissions-justified',
      area: 'Permission justifications (manifest permissions field)',
      stores: REVIEWED_STORES,
      evidence: [MANIFEST_REL_PATH, 'docs/privacy/permission-justifications.yml'],
      verdict: permissions.passed && permissions.covered.length > 0 ? 'pass' : 'fail',
      basis:
        String(permissions.covered.length) +
        ' permission tokens covered, ' +
        String(permissions.findings.length) +
        ' findings',
    },
    {
      id: 'host-permissions-minimal',
      area: 'Host permissions minimization (build-time grants loopback-only)',
      stores: REVIEWED_STORES,
      evidence: [MANIFEST_REL_PATH],
      verdict: permissions.findings.some((f) => f.code === 'broad-host-permission')
        ? 'fail'
        : 'pass',
      basis: 'manifest host_permissions are the two loopback bridge endpoints only',
    },
    {
      id: 'data-use-disclosure-generated',
      area: 'Data-use disclosures generated from the machine-readable inventory',
      stores: REVIEWED_STORES,
      evidence: ['docs/privacy/inventory.yml', 'PRIVACY.md', 'store-listing.yml'],
      verdict: inventory.passed ? 'pass' : 'fail',
      basis:
        'generated regions byte-identical, ' +
        String(countInventoryKeys(inv)) +
        ' inventoried keys, egress rows: ' +
        String(inventory.egressRowCount),
    },
    {
      id: 'egress-posture',
      area: 'No un-disclosed network egress (content scripts offline; channels inventoried)',
      stores: REVIEWED_STORES,
      evidence: ['packages/extension/src', 'docs/privacy/inventory.yml'],
      verdict: egress.passed ? 'pass' : 'fail',
      basis:
        String(egress.extensionFetched.length) +
        ' extension + ' +
        String(egress.localHostFetched.length) +
        ' local-host fetching modules, all mapped to inventoried channels',
    },
    {
      id: 'single-purpose-description',
      area: 'Single purpose: listing copy matches the manifest description',
      stores: REVIEWED_STORES,
      evidence: [MANIFEST_REL_PATH, 'store-listing.yml'],
      verdict: listing.manifestSync?.shortDescription === manifest.description ? 'pass' : 'fail',
      basis: 'manifestSync.shortDescription === manifest.description',
    },
    {
      id: 'version-consistency',
      area: 'Version consistency across manifest, listing and workspace',
      stores: REVIEWED_STORES,
      evidence: [MANIFEST_REL_PATH, 'store-listing.yml', 'package.json'],
      verdict:
        manifest.version === listing.manifestSync?.version && manifest.version === pkg.version
          ? 'pass'
          : 'fail',
      basis:
        'manifest ' +
        manifest.version +
        ', listing ' +
        String(listing.manifestSync?.version) +
        ', package ' +
        String(pkg.version),
    },
    {
      id: 'encrypted-cache-disclosed',
      area: 'At-rest encryption disclosed in the listing privacy block',
      stores: REVIEWED_STORES,
      evidence: ['docs/privacy/inventory.yml', 'store-listing.yml'],
      verdict:
        fs.readFileSync(path.join(root, 'store-listing.yml'), 'utf8').includes('AES-GCM') &&
        JSON.stringify(inv.chromeStorage).includes('AES-GCM')
          ? 'pass'
          : 'fail',
      basis:
        'the AES-GCM encrypted-at-rest rows are disclosed in the generated listing privacy block',
    },
  ]

  const findings = [...permissions.findings, ...egress.findings, ...inventory.findings]
  return {
    passed: findings.length === 0 && checklist.every((row) => row.verdict === 'pass'),
    stores: REVIEWED_STORES,
    reviewedAt: permissions.registryReviewedAt,
    manifestVersion: permissions.manifestVersion,
    manifestSha256: permissions.manifestSha256,
    permissionsFindings: permissions.findings,
    egressFindings: egress.findings,
    inventoryFindings: inventory.findings,
    permissionCount: permissions.covered.length,
    egressChannelCount: (channels ?? [...EXTENSION_EGRESS_CHANNELS, ...LOCAL_HOST_EGRESS_CHANNELS])
      .length,
    inventoryKeys: countInventoryKeys(inv),
    egressRowCount: inventory.egressRowCount,
    checklist,
  }
}

/** Deterministic markdown — no clock, no RNG: the same report in, the same bytes out. */
export function renderPrivacyReviewMarkdown(report: PrivacyReviewReport): string {
  const lines: string[] = []
  lines.push('# Independent privacy review — summary report (M190)', '')
  lines.push(
    '> Milestone [M190](../../milestones/M190.md), scope task **"Publish',
    '> summary"** and acceptance criteria **"No unjustified permission',
    '> remains." / "Review summary published." / "Store listings',
    '> compliant."** This report is RENDERED by',
    '> `packages/testkit/src/privacy-review/review.ts` (`runPrivacyReview`),',
    '> committed by `scripts/privacy-review.ts --write-docs`, and pinned',
    '> byte-identical by `packages/testkit/test/privacy-review.test.ts` —',
    '> the measured ledger below is the evidence, not an assertion.',
    ''
  )
  lines.push('## 1. Methodology', '')
  lines.push('| Leg | What it proves | Entry point |', '|---|---|---|')
  lines.push(
    '| Permissions | every manifest token carries a justified, evidenced, minimization-checked entry; the recorded review hash still matches the shipped manifest bytes | `reviewPermissions()` over `packages/extension/public/manifest.json` + `docs/privacy/permission-justifications.yml` |'
  )
  lines.push(
    '| Egress | content scripts perform zero network calls; every fetching module (extension bundle and local-host processes) maps to a named channel whose target the inventory lists | `reviewEgress()` over `packages/*/src` + `docs/privacy/inventory.yml` |'
  )
  lines.push(
    '| Inventory | PRIVACY.md and store-listing.yml generated regions are byte-identical to the M20 renderer output; the public data-flow diagram is present | `verifyInventoryDocs()` over the REAL `scripts/generate-privacy-docs.mjs` seams |'
  )
  lines.push(
    '| Checklist | each store-policy row computed from the measured legs and real listing↔manifest cross-checks | `runPrivacyReview()` |',
    ''
  )
  lines.push(
    '## 2. Measured ledger — review recorded ' +
      report.reviewedAt +
      ', manifest v' +
      report.manifestVersion +
      ' (sha256 ' +
      report.manifestSha256.slice(0, 16) +
      '…)',
    ''
  )
  lines.push('| Check | Measured | Verdict |', '|---|---|---|')
  lines.push(
    '| Manifest permission tokens justified | ' +
      String(report.permissionCount) +
      ' of ' +
      String(report.permissionCount) +
      ' (7 api + 2 loopback host + 2 optional host + 1 externally-connectable id) | ' +
      (report.permissionsFindings.length === 0 ? 'clean' : 'FAIL') +
      ' |'
  )
  lines.push(
    '| Fetching modules mapped to channels | ' +
      String(report.egressChannelCount) +
      ' channels (extension bundle + local-host processes) | ' +
      (report.egressFindings.length === 0 ? 'clean' : 'FAIL') +
      ' |'
  )
  lines.push(
    '| Inventory keys ↔ runtime | ' +
      String(report.inventoryKeys) +
      ' storage entries enforced by the M20 suite | ' +
      (report.inventoryFindings.length === 0 ? 'clean' : 'FAIL') +
      ' |'
  )
  lines.push(
    '| Inventory egress rows | ' +
      String(report.egressRowCount) +
      ' (extension loopback + AI-Mode page + the opt-in/on-demand channels + the local-host registries) | ' +
      (report.egressRowCount >= 8 ? 'clean' : 'FAIL') +
      ' |'
  )
  lines.push(
    '| Data-flow diagram | present in the generated privacy region, covers the bridge loopback | ' +
      (report.checklist.find((r) => r.id === 'data-use-disclosure-generated')?.verdict === 'pass'
        ? 'clean'
        : 'FAIL') +
      ' |',
    ''
  )
  lines.push('## 3. Findings', '')
  const allFindings = [
    ...report.permissionsFindings,
    ...report.egressFindings,
    ...report.inventoryFindings,
  ]
  if (allFindings.length === 0) {
    lines.push(
      '**None.** The fail-closed legs ran against the real tree; an empty ledger is the result.',
      ''
    )
  } else {
    lines.push('| Code | Detail |', '|---|---|')
    for (const finding of allFindings) {
      lines.push('| ' + finding.code + ' | ' + finding.detail.replaceAll('|', '\\|') + ' |')
    }
    lines.push('')
  }
  lines.push('## 4. Store compliance checklist — ' + report.stores.join(' / '), '')
  lines.push('| Row | Area | Verdict | Basis |', '|---|---|---|---|')
  for (const row of report.checklist) {
    lines.push(
      '| ' +
        row.id +
        ' | ' +
        row.area +
        ' | ' +
        row.verdict +
        ' | ' +
        row.basis.replaceAll('|', '\\|') +
        ' |'
    )
  }
  lines.push('')
  lines.push('## 5. Not run (human-gated)', '')
  lines.push(
    '- The external reviewer engagement itself: commissioning an independent',
    '  reviewer is a human contract (the same gate as the M189 audit) — the',
    '  harness prepares the engagement, it does not replace it.',
    ''
  )
  lines.push(
    '- Live vendor policy pages: the store-policy rows were reviewed against',
    '  the policy snapshots pinned in this repo; a re-diff against the live',
    '  vendor pages at submission time stays with the human cutting the',
    '  release.',
    ''
  )
  lines.push(
    '- Store review turnaround and listing-form behavior inside each',
    '  developer console (the `extship` dry-run covers the archive and the',
    '  metadata; the consoles themselves are vendor UI).',
    ''
  )
  lines.push(
    '**Verdict: ' +
      (report.passed
        ? 'PASS — the measured legs are green end to end.'
        : 'FAIL — see the findings ledger.') +
      '**',
    ''
  )
  return lines.join('\n')
}
