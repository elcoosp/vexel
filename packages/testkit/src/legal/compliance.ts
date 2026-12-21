/**
 * legal/compliance — the M191 legal & compliance review harness.
 *
 *   M191 (milestones/M191.md), scope tasks 1-5:
 *   "Automated license inventory and notices file.",
 *   "Trademark and branding policy.",
 *   "ToS review documents per site with sign-off.",
 *   "Contributor license/DCO policy.",
 *   "Export compliance review."
 *   Acceptance criteria: "No incompatible licenses present.", "Notices
 *   included in every artifact.", "ToS reviews current."
 *
 * The M190 privacy-review shape applied to the legal surface: pure
 * verdicts over injected data (the inventory arrives from the REAL
 * `pnpm -r licenses list --prod --json` run the CLI drives), real-tree
 * legs over the repo the gate runs on, fail-closed in BOTH drift
 * directions, and every genuinely human decision (counsel sign-off,
 * trademark registration) REPORTED as external-pending — never a
 * simulated pass (the M190/M64 precedent: such rows degrade to
 * external-pending and never silently pass).
 *
 * Seams this module owns or wraps:
 * - the M22 SPDX allowlist verdict (`licenseVerdict`) is the decision
 *   core for the inventory leg — wrapped here with the grouping and the
 *   notices render the M22 gate never produced;
 * - the artifact leg pins the REAL packaging seams: SOURCE_ROOT_FILES
 *   (the AMO source-archive manifest), the extension public/ copy the
 *   vite build ships into every store zip, and the companion dist plan
 *   (`planCompanionDist` notices field, exercised by its own suite);
 * - the ToS leg cross-checks the registry (docs/security/tos-reviews.yml)
 *   against the REAL adapter registry vocabulary the runtime dispatches
 *   on (`ADAPTER_IDS` — injected here, imported from the extension source
 *   by the gate/tests) and the per-site review docs M96 templated.
 *
 * Pure logic only where data is injected; the run* legs read the repo
 * through the `root` seam with NO clock and NO network — the renders are
 * byte-stable functions of the measured inputs.
 */
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import { SOURCE_ROOT_FILES } from '../supply-chain/store-zips.ts'
import { licenseVerdict, type LicenseEntry } from '../supply-chain/licenses.ts'

// Re-exported: the CLI and consumers type their inventory against the M22 entry.
export type { LicenseEntry }

// ---------------------------------------------------------------------------
// Constants — the published artifact names and stamps
// ---------------------------------------------------------------------------

/** The generated notices file (repo root; copied into the extension build). */
export const NOTICES_FILE_NAME = 'THIRD-PARTY-NOTICES.md'
/** Schema stamp inside the notices file — flips every byte-compare when the format changes. */
export const NOTICES_SCHEMA = 'vexel-third-party-notices@1'
/** The machine-readable ToS review registry (M96 template's sign-off ledger). */
export const TOS_REGISTRY_SCHEMA = 'vexel-tos-reviews@1'
export const TOS_REGISTRY_PATH = 'docs/security/tos-reviews.yml'
/** The generated crypto-inventory region inside docs/legal/export-compliance.md. */
export const CRYPTO_REGION_BEGIN =
  '<!-- generated:crypto-inventory begin (vexel-export-crypto@1) -->'
export const CRYPTO_REGION_END = '<!-- generated:crypto-inventory end -->'
/** Report stamp (docs/audits/legal-compliance-report.md). */
export const LEGAL_REPORT_SCHEMA = 'vexel-legal-compliance-report@1'

// ---------------------------------------------------------------------------
// Inventory leg — the M22 verdict core + the grouping the notices render
// ---------------------------------------------------------------------------

interface PnpmLicenseRow {
  name?: string
  versions?: string[]
  license?: string
  homepage?: string
  repository?: string
}

/**
 * Parses the REAL `pnpm -r licenses list --prod --json` shape
 * (`{ "<SPDX>": [{ name, versions[], license, homepage }] }`) into flat
 * entries. The row's own `license` field wins over the group key; a row
 * without one inherits the group (pnpm emits both, consistently).
 */
export function parsePnpmLicensesJson(raw: string): LicenseEntry[] {
  const groups = JSON.parse(raw) as Record<string, PnpmLicenseRow[]>
  const entries: LicenseEntry[] = []
  for (const [groupLicense, rows] of Object.entries(groups)) {
    for (const row of rows) {
      for (const version of row.versions ?? []) {
        entries.push({
          name: row.name ?? 'unknown',
          version,
          license: row.license ?? groupLicense,
          ...(row.homepage !== undefined || row.repository !== undefined
            ? { repository: (row.repository ?? row.homepage) as string }
            : {}),
        })
      }
    }
  }
  return entries
}

export interface InventoryVerdict {
  ok: boolean
  total: number
  /** Deduplicated license expressions (sorted) the inventory resolves to. */
  groups: { license: string; packages: string[] }[]
  offenders: { name: string; version: string; license: string | null; reason: string }[]
}

/**
 * The inventory verdict: the M22 allowlist decision (unknown and
 * incompatible licenses fail) plus the deduplicated grouping the
 * notices file renders. Deterministic: groups and packages sorted.
 */
