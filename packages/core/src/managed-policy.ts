/**
 * core/managed-policy — the M149 enterprise managed policy (pure half).
 *
 * M149 (milestones/M149.md) scope, quoted verbatim:
 *   - "Managed schema covering all policy-relevant settings."
 *   - "ADMX/ADML, macOS plist, Linux JSON templates and docs."
 *   - "Locked-setting UI states with explanation."
 *   - "Audit log export for compliance."
 *   - "Companion honors the same policy file."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Managed values override user settings and are shown as locked." —
 *     the policy file pins ONLY paths from the curated
 *     MANAGED_POLICY_FIELDS vocabulary (the milestone's own risk
 *     mitigation: "only expose settings with security/compliance
 *     value"), type/enum-checked fail-closed. The extension merges the
 *     values through the M4 applyManagedOverlay (valid values override
 *     the user doc on every read) and the lock rows come from
 *     describeManagedLocks.
 *   - "Policy changes apply live." — the file doc schema here is what the
 *     extension's managed-store watch re-parses on every change
 *     (settings/store.ts); the decision itself is pure.
 *   - "Templates validated in CI." — renderPolicyTemplates is
 *     deterministic and validatePolicyTemplates structurally checks the
 *     generated ADMX/ADML/plist/JSON in the unit suite.
 *
 * Design decisions (ADR 0112): ONE policy vocabulary, FOUR deterministic
 * projections. The Chromium managed store reads the same dotted keys
 * (chrome.storage.managed), so the ADMX/ADML pair (Windows GPO), the
 * plist (macOS defaults) and the Linux JSON all generate from the parsed
 * policy — a template can never drift from the file schema. The
 * companion honors the SAME file: the parsed lock rides the M74 policy
 * store's managed lock (E_LOCKED refuses new capability grants) and the
 * same values land in the workspace policy surface.
 */

import { serializeAuditJsonl, type AuditEntry } from './audit-log.ts'

// ---------------------------------------------------------------------------
// "Managed schema covering all policy-relevant settings." — the vocabulary
// ---------------------------------------------------------------------------

export const MANAGED_POLICY_SCHEMA = 'vexel.managed-policy/v1'

export type ManagedPolicyType = 'boolean' | 'string' | 'number'

/** One policy-manageable setting (curated — security/compliance value only). */
export interface ManagedPolicyField {
  readonly path: string
  readonly type: ManagedPolicyType
  /** Allowed values for enum fields (string type). */
  readonly values?: readonly string[]
  /** The locked-UI explanation (what the admin controls and why). */
  readonly description: string
}

/**
 * The curated policy vocabulary. Real M4 settings paths — each row has
 * security or compliance value (kill switches, the outbound secret
 * policy, cloud egress toggles, PII export behavior, retention). A path
 * outside this list is refused at parse time: the policy surface cannot
 * grow silently (the milestone's risk mitigation).
 */
export const MANAGED_POLICY_FIELDS: readonly ManagedPolicyField[] = [
  {
    path: 'features.paste',
    type: 'boolean',
    description: 'managed: disable the paste pipeline (data-exfiltration control)',
  },
  {
    path: 'features.attachments',
    type: 'boolean',
    description: 'managed: disable attachments (data-exfiltration control)',
  },
  {
    path: 'features.palette',
    type: 'boolean',
    description: 'managed: disable the palette (surface control)',
  },
  {
    path: 'features.codeSave',
    type: 'boolean',
    description: 'managed: disable one-click save-to-file (write control)',
  },
  {
    path: 'features.export',
    type: 'boolean',
    description: 'managed: disable thread export (data-exfiltration control)',
  },
  {
    path: 'features.preview',
    type: 'boolean',
    description: 'managed: disable the preview surface (surface control)',
  },
  {
    path: 'features.onboarding',
    type: 'boolean',
    description: 'managed: disable onboarding (deployment control)',
  },
  {
    path: 'features.recents',
    type: 'boolean',
    description: 'managed: disable the recents cache (privacy control)',
  },
  {
    path: 'features.citations',
    type: 'boolean',
    description: 'managed: disable citations (surface control)',
  },
  {
    path: 'features.compare',
    type: 'boolean',
    description: 'managed: disable answer compare (surface control)',
  },
  {
    path: 'features.budget',
    type: 'boolean',
    description: 'managed: disable the budget panel (surface control)',
  },
  {
    path: 'secrets.scanMode',
    type: 'string',
    values: ['off', 'warn', 'redact', 'block'],
    description: 'managed: the outbound secret policy (M18)',
  },
  {
    path: 'privacy.threadCacheOptIn',
    type: 'boolean',
    description: 'managed: force the answer cache opt-in state (privacy control)',
  },
  {
    path: 'history.enabled',
    type: 'boolean',
    description: 'managed: disable prompt history (privacy control)',
  },
  {
    path: 'voice.cloudAllowed',
    type: 'boolean',
    description: 'managed: forbid cloud speech egress (network egress control)',
  },
  {
    path: 'voice.localOnly',
    type: 'boolean',
    description: 'managed: force local-only dictation (network egress control)',
  },
  {
    path: 'audio.localVoicesOnly',
    type: 'boolean',
    description: 'managed: forbid remote TTS voices (network egress control)',
  },
  {
    path: 'ai.enabled',
    type: 'boolean',
    description: 'managed: disable the local AI capability layer (compute control)',
  },
  {
    path: 'ai.allowFallbackEngine',
    type: 'boolean',
    description: 'managed: forbid the fallback AI engine (compute control)',
  },
  {
    path: 'piiRestore.exportMode',
    type: 'string',
    values: ['keep-placeholders', 'restore-values'],
    description: 'managed: what exports carry for redacted content (M116)',
  },
  {
    path: 'driftPatch.enabled',
    type: 'boolean',
    description: 'managed: disable host-drift patching (resilience control)',
  },
  {
    path: 'lint.enabled',
    type: 'boolean',
    description: 'managed: disable the pre-send lint (compliance control)',
  },
]

