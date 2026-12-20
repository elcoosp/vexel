/**
 * M162 (milestones/M162.md) — the compatibility-guarantee and API-stability
 * renders, the pure half of "Migration and compatibility guarantee
 * documentation." and the acceptance criterion "API stability policy
 * published."
 *
 * The two documents are GENERATED from the live constants the code ships —
 * the same fail-closed discipline as the M103 security-model render and the
 * M12/M197 generated docs: every version, schema id and count in the
 * committed file is re-derived from an import at render time, and the
 * platform gate (release-gate/platform-gate.ts) byte-compares the committed
 * file against a fresh render. A version bump that forgets its migration
 * row, or a doc edited by hand, is a gate failure — never silent drift.
 *
 * The compatibility doc answers ONE question per stored format: what does
 * v3.0.0 read, what does it upgrade, and what does it refuse — the M162
 * test plan's "Upgrade matrix." rows (the M12 extension matrix and the
 * M140 library matrix) are the executable proof beside it.
 *
 * The stability policy carries the M142 versioning rule verbatim ("the
 * plugin API is semver'd ... deprecate in N, remove in N+1") and renders
 * the LIVE deprecation table (`PLUGIN_API_DEPRECATIONS`) plus the pinned
 * semver surfaces, so the published policy cannot drift from the code.
 */
import { PROTOCOL_VERSION } from '../../protocol/src/catalog.ts'
import { LICENSE_SCHEMA } from '../../core/src/licensing.ts'
import { MANAGED_POLICY_FIELDS, MANAGED_POLICY_SCHEMA } from '../../core/src/managed-policy.ts'
import { PLUGIN_HOST_VERSION, PLUGIN_MANIFEST_SCHEMA } from '../../core/src/plugin-runtime.ts'
import { PLUGIN_KIT_TEMPLATE_VERSION } from '../../core/src/plugin-kit.ts'
import {
  PLUGIN_REGISTRY_INDEX_SCHEMA,
  PLUGIN_REVOCATIONS_SCHEMA,
} from '../../core/src/plugin-store.ts'
import { SETTINGS_FIELDS } from '../../extension/src/settings/schema.ts'
import { NAMESPACE_BUDGETS, STORAGE_KEYS } from '../../extension/src/storage/namespaces.ts'
import { LIBRARY_SCHEMA } from '../../extension/src/features/thread-library.ts'
import { PLUGIN_API_DEPRECATIONS, PLUGIN_API_VERSION } from '../../plugin-api/src/version.ts'
import { renderChannelTable } from './release-cut/channel.ts'

/** Fail-closed surface read: a missing constant must stop the render. */
function requireConstant<T>(value: T, label: string): T {
  if (value === undefined || value === null) {
    throw new Error(`compat render: the ${label} constant is missing — refusing to render`)
  }
  return value
}

/** The storage/format surface rows, every value read from the live import. */
export interface CompatSurfaceRow {
  surface: string
  /** The live schema id / version expression, rendered with its constant name. */
  schema: string
  /** The source file the constant lives in (repo-root-relative). */
  source: string
  /** What v3.0.0 does with the format. */
  behavior: string
}