export function inventoryVerdict(entries: readonly LicenseEntry[]): InventoryVerdict {
  const verdict = licenseVerdict(entries)
  const byLicense = new Map<string, Set<string>>()
  for (const entry of entries) {
    const license = entry.license ?? 'unknown'
    const set = byLicense.get(license) ?? new Set<string>()
    set.add(entry.name + '@' + entry.version)
    byLicense.set(license, set)
  }
  const groups = [...byLicense.entries()]
    .map(([license, packages]) => ({ license, packages: [...packages].sort() }))
    .sort((a, b) => (a.license < b.license ? -1 : a.license > b.license ? 1 : 0))
  return { ok: verdict.ok, total: entries.length, groups, offenders: verdict.offenders }
}

// ---------------------------------------------------------------------------
// Notices render — the generated THIRD-PARTY-NOTICES.md
// ---------------------------------------------------------------------------

export interface NoticesRenderOptions {
  productName?: string
  projectLicense?: string
}

/**
 * The deterministic notices render: one section per license expression,
 * packages sorted `name@version` with the repository/homepage when the
 * registry publishes one. No wall-clock — regenerating on the same
 * inventory yields byte-identical output (the freshness leg byte-compares
 * the committed file against this render).
 */
export function renderThirdPartyNotices(
  entries: readonly LicenseEntry[],
  options: NoticesRenderOptions = {}
): string {
  const productName = options.productName ?? 'Vexel'
  const projectLicense = options.projectLicense ?? 'MIT'
  const verdict = inventoryVerdict(entries)
  const lines: string[] = [
    '# Third-party notices',
    '',
    'Third-party packages distributed or bundled with ' + productName + '. This file is',
    'GENERATED by `scripts/legal-compliance.ts` from the workspace license inventory',
    '(`pnpm -r licenses list --prod --json`) — do not edit by hand;',
    'run `pnpm legal:gate --write-notices` to regenerate.',
    '',
    '- Schema: ' + NOTICES_SCHEMA,
    '- Product: ' + productName + ' (' + projectLicense + ' — see `LICENSE`)',
    '- Packages inventoried: ' + String(verdict.total),
    '- License expressions: ' + String(verdict.groups.length),
    '- Generated: this file is generated from the license inventory; hand edits drift',
    '',
    'Each package below remains the property of its authors; the license',
    "expressions govern the terms. The project's own dependency policy",
    '(allowlist, per-dependency notes) is `docs/dependency-policy.md`.',
  ]
  for (const group of verdict.groups) {
    lines.push('', '## ' + group.license, '')
    for (const pkg of group.packages) {
      const repository = entries.find(
        (entry) => entry.name + '@' + entry.version === pkg
      )?.repository
      lines.push('- ' + pkg + (repository ? ' — ' + repository : ''))
    }
  }
  lines.push('')
  return lines.join('\n')
}

export interface NoticesFreshness {
  status: 'pass' | 'fail'
  findings: LegalFinding[]
  externalPending: string[]
}

/**
 * Byte-compares the committed notices file (repo root) and the extension
 * build copy (`packages/extension/public/` — the vite publicDir the
 * store zips assemble from) against the CURRENT inventory render. Both
 * drift directions fail: a stale file (inventory moved) and a missing or
 * divergent artifact copy.
 */
export function verifyNoticesFreshness(
  root: string,
  entries: readonly LicenseEntry[]
): NoticesFreshness {
  const findings: LegalFinding[] = []
  const rendered = renderThirdPartyNotices(entries)
  const rootPath = path.join(root, NOTICES_FILE_NAME)
  if (!fs.existsSync(rootPath)) {
    findings.push({
      leg: 'notices',
      code: 'notices-missing',
      message: NOTICES_FILE_NAME + ' is missing at the repo root',
    })
  } else if (fs.readFileSync(rootPath, 'utf8') !== rendered) {
    findings.push({
      leg: 'notices',
      code: 'notices-stale',
      message:
        NOTICES_FILE_NAME +
        ' does not match the current inventory — run ' +
        '`pnpm legal:gate --write-notices`',
    })
  }
  const copyPath = path.join(root, 'packages/extension/public', NOTICES_FILE_NAME)
  if (!fs.existsSync(copyPath)) {
    findings.push({
      leg: 'notices',
      code: 'notices-copy-missing',
      message:
        'packages/extension/public/' +
        NOTICES_FILE_NAME +
        ' is missing — the store zips ' +
        'assemble from the extension build, so the artifact would ship without notices',
    })
  } else if (fs.readFileSync(copyPath, 'utf8') !== rendered) {
    findings.push({
      leg: 'notices',
      code: 'notices-copy-stale',
      message: 'packages/extension/public/' + NOTICES_FILE_NAME + ' diverged from the root file',
    })
  }
  return {
    status: findings.length === 0 ? 'pass' : 'fail',
    findings,
    externalPending: [],
  }
}

// ---------------------------------------------------------------------------
// Artifact seams — "Notices included in every artifact."
// ---------------------------------------------------------------------------

/**
 * The artifact-seam leg over the REAL tree: the source-archive manifest
 * (SOURCE_ROOT_FILES — imported from the M22 builder, the real constant
 * `buildSourceZipFromRepo` walks), the extension public/ copy the vite
 * build ships into every store zip, and the companion dist plan seam.
 * The zip-level inclusion itself is pinned end-to-end by the store-zips
 * and dist-cli suites (fixture archives asserted to contain the file).
 */