const FIELD_BY_PATH = new Map(MANAGED_POLICY_FIELDS.map((f) => [f.path, f]))

// ---------------------------------------------------------------------------
// The file parse — fail-closed
// ---------------------------------------------------------------------------

export type ManagedPolicyParse =
  | { readonly ok: true; readonly policy: ManagedPolicy }
  | { readonly ok: false; readonly reason: string }

/** One parsed managed policy (the lock + template input). */
export interface ManagedPolicy {
  readonly values: Readonly<Record<string, boolean | string | number>>
  /** The pinned paths, in vocabulary order. */
  readonly pinnedPaths: readonly string[]
  /** Optional admin note carried to the locked-UI explanation. */
  readonly explanation?: string
}

function checkValue(field: ManagedPolicyField, value: unknown): boolean | string | number | null {
  if (field.type === 'boolean' && typeof value === 'boolean') return value
  if (field.type === 'number' && typeof value === 'number' && Number.isFinite(value)) return value
  if (field.type === 'string' && typeof value === 'string') {
    if (field.values !== undefined && !field.values.includes(value)) return null
    return value
  }
  return null
}

/**
 * Parse one managed policy file (the companion file, the OS-template
 * export, the chrome.storage.managed doc — same shape). Fail-closed:
 * unknown paths, wrong types and off-vocabulary enums refuse with the
 * offending path named.
 */
export function parseManagedPolicyFile(raw: unknown): ManagedPolicyParse {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, reason: 'managed policy must be an object' }
  }
  const rec = raw as Record<string, unknown>
  if (rec['schema'] !== MANAGED_POLICY_SCHEMA) {
    return {
      ok: false,
      reason: 'expected schema ' + MANAGED_POLICY_SCHEMA + ' — got: ' + String(rec['schema']),
    }
  }
  if (typeof rec['values'] !== 'object' || rec['values'] === null || Array.isArray(rec['values'])) {
    return { ok: false, reason: 'managed policy needs a values object' }
  }
  const values: Record<string, boolean | string | number> = {}
  const pinnedPaths: string[] = []
  for (const [path, value] of Object.entries(rec['values'] as Record<string, unknown>)) {
    const field = FIELD_BY_PATH.get(path)
    if (field === undefined) {
      return {
        ok: false,
        reason:
          'unknown policy path ' +
          JSON.stringify(path) +
          ' — only curated policy-relevant settings are manageable',
      }
    }
    const checked = checkValue(field, value)
    if (checked === null) {
      const expected =
        field.values !== undefined
          ? 'one of ' + field.values.map((v) => JSON.stringify(v)).join(', ')
          : field.type
      return {
        ok: false,
        reason: 'policy path ' + path + ' needs ' + expected + ' — got: ' + String(value),
      }
    }
    values[path] = checked
    pinnedPaths.push(path)
  }
  const explanation = typeof rec['explanation'] === 'string' ? rec['explanation'] : undefined
  return {
    ok: true,
    policy: { values, pinnedPaths, ...(explanation !== undefined ? { explanation } : {}) },
  }
}