export function compatSurfaceRows(): readonly CompatSurfaceRow[] {
  const storageKeys = requireConstant(STORAGE_KEYS, 'STORAGE_KEYS')
  const namespaces = requireConstant(NAMESPACE_BUDGETS, 'NAMESPACE_BUDGETS')
  const fields = requireConstant(SETTINGS_FIELDS, 'SETTINGS_FIELDS')
  return [
    {
      surface: 'Wire protocol (extension ⇄ companion)',
      schema: `PROTOCOL_VERSION = ${requireConstant(PROTOCOL_VERSION, 'PROTOCOL_VERSION')}`,
      source: 'packages/protocol/src/catalog.ts',
      behavior:
        'negotiated at session open (M69): the host answers with the lowest common version; a companion older than the extension\u2019s floor pairs with a documented warning, never silently',
    },
    {
      surface: 'Extension storage namespaces',
      schema: `STORAGE_KEYS (${Object.keys(storageKeys).length} keys) + NAMESPACE_BUDGETS (${Object.keys(namespaces).length} budgets)`,
      source: 'packages/extension/src/storage/namespaces.ts',
      behavior:
        'read through the M3 store facade: every StoreDef upgrades legacy raw values (version 0) through its migrations chain; a value that fails the CURRENT schema check is a typed schema-mismatch error, never a partial write',
    },
    {
      surface: 'Settings schema',
      schema: `SETTINGS_FIELDS (${fields.length} controlled fields)`,
      source: 'packages/extension/src/settings/schema.ts',
      behavior:
        'defaults stay additive: an unknown stored field is preserved verbatim across export → import, a missing field falls back to DEFAULT_SETTINGS (the M4 controller), unknown values are refused with typed issues',
    },
    {
      surface: 'Thread library envelope',
      schema: `LIBRARY_SCHEMA = ${requireConstant(LIBRARY_SCHEMA, 'LIBRARY_SCHEMA')}`,
      source: 'packages/extension/src/features/thread-library.ts',
      behavior:
        'the M108 sealed envelope: plaintext or foreign schemas refuse with schema-mismatch, a future version refuses (rollback safety), an over-budget envelope hits the quota wall — the M140 upgrade matrix runs these legs over the real createVexelStores wiring',
    },
    {
      surface: 'Plugin manifest',
      schema: `PLUGIN_MANIFEST_SCHEMA = ${requireConstant(PLUGIN_MANIFEST_SCHEMA, 'PLUGIN_MANIFEST_SCHEMA')} (min host PLUGIN_HOST_VERSION = ${requireConstant(PLUGIN_HOST_VERSION, 'PLUGIN_HOST_VERSION')})`,
      source: 'packages/core/src/plugin-runtime.ts',
      behavior:
        'fail-closed parse: unknown permissions, unknown contribution kinds and unknown top-level fields violate; a manifest whose minHostVersion exceeds the runtime is refused before install',
    },
    {
      surface: 'Plugin API surface',
      schema: `PLUGIN_API_VERSION = ${requireConstant(PLUGIN_API_VERSION, 'PLUGIN_API_VERSION')}`,
      source: 'packages/plugin-api/src/version.ts',
      behavior:
        'a plugin runs when the API MAJOR matches and the host minor.patch is at least the declared one; major bumps are hard breaks gated by the deprecation process (see docs/api-stability.md)',
    },
    {
      surface: 'Plugin registry index',
      schema: `PLUGIN_REGISTRY_INDEX_SCHEMA = ${requireConstant(PLUGIN_REGISTRY_INDEX_SCHEMA, 'PLUGIN_REGISTRY_INDEX_SCHEMA')}`,
      source: 'packages/core/src/plugin-store.ts',
      behavior:
        'HMAC-SHA256 over the exact canonical index bytes with key-id rotation (M15/M90 primitives); byte drift answers INDEX_MISMATCH before the signature is checked, a tampered index never verifies',
    },
    {
      surface: 'Plugin revocation list',
      schema: `PLUGIN_REVOCATIONS_SCHEMA = ${requireConstant(PLUGIN_REVOCATIONS_SCHEMA, 'PLUGIN_REVOCATIONS_SCHEMA')}`,
      source: 'packages/core/src/plugin-store.ts',
      behavior:
        'poll plan is daily; a failed fetch keeps the last-known list (revocations never lapse silently) and a match disables through the M141 transition table',
    },
    {
      surface: 'Plugin dev-kit template',
      schema: `PLUGIN_KIT_TEMPLATE_VERSION = ${requireConstant(PLUGIN_KIT_TEMPLATE_VERSION, 'PLUGIN_KIT_TEMPLATE_VERSION')}`,
      source: 'packages/core/src/plugin-kit.ts',
      behavior:
        'the scaffolder stamps the template version into generated plugins; a kit newer than the host refuses to scaffold rather than emitting an uninstallable bundle',
    },
    {
      surface: 'Enterprise managed policy',
      schema: `MANAGED_POLICY_SCHEMA = ${requireConstant(MANAGED_POLICY_SCHEMA, 'MANAGED_POLICY_SCHEMA')} (${MANAGED_POLICY_FIELDS.length} manageable paths)`,
      source: 'packages/core/src/managed-policy.ts',
      behavior:
        'fail-closed parse: unknown paths, wrong types and off-vocabulary enums refuse with the offending path named; a valid doc pins the managed locks at daemon start (M149)',
    },
    {
      surface: 'License record',
      schema: `LICENSE_SCHEMA = ${requireConstant(LICENSE_SCHEMA, 'LICENSE_SCHEMA')}`,
      source: 'packages/core/src/licensing.ts',
      behavior:
        'Ed25519 verification FIRST, then the atomic 0600 state write; a malformed or wrongly-signed record refuses activation with the verification reason, never a partial activation (M150)',
    },
  ]
}