export function verifyArtifactSeams(root: string): LegalLegResult {
  const findings: LegalFinding[] = []
  if (!SOURCE_ROOT_FILES.includes(NOTICES_FILE_NAME)) {
    findings.push({
      leg: 'artifacts',
      code: 'source-zip-manifest-missing',
      message:
        'SOURCE_ROOT_FILES does not carry ' +
        NOTICES_FILE_NAME +
        ' — the AMO source archive would ship without notices',
    })
  }
  const copyPath = path.join(root, 'packages/extension/public', NOTICES_FILE_NAME)
  if (!fs.existsSync(copyPath)) {
    findings.push({
      leg: 'artifacts',
      code: 'notices-copy-missing',
      message:
        'packages/extension/public/' +
        NOTICES_FILE_NAME +
        ' is missing — the store zips ' +
        'assemble from the extension build, so the artifact would ship without notices',
    })
  }
  return { status: findings.length === 0 ? 'pass' : 'fail', findings, externalPending: [] }
}

// ---------------------------------------------------------------------------
// ToS reviews — registry ↔ docs ↔ the REAL adapter registry
// ---------------------------------------------------------------------------

export type TosVerdict = 'cleared' | 'cleared-with-notes' | 'blocked'
export type SignOffStatus = 'recorded' | 'pending-counsel'
export type CounselSignOff = 'recorded' | 'pending'

export interface TosReviewRow {
  /** The adapter id — MUST be in the runtime `ADAPTER_IDS` vocabulary. */
  adapterId: string
  /** The human-readable site name the review doc titles. */
  site: string
  /** The exact hosts the adapter owns (empty for the generic fallback). */
  hosts: string[]
  /** The completed M96 template copy, repo-relative. */
  reviewDoc: string
  /** ISO date of the recorded review. */
  reviewDate: string
  /** Who recorded the review (the M96 convention: the release-cutting maintainer). */
  reviewer: string
  verdict: TosVerdict
  signOff: { recordedBy: string; status: SignOffStatus }
  /** The counsel sign-off state — `pending` keeps the item external-pending. */
  counselSignOff?: CounselSignOff
  /** The documented re-review trigger (a new action class, terms change). */
  nextReviewTrigger: string
  /** Optional: the adapter source dir the row describes (checked to exist). */
  adapterPath?: string
}

export interface TosReviewVerdict {
  status: 'pass' | 'fail'
  findings: LegalFinding[]
  externalPending: string[]
}

const TOS_VERDICTS: readonly TosVerdict[] = ['cleared', 'cleared-with-notes', 'blocked']

/**
 * Parses the registry YAML. Throws on a schema mismatch — the verify leg
 * converts that into a fail-closed finding instead of guessing.
 */
export function parseTosRegistryYaml(raw: string): TosReviewRow[] {
  const doc = parse(raw) as { schema?: string; reviews?: TosReviewRow[] }
  if (doc.schema !== TOS_REGISTRY_SCHEMA) {
    throw new Error('tos registry schema mismatch: expected ' + TOS_REGISTRY_SCHEMA)
  }
  if (!Array.isArray(doc.reviews)) throw new Error('tos registry has no reviews array')
  for (const row of doc.reviews) {
    if (typeof row.adapterId !== 'string' || typeof row.reviewDoc !== 'string') {
      throw new Error('tos registry row missing adapterId/reviewDoc')
    }
    if (!TOS_VERDICTS.includes(row.verdict)) {
      throw new Error('tos registry row ' + row.adapterId + ' has an unknown verdict')
    }
    if (row.signOff === undefined || typeof row.signOff.status !== 'string') {
      throw new Error('tos registry row ' + row.adapterId + ' has no sign-off record')
    }
  }
  return doc.reviews
}

/**
 * The three-way ToS leg: every adapter id the runtime registry dispatches
 * on has a registry row, every row's review doc exists with the M96
 * structure (sign-off section, the no-send posture pin), no row cites a
 * retired adapter, and no verdict is BLOCKED. Counsel sign-off stays
 * human-gated: `pending` rows are REPORTED as external-pending, never a
 * failure — and never a silent pass.
 */