// ---------------------------------------------------------------------------
// "Locked-setting UI states with explanation."
// ---------------------------------------------------------------------------

/** One locked row (the locked-UI data: what is pinned, to what, why). */
export interface ManagedLockRow {
  readonly path: string
  readonly value: boolean | string | number
  readonly explanation: string
}

/** The locked-UI rows for a parsed policy, in vocabulary order. */
export function describeManagedLocks(policy: ManagedPolicy): readonly ManagedLockRow[] {
  const rows: ManagedLockRow[] = []
  for (const field of MANAGED_POLICY_FIELDS) {
    if (!(field.path in policy.values)) continue
    const value = policy.values[field.path]
    const note = policy.explanation === undefined ? '' : ' — ' + policy.explanation
    rows.push({
      path: field.path,
      value: value as boolean | string | number,
      explanation: 'locked by managed policy: ' + field.description + note,
    })
  }
  return rows
}

// ---------------------------------------------------------------------------
// "ADMX/ADML, macOS plist, Linux JSON templates and docs."
// ---------------------------------------------------------------------------

export interface PolicyTemplates {
  readonly admx: string
  readonly adml: string
  readonly plist: string
  readonly linuxJson: string
}

function xmlEscape(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Render the OS policy templates for one policy. Deterministic output —
 * the same policy always renders byte-identical templates (the CI
 * validation and the docs stay in lockstep). The Chromium managed store
 * reads the same dotted keys, so every projection emits the same paths.
 */
export function renderPolicyTemplates(policy: ManagedPolicy): PolicyTemplates {
  const rows = describeManagedLocks(policy)
  const escape = xmlEscape

  const policies = rows
    .map((row) => {
      if (typeof row.value === 'boolean') {
        return [
          '    <policy class="both" name="' +
            escape(row.path) +
            '" displayName="$(string.' +
            escape(row.path) +
            ')">',
          '      <explainText>' + escape(row.explanation) + '</explainText>',
          '      <enableList/>',
          '      <disableList/>',
          '      <enabledValue><decimal value="1"/></enabledValue>',
          '      <disabledValue><decimal value="0"/></disabledValue>',
          '    </policy>',
        ].join('\n')
      }
      return [
        '    <policy class="both" name="' +
          escape(row.path) +
          '" displayName="$(string.' +
          escape(row.path) +
          ')">',
        '      <explainText>' + escape(row.explanation) + '</explainText>',
        '      <list key="' + escape(row.path) + '" valuePrefix=""/>',
        '    </policy>',
      ].join('\n')
    })
    .join('\n')

  const admx = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<policyDefinitions revision="1" schemaVersion="1.0">',
    '  <categories>',
    '    <category name="Vexel" displayName="$(string.Vexel)" />',
    '  </categories>',
    '  <policies>',
    policies,
    '  </policies>',
    '</policyDefinitions>',
    '',
  ].join('\n')

  const strings = rows
    .map(
      (row) =>
        '      <string id="' +
        escape(row.path) +
        '">' +
        escape(row.path + ': ' + row.explanation) +
        '</string>'
    )
    .join('\n')
  const adml = [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<policyDefinitionResources revision="1" schemaVersion="1.0">',
    '  <displayName>Vexel managed policy</displayName>',
    '  <description>ADML strings for the Vexel managed policy templates (M149).</description>',
    '  <resources>',
    '    <stringTable>',
    '      <string id="Vexel">Vexel</string>',
    strings,
    '    </stringTable>',
    '  </resources>',
    '</policyDefinitionResources>',
    '',
  ].join('\n')

  const plistEntries = rows
    .map((row) => {
      const v = row.value
      const rendered =
        typeof v === 'boolean'
          ? v
            ? '<true/>'
            : '<false/>'
          : typeof v === 'number'
            ? '<integer>' + String(v) + '</integer>'
            : '<string>' + escape(v) + '</string>'
      return '    <key>' + escape(row.path) + '</key>\n    ' + rendered
    })
    .join('\n')
  const plist = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>com.google.Chrome</key>',
    '  <dict>',
    plistEntries,
    '  </dict>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n')

  const linuxJson = JSON.stringify(policy.values, null, 2) + '\n'

  return { admx, adml, plist, linuxJson }
}

// ---------------------------------------------------------------------------
// "Templates validated in CI." — the structural validator
// ---------------------------------------------------------------------------