/** The full compatibility/migration guarantee document (deterministic). */
export function buildCompatibilityDoc(): string {
  const out: string[] = []
  out.push('# Compatibility and migration guarantees — v3.0.0 (M162)')
  out.push('')
  out.push('Generated by `pnpm docs:compat` from the live constants the code ships')
  out.push('(scripts/generate-compat-doc.ts → packages/testkit/src/compat-doc.ts).')
  out.push('Byte-deterministic; the platform-gate test re-renders this file from the')
  out.push('same imports, so a version bump that forgets its migration row fails CI')
  out.push('(the M28 single-source discipline applied to the compatibility claims).')
  out.push('')
  out.push('M162 scope line pinned here (quoted verbatim):')
  out.push('')
  out.push('> "Migration and compatibility guarantee documentation."')
  out.push('')
  out.push('## The guarantee')
  out.push('')
  out.push('v3.0.0 reads every stored format listed below at the schema version the')
  out.push('constant names. Values stored by supported earlier releases upgrade through')
  out.push('the owning store\u2019s migration chain on first read; anything the code cannot')
  out.push('prove it understands — an unknown schema id, a future version, a value that')
  out.push('fails the current shape check — is refused with a typed error and left')
  out.push('byte-identical on disk. Nothing is silently rewritten, dropped or')
  out.push('"healed" by inference: the refusal paths are the same ones the upgrade')
  out.push('matrices pin, and every refusal names the field or path that failed.')
  out.push('Downgrades are supported the same way: a v2.x binary reading a v3-era')
  out.push('envelope answers schema-mismatch instead of guessing, which is what makes')
  out.push('the rollback drill\u2019s restore path honest.')
  out.push('')
  out.push('## Storage and format surfaces')
  out.push('')
  out.push('| Surface | Schema / version (live) | Source | v3.0.0 behavior |')
  out.push('|---|---|---|---|')
  for (const row of compatSurfaceRows()) {
    out.push(`| ${row.surface} | ${row.schema} | ${row.source} | ${row.behavior} |`)
  }
  out.push('')
  out.push('## Release channels on the v3.0.0 train')
  out.push('')
  out.push('Beta, release-candidate and stable builds of the same version share one')
  out.push('storage era: installing the rc over the beta, or stable over the rc, runs')
  out.push('exactly the migration rows above — a channel switch is never a data')
  out.push('migration of its own. The tags below are the pinned train the release')
  out.push('workflow publishes through (`pnpm release:channel` resolves them; the')
  out.push('`prerelease` flag of the GitHub publish step is the resolver\u2019s verdict):')
  out.push('')
  for (const line of renderChannelTable().split('\n')) out.push(line)
  out.push('')
  out.push('## The executable proof')
  out.push('')
  out.push('The claims above are pinned by the upgrade matrices, both run live by the')
  out.push('M162 platform gate (`pnpm platform:gate`) on every push and as a required')
  out.push('release step:')
  out.push('')
  out.push('- the M12 extension-storage matrix (the released v0.3.x eras over the')
  out.push('  real `createVexelStores` wiring, the M20 cache discard and the SEC-10')
  out.push('  page-origin recents documented in the verdicts);')
  out.push('- the M140 library upgrade matrix (pre-library, plaintext, corrupt,')
  out.push('  future-version and over-budget envelopes over the real store factory).')
  out.push('')
  out.push('A migration row without a green matrix leg — or a matrix leg without a row')
  out.push('here — fails the gate.')
  out.push('')
  return out.join('\n')
}