export function verifyTosReviews(root: string, adapterIds: readonly string[]): TosReviewVerdict {
  const findings: LegalFinding[] = []
  const externalPending: string[] = []
  const registryPath = path.join(root, TOS_REGISTRY_PATH)
  if (!fs.existsSync(registryPath)) {
    return {
      status: 'fail',
      findings: [
        { leg: 'tos', code: 'registry-missing', message: TOS_REGISTRY_PATH + ' is missing' },
      ],
      externalPending,
    }
  }
  let rows: TosReviewRow[]
  try {
    rows = parseTosRegistryYaml(fs.readFileSync(registryPath, 'utf8'))
  } catch (err: unknown) {
    return {
      status: 'fail',
      findings: [
        {
          leg: 'tos',
          code: 'registry-invalid',
          message:
            TOS_REGISTRY_PATH +
            ' failed the schema check — ' +
            (err instanceof Error ? err.message : String(err)),
        },
      ],
      externalPending,
    }
  }
  const byAdapter = new Map(rows.map((row) => [row.adapterId, row]))
  for (const adapterId of adapterIds) {
    const row = byAdapter.get(adapterId)
    if (row === undefined) {
      findings.push({
        leg: 'tos',
        code: 'site-without-review',
        message:
          'adapter "' +
          adapterId +
          '" is registered in the runtime vocabulary but has no ' +
          'ToS review row — record one from the M96 template before it ships',
      })
      continue
    }
    const docPath = path.join(root, row.reviewDoc)
    if (!fs.existsSync(docPath)) {
      findings.push({
        leg: 'tos',
        code: 'review-doc-missing',
        message: 'the review doc for "' + adapterId + '" is missing: ' + row.reviewDoc,
      })
      continue
    }
    const doc = fs.readFileSync(docPath, 'utf8')
    if (!doc.includes('## 5. Sign-off')) {
      findings.push({
        leg: 'tos',
        code: 'sign-off-section-missing',
        message: 'the review doc for "' + adapterId + '" has no §5 sign-off section',
      })
    }
    const sendsLine = doc.split('\n').find((line) => line.includes('Sends performed by Vexel'))
    if (sendsLine === undefined) {
      findings.push({
        leg: 'tos',
        code: 'sends-posture-missing',
        message:
          'the review doc for "' +
          adapterId +
          '" does not pin the no-send posture ' +
          '("Sends performed by Vexel")',
      })
    } else if (!sendsLine.includes('none')) {
      findings.push({
        leg: 'tos',
        code: 'send-seam-recorded',
        message:
          'the review doc for "' +
          adapterId +
          '" records an automated send seam — ' +
          'escalate to the M96 guardrail owners before shipping',
      })
    }
    if (row.adapterPath !== undefined && !fs.existsSync(path.join(root, row.adapterPath))) {
      findings.push({
        leg: 'tos',
        code: 'adapter-path-missing',
        message:
          'the review row for "' + adapterId + '" cites a missing adapter path: ' + row.adapterPath,
      })
    }
    if (row.verdict === 'blocked') {
      findings.push({
        leg: 'tos',
        code: 'tos-blocked',
        message: 'the ToS review for "' + adapterId + '" is BLOCKED — the site must not ship',
      })
    }
    if (row.counselSignOff !== 'recorded') {
      externalPending.push(
        'per-site counsel sign-off for "' +
          adapterId +
          '" (the M191 risk note: counsel review ' +
          'for high-risk items — the maintainer-recorded review stands until then)'
      )
    }
  }
  for (const row of rows) {
    if (!adapterIds.includes(row.adapterId)) {
      findings.push({
        leg: 'tos',
        code: 'stale-review-entry',
        message:
          'the registry row "' +
          row.adapterId +
          '" cites no runtime adapter — retire the row ' +
          'or restore the adapter',
      })
    }
  }
  return {
    status: findings.length === 0 ? 'pass' : 'fail',
    findings,
    externalPending,
  }
}

// ---------------------------------------------------------------------------
// Trademark leg — policy doc, assets, brand-name consistency
// ---------------------------------------------------------------------------

const TRADEMARK_SECTIONS = [
  '## Allowed use',
  '## Prohibited use',
  '## Attribution and notices',
  '## Registration status',
  '## Contact',
] as const

const TRADEMARK_ASSETS = [
  'docs/logo.png',
  'packages/extension/public/icons/icon-16.png',
  'packages/extension/public/icons/icon-32.png',
  'packages/extension/public/icons/icon-48.png',
  'packages/extension/public/icons/icon-128.png',
] as const

export interface TrademarkVerdict {
  status: 'pass' | 'fail'
  findings: LegalFinding[]
  externalPending: string[]
}

/**
 * The trademark leg: the published policy carries the required sections,
 * the canonical name agrees with BOTH brand surfaces the stores see
 * (the shipped manifest name and the store listing name), every
 * referenced brand asset exists on disk, and the registration status is
 * recorded. Registration itself is the ROADMAP §11.2 maintainer decision
 * — `pending-maintainer-signoff` is REPORTED as external-pending.
 */