export type PolicyTemplateVerdict =
  | { readonly ok: true; readonly violations: readonly [] }
  | { readonly ok: false; readonly violations: readonly string[] }

function balanced(text: string, open: string, close: string): boolean {
  return text.split(open).length === text.split(close).length
}

/**
 * Structurally validate rendered templates: balanced XML elements, one
 * policy element per pinned path, a parseable plist skeleton and a Linux
 * JSON object. Fail-closed on any drift — this is the CI gate.
 */
export function validatePolicyTemplates(templates: PolicyTemplates): PolicyTemplateVerdict {
  const violations: string[] = []
  const { admx, adml, plist, linuxJson } = templates

  if (!admx.includes('<policyDefinitions')) violations.push('admx: missing policyDefinitions root')
  if (!balanced(admx, '<policy ', '</policy>')) violations.push('admx: unbalanced policy elements')
  if (!balanced(admx, '<policyDefinitions', '</policyDefinitions>')) {
    violations.push('admx: unbalanced policyDefinitions root')
  }
  // The projections must agree: every ADMX policy element names a key the
  // Linux JSON carries (and vice versa) — a template drift fails CI.
  const admxNames = new Set(
    [...admx.matchAll(/<policy class="both" name="([^"]+)"/g)].map((m) => m[1] ?? '')
  )
  let linuxKeys: string[] = []
  try {
    linuxKeys = Object.keys(JSON.parse(linuxJson) as Record<string, unknown>)
  } catch {
    // The JSON-validity violation already covers this branch.
  }
  for (const name of admxNames) {
    if (!linuxKeys.includes(name))
      violations.push('drift: admx policy ' + JSON.stringify(name) + ' missing from linuxJson')
  }
  for (const key of linuxKeys) {
    if (!admxNames.has(key))
      violations.push('drift: linuxJson key ' + JSON.stringify(key) + ' missing from admx')
  }

  if (!adml.includes('<policyDefinitionResources'))
    violations.push('adml: missing policyDefinitionResources root')
  if (!balanced(adml, '<stringTable>', '</stringTable>'))
    violations.push('adml: unbalanced stringTable')

  if (!plist.includes('<plist version="1.0">')) violations.push('plist: missing plist root')
  if (!balanced(plist, '<dict>', '</dict>')) violations.push('plist: unbalanced dict')
  if (!plist.includes('<!DOCTYPE plist')) violations.push('plist: missing DOCTYPE')

  let json: unknown
  try {
    json = JSON.parse(linuxJson)
  } catch {
    violations.push('linuxJson: not valid JSON')
  }
  if (
    !violations.some((v) => v.startsWith('linuxJson')) &&
    (typeof json !== 'object' || json === null || Array.isArray(json))
  ) {
    violations.push('linuxJson: must be a JSON object')
  }

  return violations.length === 0 ? { ok: true, violations: [] } : { ok: false, violations }
}

// ---------------------------------------------------------------------------
// "Audit log export for compliance."
// ---------------------------------------------------------------------------

/** The compliance archive wrapping the hash-chained JSONL log. */
export interface AuditArchive {
  readonly schema: 'vexel.audit-archive/v1'
  readonly scope: string
  readonly exportedAt: string
  readonly entryCount: number
  /** The last entry's chain hash (null for an empty log). */
  readonly chainHead: string | null
  /** The serializeAuditJsonl export (oldest first, trailing newline). */
  readonly jsonl: string
}

/**
 * Export the audit log as a compliance archive. The chain MUST be
 * connected (each entry's prev equals the previous entry's hash) — a
 * broken chain refuses rather than exporting a tampered log.
 */
export function exportAuditArchive(
  entries: readonly AuditEntry[],
  meta: { readonly scope: string; readonly exportedAt: number | string }
): AuditArchive {
  let prev: string | null = null
  for (const entry of entries) {
    if (prev !== null && entry.prev !== prev) {
      throw new Error(
        'audit chain broken at seq ' + String(entry.seq) + ': prev does not link the previous hash'
      )
    }
    prev = entry.hash
  }
  const exportedAt =
    typeof meta.exportedAt === 'number' ? new Date(meta.exportedAt).toISOString() : meta.exportedAt
  return {
    schema: 'vexel.audit-archive/v1',
    scope: meta.scope,
    exportedAt,
    entryCount: entries.length,
    chainHead: entries.length === 0 ? null : (entries[entries.length - 1]?.hash ?? null),
    jsonl: serializeAuditJsonl(entries),
  }
}