/** The published API-stability policy (deterministic). */
export function buildApiStabilityDoc(): string {
  const apiVersion = requireConstant(PLUGIN_API_VERSION, 'PLUGIN_API_VERSION')
  const deprecations = requireConstant(PLUGIN_API_DEPRECATIONS, 'PLUGIN_API_DEPRECATIONS')
  const out: string[] = []
  out.push('# API stability policy (M162)')
  out.push('')
  out.push('Generated by `pnpm docs:compat` from the live versioning modules')
  out.push('(packages/testkit/src/compat-doc.ts); byte-deterministic and')
  out.push('docs-match pinned — the policy cannot drift from the code it describes.')
  out.push('')
  out.push('M162 acceptance criterion pinned here (quoted verbatim):')
  out.push('')
  out.push('> "API stability policy published."')
  out.push('')
  out.push('## The versioning rule')
  out.push('')
  out.push('Every surface below is semver\u2019d. A consumer declares the minimum version')
  out.push('it needs; a host runs the consumer when the MAJOR matches and the host\u2019s')
  out.push('minor.patch is at least the declared one. A major bump is a hard break,')
  out.push('and every removal goes through the deprecation process first —')
  out.push('**deprecate in N, remove in N+1** — so consumers always get a version to')
  out.push('migrate in. (The plugin-API rule is the M142 policy, quoted from')
  out.push('packages/plugin-api/src/version.ts; the same rule governs the wire')
  out.push('protocol and the settings schema.)')
  out.push('')
  out.push('## The pinned surfaces')
  out.push('')
  out.push('| Surface | Version (live constant) | Source | Stability |')
  out.push('|---|---|---|---|')
  out.push(
    `| Plugin API | PLUGIN_API_VERSION = ${apiVersion} | packages/plugin-api/src/version.ts | stable (v1) |`
  )
  out.push(
    `| Wire protocol | PROTOCOL_VERSION = ${requireConstant(PROTOCOL_VERSION, 'PROTOCOL_VERSION')} | packages/protocol/src/catalog.ts | negotiated (M69) |`
  )
  out.push(
    `| Plugin manifest | PLUGIN_MANIFEST_SCHEMA = ${requireConstant(PLUGIN_MANIFEST_SCHEMA, 'PLUGIN_MANIFEST_SCHEMA')} | packages/core/src/plugin-runtime.ts | schema\u2019d, fail-closed |`
  )
  out.push(
    `| Registry index | PLUGIN_REGISTRY_INDEX_SCHEMA = ${requireConstant(PLUGIN_REGISTRY_INDEX_SCHEMA, 'PLUGIN_REGISTRY_INDEX_SCHEMA')} | packages/core/src/plugin-store.ts | signed, byte-exact |`
  )
  out.push('')
  out.push('Within a stable major: fields and methods may be ADDED (a minor bump),')
  out.push('behavior may be tightened when the failure mode is a typed refusal, and')
  out.push('nothing may be removed or repurposed. Storage formats follow the same')
  out.push('ladder — see docs/compatibility-v3.md for the per-format guarantees.')
  out.push('')
  out.push('## Open deprecations')
  out.push('')
  out.push('Rendered from the live `PLUGIN_API_DEPRECATIONS` table')
  out.push('(packages/plugin-api/src/version.ts):')
  out.push('')
  out.push('| Deprecated surface | Deprecated in | Will be removed in | Replacement |')
  out.push('|---|---|---|---|')
  if (deprecations.length === 0) {
    out.push('| — (none) | — | — | — |')
    out.push('')
    out.push(`No deprecations are open at v${apiVersion}: every future removal`)
    out.push('lands here first, with its replacement, for at least one minor train.')
  } else {
    for (const d of deprecations) {
      out.push(`| ${d.id} | ${d.since} | ${d.removeIn} | ${d.note} |`)
    }
    out.push('')
    out.push(`A surface listed above is removed in the version the row names;`)
    out.push(`until then the host keeps answering it (the M142 contract tests`)
    out.push(`pin host versions N and N-1).`)
  }
  out.push('')
  out.push('## Enforcement')
  out.push('')
  out.push('- the plugin-API contract tests pin host versions N and N-1')
  out.push('  (packages/plugin-api/test/contract.test.ts);')
  out.push('- the M162 platform gate re-renders this policy and byte-compares it, so')
  out.push('  a version bump without a policy row is a failed gate;')
  out.push('- the wire protocol negotiates (M69) instead of assuming, so a mixed')
  out.push('  fleet degrades loudly, never silently.')
  out.push('')
  return out.join('\n')
}