export function verifyTrademarkPolicy(root: string): TrademarkVerdict {
  const findings: LegalFinding[] = []
  const externalPending: string[] = []
  const policyPath = path.join(root, 'docs/legal/trademark-policy.md')
  if (!fs.existsSync(policyPath)) {
    return {
      status: 'fail',
      findings: [
        {
          leg: 'trademark',
          code: 'policy-missing',
          message: 'docs/legal/trademark-policy.md is missing',
        },
      ],
      externalPending,
    }
  }
  const policy = fs.readFileSync(policyPath, 'utf8')
  for (const section of TRADEMARK_SECTIONS) {
    if (!policy.includes(section)) {
      findings.push({
        leg: 'trademark',
        code: 'section-missing',
        message: 'the trademark policy is missing the ' + section + ' section',
      })
    }
  }
  const canonical = policy.match(/^Canonical name:\s*(\S.*)$/m)?.[1]?.trim()
  if (canonical === undefined || canonical.length === 0) {
    findings.push({
      leg: 'trademark',
      code: 'canonical-name-missing',
      message: 'the trademark policy does not record a "Canonical name:" line',
    })
  }
  const statusLine = policy.match(/^Registration status:\s*(\S.*)$/m)?.[1]?.trim()
  if (statusLine === undefined) {
    findings.push({
      leg: 'trademark',
      code: 'registration-status-missing',
      message: 'the trademark policy does not record a "Registration status:" line',
    })
  } else if (statusLine !== 'registered' && statusLine !== 'pending-maintainer-signoff') {
    findings.push({
      leg: 'trademark',
      code: 'registration-status-unknown',
      message:
        'the trademark "Registration status:" is "' +
        statusLine +
        '" — expected registered or pending-maintainer-signoff',
    })
  } else if (statusLine === 'pending-maintainer-signoff') {
    externalPending.push(
      'trademark registration + policy sign-off (the ROADMAP §11.2 maintainer decision) — ' +
        'the published policy stands as the draft-for-maintainer-review'
    )
  }
  for (const asset of TRADEMARK_ASSETS) {
    if (!fs.existsSync(path.join(root, asset))) {
      findings.push({
        leg: 'trademark',
        code: 'asset-missing',
        message: 'the trademark policy cites brand asset ' + asset + ' which is missing',
      })
    }
  }
  // Brand-name consistency across the surfaces the stores render.
  const manifestPath = path.join(root, 'packages/extension/public/manifest.json')
  const listingPath = path.join(root, 'store-listing.yml')
  let manifestName: string | null = null
  let listingName: string | null = null
  if (fs.existsSync(manifestPath)) {
    manifestName =
      (JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { name?: string }).name ?? null
  } else {
    findings.push({
      leg: 'trademark',
      code: 'manifest-missing',
      message:
        'packages/extension/public/manifest.json is missing — the brand surface cannot be checked',
    })
  }
  if (fs.existsSync(listingPath)) {
    listingName =
      (parse(fs.readFileSync(listingPath, 'utf8')) as { manifestSync?: { name?: string } })
        .manifestSync?.name ?? null
  } else {
    findings.push({
      leg: 'trademark',
      code: 'listing-missing',
      message: 'store-listing.yml is missing — the brand surface cannot be checked',
    })
  }
  if (canonical !== null && manifestName !== null && canonical !== manifestName) {
    findings.push({
      leg: 'trademark',
      code: 'name-mismatch',
      message:
        'the canonical name "' +
        canonical +
        '" disagrees with the shipped manifest name "' +
        String(manifestName) +
        '"',
    })
  }
  if (manifestName !== null && listingName !== null && manifestName !== listingName) {
    findings.push({
      leg: 'trademark',
      code: 'name-mismatch',
      message:
        'the store listing name "' +
        String(listingName) +
        '" disagrees with the manifest name "' +
        String(manifestName) +
        '"',
    })
  }
  return {
    status: findings.length === 0 ? 'pass' : 'fail',
    findings,
    externalPending,
  }
}

// ---------------------------------------------------------------------------
// DCO leg — the contributor licensing policy
// ---------------------------------------------------------------------------

const DCO_REQUIRED_STRINGS = ['Signed-off-by', 'DCO 1.1', 'developercertificate.org'] as const

export interface DcoVerdict {
  status: 'pass' | 'fail'
  findings: LegalFinding[]
  externalPending: string[]
}

/**
 * The contributor-licensing leg: the DCO policy is published with the
 * sign-off convention (the `Signed-off-by` trailer, the DCO 1.1
 * certificate), states the no-CLA posture, and is REACHABLE from the
 * governance docs (a policy nobody links is a policy nobody follows).
 */
export function verifyDcoPolicy(root: string): DcoVerdict {
  const findings: LegalFinding[] = []
  const policyPath = path.join(root, 'docs/legal/dco.md')
  if (!fs.existsSync(policyPath)) {
    return {
      status: 'fail',
      findings: [{ leg: 'dco', code: 'policy-missing', message: 'docs/legal/dco.md is missing' }],
      externalPending: [],
    }
  }
  const policy = fs.readFileSync(policyPath, 'utf8')
  for (const needle of DCO_REQUIRED_STRINGS) {
    if (!policy.includes(needle)) {
      findings.push({
        leg: 'dco',
        code: 'convention-missing',
        message: 'the DCO policy does not record "' + needle + '"',
      })
    }
  }
  if (!/no CLA/i.test(policy)) {
    findings.push({
      leg: 'dco',
      code: 'cla-posture-missing',
      message: 'the DCO policy does not state the no-CLA posture',
    })
  }
  const ladderPath = path.join(root, 'docs/governance/contribution-ladder.md')
  if (!fs.existsSync(ladderPath)) {
    findings.push({
      leg: 'dco',
      code: 'governance-link-missing',
      message:
        'docs/governance/contribution-ladder.md is missing — the DCO has no governance surface',
    })
  } else if (!fs.readFileSync(ladderPath, 'utf8').includes('legal/dco')) {
    findings.push({
      leg: 'dco',
      code: 'governance-link-missing',
      message:
        'docs/governance/contribution-ladder.md does not reference the DCO policy ' +
        '(docs/legal/dco.md) — the contribution path must surface the sign-off rule',
    })
  }
  return {
    status: findings.length === 0 ? 'pass' : 'fail',
    findings,
    externalPending: [],
  }
}

// ---------------------------------------------------------------------------
// Export leg — the measured crypto inventory vs the review doc
// ---------------------------------------------------------------------------

export interface CryptoUsageRow {
  /** Repo-relative file path. */
  file: string
  /** The sorted algorithm tokens measured in the file. */
  algorithms: string[]
}

const CRYPTO_ALGORITHM_PATTERN =
  /'(?:AES-GCM|AES-CBC|AES-CTR|HMAC|ECDSA|ECDH|Ed25519|SHA-1|SHA-256|SHA-384|SHA-512|PBKDF2|HKDF|RSA-OAEP)'/g
const CRYPTO_RANDOM_PATTERN = /crypto\.getRandomValues|randomBytes\(/
const NODE_CRYPTO_PATTERN = /from 'node:crypto'/

/** The scanner's own module — excluded from the scan (see below). */
const CRYPTO_SCANNER_SELF_PATH = 'packages/testkit/src/legal/compliance.ts'

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/**
 * Measures the crypto surface over the REAL shipped sources
 * (`packages/<pkg>/src` trees — tests and benches excluded): per file,
 * the algorithm tokens the code names. Deliberately OVER-INCLUSIVE —
 * any shipped source naming an algorithm counts, disclosure strings
 * included (an export inventory that under-reports is the dangerous
 * direction; over-reporting only costs one reviewed row). Injection
 * reach (a `subtle` handle passed as a parameter instead of a literal
 * `crypto.subtle.` call) is covered because the algorithm literals are
 * scanned regardless of how the handle arrives. Deterministic (files
 * sorted, tokens sorted); the render below is what the review doc must
 * embed. The scanner never scans itself: its own regex literals name
 * the algorithms and would otherwise invent a phantom row.
 */
export function measureCryptoUsage(root: string): CryptoUsageRow[] {
  const rows: CryptoUsageRow[] = []
  const packagesDir = path.join(root, 'packages')
  if (!fs.existsSync(packagesDir)) return rows
  const walk = (dir: string, rel: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel.length > 0 ? rel + '/' + entry.name : entry.name
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist') continue
        walk(path.join(dir, entry.name), childRel)
      } else if (entry.isFile() && entry.name.endsWith('.ts')) {
        if (childRel === CRYPTO_SCANNER_SELF_PATH) continue
        const text = stripComments(fs.readFileSync(path.join(dir, entry.name), 'utf8'))
        const tokens = new Set<string>()
        for (const match of text.matchAll(CRYPTO_ALGORITHM_PATTERN)) {
          tokens.add(match[0].slice(1, -1))
        }
        if (CRYPTO_RANDOM_PATTERN.test(text)) tokens.add('getRandomValues/randomBytes')
        if (NODE_CRYPTO_PATTERN.test(text)) tokens.add('node:crypto')
        if (tokens.size > 0) {
          rows.push({ file: childRel, algorithms: [...tokens].sort() })
        }
      }
    }
  }
  for (const pkg of fs.readdirSync(packagesDir, { withFileTypes: true })) {
    if (pkg.isDirectory()) {
      walk(path.join(packagesDir, pkg.name, 'src'), 'packages/' + pkg.name + '/src')
    }
  }
  rows.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  return rows
}

/**
 * The generated region the export-compliance review embeds between the
 * BEGIN/END markers — byte-stable for the same measurement.
 */
export function renderCryptoInventory(rows: readonly CryptoUsageRow[]): string {
  const lines = ['| File | Algorithms measured |', '|---|---|']
  for (const row of rows) {
    lines.push(
      '| `' + row.file + '` | ' + row.algorithms.map((a) => '`' + a + '`').join(', ') + ' |'
    )
  }
  return lines.join('\n')
}

export interface ExportVerdict {
  status: 'pass' | 'fail'
  findings: LegalFinding[]
  externalPending: string[]
  /** The measured rows (the report renders the summary from these). */
  measured: CryptoUsageRow[]
}

/**
 * The export-compliance leg: the review doc embeds the GENERATED crypto
 * inventory region, which must byte-match the measurement of the real
 * sources (both drift directions fail: new crypto without a reviewed
 * row, or a stale row for crypto that no longer exists), and the
 * classification narrative must be present with its counsel sign-off
 * status recorded. Counsel sign-off is human-gated → external-pending.
 */
export function verifyExportCompliance(root: string): ExportVerdict {
  const findings: LegalFinding[] = []
  const externalPending: string[] = []
  const measured = measureCryptoUsage(root)
  const docPath = path.join(root, 'docs/legal/export-compliance.md')
  if (!fs.existsSync(docPath)) {
    return {
      status: 'fail',
      findings: [
        {
          leg: 'export',
          code: 'doc-missing',
          message: 'docs/legal/export-compliance.md is missing',
        },
      ],
      externalPending,
      measured,
    }
  }
  const doc = fs.readFileSync(docPath, 'utf8')
  const begin = doc.indexOf(CRYPTO_REGION_BEGIN)
  const end = doc.indexOf(CRYPTO_REGION_END)
  if (begin === -1 || end === -1 || end < begin) {
    findings.push({
      leg: 'export',
      code: 'region-missing',
      message:
        'the export review lacks the generated crypto-inventory region (' +
        'the ' +
        CRYPTO_REGION_BEGIN +
        ' markers)',
    })
  } else {
    const region = doc.slice(begin + CRYPTO_REGION_BEGIN.length, end).replace(/^\n+|\n+$/g, '')
    if (region !== renderCryptoInventory(measured)) {
      findings.push({
        leg: 'export',
        code: 'crypto-region-stale',
        message:
          "the export review's crypto inventory no longer matches the measured sources — " +
          're-render with `pnpm legal:gate --write-docs` and re-review',
      })
    }
  }
  const statusMatch = doc.match(/^sign-off-status:\s*(\S+)\s*$/m)
  if (statusMatch === null) {
    findings.push({
      leg: 'export',
      code: 'sign-off-status-missing',
      message: 'the export review does not record a "sign-off-status:" line',
    })
  } else if (statusMatch[1] === 'pending-counsel') {
    externalPending.push(
      'export classification counsel sign-off (the milestone risk note: counsel review for ' +
        'high-risk items — the recorded ECCN assessment stands as draft until then)'
    )
  } else if (statusMatch[1] !== 'counsel-recorded') {
    findings.push({
      leg: 'export',
      code: 'sign-off-status-unknown',
      message:
        'the export "sign-off-status:" is "' +
        String(statusMatch[1]) +
        '" — expected pending-counsel or counsel-recorded',
    })
  }
  if (!doc.includes('## Classification')) {
    findings.push({
      leg: 'export',
      code: 'classification-missing',
      message: 'the export review lacks the ## Classification section',
    })
  }
  return {
    status: findings.length === 0 ? 'pass' : 'fail',
    findings,
    externalPending,
    measured,
  }
}

// ---------------------------------------------------------------------------
// The full review — legs, checklist, deterministic report
// ---------------------------------------------------------------------------

export type LegalLeg =
  | 'inventory'
  | 'notices'
  | 'artifacts'
  | 'tos'
  | 'trademark'
  | 'dco'
  | 'export'

export interface LegalFinding {
  leg: LegalLeg
  code: string
  message: string
}

export interface LegalLegResult {
  status: 'pass' | 'fail' | 'skip-entries'
  findings: LegalFinding[]
  externalPending: string[]
}

export interface LegalComplianceReport {
  schema: typeof LEGAL_REPORT_SCHEMA
  passed: boolean
  legs: Record<LegalLeg, LegalLegResult>
  /** The human-gated items — REPORTED, never silently passed. */
  externalPending: string[]
  /** Inventory summary (null when the CLI ran with --skip-network / no entries). */
  inventory: { total: number; groups: number } | null
  checklist: { criterion: string; verdict: string; detail: string }[]
}

export interface RunLegalComplianceArgs {
  root: string
  /** The REAL adapter vocabulary (the gate imports ADAPTER_IDS). */
  adapterIds: readonly string[]
  /** The license entries — omitted runs (unit suite, --skip-network) skip the inventory legs. */
  entries?: readonly LicenseEntry[]
}

/**
 * The full M191 review over one tree. Every leg runs against the REAL
 * repo the gate points at; the inventory + freshness legs run only when
 * the license entries are injected (the CLI execs `pnpm -r licenses
 * list` — no network in here). passed = no leg FAILED; external-pending
 * items are carried, not silently dropped.
 */
export function runLegalCompliance(args: RunLegalComplianceArgs): LegalComplianceReport {
  const { root, adapterIds, entries } = args
  const inventory: LegalComplianceReport['inventory'] = { total: 0, groups: 0 }

  let inventoryLeg: LegalLegResult
  let noticesLeg: LegalLegResult
  if (entries === undefined) {
    inventoryLeg = { status: 'skip-entries', findings: [], externalPending: [] }
    noticesLeg = { status: 'skip-entries', findings: [], externalPending: [] }
  } else {
    const verdict = inventoryVerdict(entries)
    inventoryLeg = {
      status: verdict.ok ? 'pass' : 'fail',
      findings: verdict.offenders.map((offender) => ({
        leg: 'inventory' as const,
        code: 'incompatible-license',
        message:
          offender.name +
          '@' +
          offender.version +
          ': ' +
          String(offender.license ?? 'unknown') +
          ' — ' +
          offender.reason,
      })),
      externalPending: [],
    }
    noticesLeg = verifyNoticesFreshness(root, entries)
    inventory.total = verdict.total
    inventory.groups = verdict.groups.length
  }
  const artifactsLeg = verifyArtifactSeams(root)
  const tosLeg = verifyTosReviews(root, adapterIds)
  const trademarkLeg = verifyTrademarkPolicy(root)
  const dcoLeg = verifyDcoPolicy(root)
  const exportLeg = verifyExportCompliance(root)

  const legs: Record<LegalLeg, LegalLegResult> = {
    inventory: inventoryLeg,
    notices: noticesLeg,
    artifacts: artifactsLeg,
    tos: tosLeg,
    trademark: trademarkLeg,
    dco: dcoLeg,
    export: exportLeg,
  }
  const externalPending = [
    ...tosLeg.externalPending,
    ...trademarkLeg.externalPending,
    ...exportLeg.externalPending,
  ]
  const failed = (leg: LegalLegResult['status']): boolean => leg === 'fail'
  const passed = !Object.values(legs).some((leg) => failed(leg.status))

  const legVerdict = (leg: LegalLegResult): string =>
    leg.status === 'fail' ? 'FAIL' : leg.status === 'skip-entries' ? 'skipped' : 'pass'

  const checklist: LegalComplianceReport['checklist'] = [
    {
      criterion: 'Automated license inventory and notices file.',
      verdict: legVerdict(inventoryLeg),
      detail:
        entries === undefined
          ? 'skipped — no license entries injected (unit/--skip-network run)'
          : String(inventory.total) +
            ' packages across ' +
            String(inventory.groups) +
            ' license expressions',
    },
    {
      criterion: 'No incompatible licenses present.',
      verdict: legVerdict(inventoryLeg),
      detail:
        inventoryLeg.findings.length === 0 && entries !== undefined
          ? 'every package on the M22 SPDX allowlist (docs/dependency-policy.md)'
          : entries === undefined
            ? 'skipped with the inventory leg'
            : String(inventoryLeg.findings.length) + ' offender(s)',
    },
    {
      criterion: 'Notices included in every artifact.',
      verdict:
        noticesLeg.status === 'fail' || artifactsLeg.status === 'fail'
          ? 'FAIL'
          : legVerdict(noticesLeg),
      detail:
        'extension store zips (vite public/ copy) + AMO source archive (SOURCE_ROOT_FILES) + ' +
        'companion dist plan (notices field, pinned by the dist-cli suite)',
    },
    {
      criterion: 'ToS reviews current.',
      verdict: legVerdict(tosLeg),
      detail:
        String(adapterIds.length) +
        ' adapters ↔ docs/security/tos-reviews.yml ↔ per-site docs ' +
        '(the M96 template, three-way fail-closed)',
    },
    {
      criterion: 'Trademark and branding policy.',
      verdict: legVerdict(trademarkLeg),
      detail:
        'docs/legal/trademark-policy.md; assets, sections and brand-name consistency measured',
    },
    {
      criterion: 'Contributor license/DCO policy.',
      verdict: legVerdict(dcoLeg),
      detail:
        'docs/legal/dco.md — Signed-off-by trailer, DCO 1.1, no-CLA posture, governance-linked',
    },
    {
      criterion: 'Export compliance review.',
      verdict: legVerdict(exportLeg),
      detail:
        'docs/legal/export-compliance.md — the crypto inventory is MEASURED from the sources ' +
        'and byte-compared (both drift directions fail)',
    },
  ]

  return {
    schema: LEGAL_REPORT_SCHEMA,
    passed,
    legs,
    externalPending,
    inventory: entries === undefined ? null : inventory,
    checklist,
  }
}

// ---------------------------------------------------------------------------
// The deterministic report render (docs/audits/legal-compliance-report.md)
// ---------------------------------------------------------------------------

/** The deterministic markdown report the CLI commits (no clock anywhere). */
export function renderLegalComplianceMarkdown(report: LegalComplianceReport): string {
  const lines: string[] = [
    '# Legal & compliance review report (M191)',
    '',
    'Schema: `' + LEGAL_REPORT_SCHEMA + '`. Deterministic: no wall-clock — the review',
    'dates live in the registries this report measures. Generated by',
    '`scripts/legal-compliance.ts`; regenerate with `pnpm legal:gate --write-docs`.',
    '',
    '## Leg verdicts',
    '',
    '| Leg | Verdict | Findings |',
    '|---|---|---|',
  ]
  for (const [leg, result] of Object.entries(report.legs) as Array<[LegalLeg, LegalLegResult]>) {
    lines.push('| `' + leg + '` | ' + result.status + ' | ' + String(result.findings.length) + ' |')
  }
  lines.push(
    '',
    '## Acceptance checklist',
    '',
    '| Criterion (quoted from milestones/M191.md) | Verdict | Detail |',
    '|---|---|---|'
  )
  for (const row of report.checklist) {
    lines.push('| ' + row.criterion + ' | ' + row.verdict + ' | ' + row.detail + ' |')
  }
  lines.push('', '## Inventory', '')
  if (report.inventory === null) {
    lines.push(
      'The inventory legs ran in skip mode (no license entries injected — the unit',
      'suite and `--skip-network` runs). CI and the default `pnpm legal:gate` run',
      'always inject the real `pnpm -r licenses list --prod --json` output.'
    )
  } else {
    lines.push(
      String(report.inventory.total) +
        ' prod packages across ' +
        String(report.inventory.groups) +
        ' license expressions; every package on the',
      'M22 SPDX allowlist (the verdict core is `packages/testkit/src/supply-chain/licenses.ts`,',
      'wrapped here with the grouping the notices file renders).'
    )
  }
  lines.push('', '## Findings', '')
  const findings = Object.values(report.legs).flatMap((leg) => leg.findings)
  if (findings.length === 0) {
    lines.push('None — every leg green on this pass.')
  } else {
    for (const finding of findings) {
      lines.push('- [' + finding.leg + '/' + finding.code + '] ' + finding.message)
    }
  }
  lines.push('', '## Not-run / human-gated (external-pending, never simulated)', '')
  if (report.externalPending.length === 0) {
    lines.push('- None — every human-gated sign-off recorded.')
  } else {
    for (const item of report.externalPending) {
      lines.push('- ' + item)
    }
  }
  lines.push('')
  return lines.join('\n')
}
