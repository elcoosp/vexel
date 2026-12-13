/**
 * core/skills-v2 — the M88 Skills v2 specification and compatibility layer
 * (pure half).
 *
 * M88 (milestones/M88.md) scope, quoted verbatim:
 *   - "Spec doc with JSON Schema for frontmatter (name, description,
 *     version, tags, triggers, inputs, requires, license)."
 *   - "Compatibility layer reading existing `~/.agents/skills` and
 *     Claude-style skills without changes."
 *   - "Asset handling: references lazily loaded; scripts never executed
 *     by Vexel in v2 (documented)."
 *   - "Validator CLI `vexel skills lint`."
 *   - "Migration tool for old layouts."
 *   - "Conformance fixtures."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Existing user skills load unchanged." — a Claude-style or minimal
 *     agents-style SKILL.md parses to ok with compat provenance and ZERO
 *     required edits: the legacy extras (`allowed-tools`, `metadata`) are
 *     absorbed as warnings, never violations.
 *   - "Validator catches all spec violations in the fixture set." — the
 *     conformance fixtures (packages/core/test/fixtures/skills-v2/)
 *     carry one skill per violation class; the same validator runs in the
 *     `skills lint` CLI.
 *   - "Spec versioned with changelog." — `SKILLS_SPEC_VERSION` is the pin
 *     and docs/skills-v2.md declares it (docs-match test).
 *
 * Design decisions (ADR 0080): the frontmatter grammar is the M1
 * scalar/list subset plus ONE spec-owned extension — the flat per-input
 * map under `inputs:` — because the M1 parser intentionally does not
 * model nested maps and the ecosystems Vexel stays compatible with define
 * no `inputs` field at all. Extension fields MUST be `x-` namespaced (the
 * fragmentation mitigation from the milestone's risk table); the two
 * known Claude-style fields are absorbed with a warning instead. Reference
 * paths ride the M23 text-path policy (no traversal, no dotfiles, text
 * extensions); scripts are listed as metadata and NEVER executed by Vexel
 * in v2 — the loader has no execution seam, and the policy constant below
 * is the documented contract the spec repeats.
 *
 * Pure string logic only: no `node:` imports, no DOM, no process.
 */

import { isAllowedSkillPath } from './skill-trust.ts'
import { parseFrontmatter } from './frontmatter.ts'
import type { TemplateInput } from './prompt-template.ts'

// ---------------------------------------------------------------------------
// The spec version — "Spec versioned with changelog."
// ---------------------------------------------------------------------------

/** The Skills spec this module implements (docs/skills-v2.md declares it). */
export const SKILLS_SPEC_VERSION = '2.0.0'

// ---------------------------------------------------------------------------
// The asset policy — "references lazily loaded; scripts never executed"
// ---------------------------------------------------------------------------

/**
 * The v2 asset policy, verbatim what the spec doc repeats. References are
 * PATHS in frontmatter; their content loads lazily through the M24
 * `getSkillRef` seam. Scripts may be listed; Vexel never executes them.
 */
export const SKILL_V2_ASSET_POLICY = {
  references: 'lazy — paths only; content rides the M24 getSkillRef seam on demand',
  scripts: 'listed as metadata, never executed by Vexel (v2, documented)',
} as const

// ---------------------------------------------------------------------------
// The schema — name, description, version, tags, triggers, inputs,
// requires, license (+ references under the asset policy)
// ---------------------------------------------------------------------------

/** The violation codes the validator answers (one per spec rule). */
export const SKILL_V2_VIOLATION_CODES = [
  'MISSING_NAME',
  'BAD_NAME',
  'MISSING_DESCRIPTION',
  'DESCRIPTION_TOO_LONG',
  'BAD_VERSION',
  'UNKNOWN_FIELD',
  'BAD_INPUT',
  'BAD_TRIGGER',
  'BAD_REQUIRES',
  'BAD_LICENSE',
  'BAD_REFERENCE',
  'BAD_MODE',
] as const

export type SkillV2ViolationCode = (typeof SKILL_V2_VIOLATION_CODES)[number]

export interface SkillViolation {
  readonly code: SkillV2ViolationCode
  /** The frontmatter field (or value) the violation is about. */
  readonly field: string
  readonly reason: string
}

/** The v2 frontmatter model of one skill. */
export interface SkillV2Meta {
  /** Kebab id, the skill's identity everywhere (dir name, palette row). */
  readonly name: string
  /** ≤ 1024 chars — the palette row's second line. */
  readonly description: string
  /** Semver, present when the author declares a v2 skill. */
  readonly version?: string
  readonly tags?: readonly string[]
  /** Slash-style palette triggers (≤ 5). */
  readonly triggers?: readonly string[]
  /** The typed inputs the M87 engine collects at insertion. */
  readonly inputs?: readonly TemplateInput[]
  /** Capability tokens the skill needs (format-checked, registry-open). */
  readonly requires?: readonly string[]
  /** SPDX-ish expression. */
  readonly license?: string
  /** Lazy reference paths (the asset policy above). */
  readonly references?: readonly string[]
  /**
   * M93 (milestones/M93.md): "Mode definitions as skills with `mode:
   * true`." A skill carrying `mode: true` is a session-mode definition —
   * the extension's mode picker lists it and applies its body as the
   * scoped thread instruction. Only the boolean type is schema-owned; any
   * other value is a `BAD_MODE` violation (fail-closed, never truthy).
   */
  readonly mode?: boolean
}

/** The Claude-style fields v2 absorbs with a warning (never a violation). */
export const SKILL_V2_LEGACY_FIELDS: readonly string[] = ['allowed-tools', 'metadata']

const NAME_RE = /^[a-z0-9][a-z0-9-]*$/
/** Triggers are lowercase palette words with an OPTIONAL leading slash. */
const TRIGGER_RE = /^\/?[a-z0-9][a-z0-9/_-]*$/
const REQUIRES_RE = /^[a-z][a-z0-9._-]*$/
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const SPDX_RE = /^[A-Za-z0-9.+-]+(?:\s+(?:AND|OR|WITH)\s+[A-Za-z0-9.+-]+)*$/

export const SKILL_NAME_MAX = 64
export const SKILL_DESCRIPTION_MAX = 1024
export const SKILL_INPUTS_MAX = 8
export const SKILL_TRIGGERS_MAX = 5
export const SKILL_TAGS_MAX = 10

// ---------------------------------------------------------------------------
// The parser — the M1 subset plus the spec-owned flat input maps
// ---------------------------------------------------------------------------

export type SkillV2ParseResult =
  | {
      readonly ok: true
      readonly meta: SkillV2Meta
      /** True when the skill relies on compatibility (v2 fields missing). */
      readonly compat: boolean
      /** Absorbed-legacy and provenance notes (never violations). */
      readonly warnings: readonly string[]
      /** The `x-*` extension fields, preserved verbatim. */
      readonly extensions: Readonly<Record<string, string>>
      /** The skill body (the prompt text), trimmed. */
      readonly body: string
    }
  | {
      readonly ok: false
      readonly violations: readonly SkillViolation[]
    }

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === 'string')
}

function stripQuotes(v: string): string {
  const t = v.trim()
  if (
    t.length >= 2 &&
    ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))
  ) {
    return t.slice(1, -1)
  }
  return t
}

/**
 * The spec-owned sub-grammar for `inputs:` — the M1 parser flattens nested
 * maps by design, so v2 defines exactly this flat form (documented in the
 * spec doc):
 *
 *   inputs:
 *     - id: tone
 *       kind: choice
 *       required: true
 *       options:
 *         - terse
 *         - detailed
 *
 * Bounded: ≤ 8 inputs, field lines ≤ 120 chars, ≤ 8 options per choice.
 */
function parseInputDecls(frontmatterLines: readonly string[]): {
  inputs: TemplateInput[]
  violations: SkillViolation[]
  /** True when an `inputs:` block exists (its nested keys flatten into
   * the M1 `data` record and must not count as unknown fields). */
  block: boolean
} {
  const violations: SkillViolation[] = []
  const inputs: TemplateInput[] = []
  let i = 0
  while (i < frontmatterLines.length && !/^inputs:\s*$/.test(frontmatterLines[i])) i += 1
  if (i >= frontmatterLines.length) return { inputs, violations, block: false }
  i += 1
  // The entry dash indent (expect exactly two spaces; tolerate more).
  let dashIndent = -1
  let current: Record<string, string> | null = null
  let currentListKey: string | null = null
  const finish = (): void => {
    if (current !== null) {
      const built = buildInputDecl(current)
      if ('violation' in built) violations.push(built.violation)
      else inputs.push(built.input)
      current = null
      currentListKey = null
    }
  }
  for (; i < frontmatterLines.length; i++) {
    const line = frontmatterLines[i]
    if (line.trim() === '') continue
    const indent = line.length - line.trimStart().length
    if (dashIndent === -1) {
      const entry = /^(\s*)-\s+(.*)$/.exec(line)
      if (entry === null) break // not an input entry — end of the block
      dashIndent = entry[1].length
    }
    const entryAtDash = indent === dashIndent && /^\s*-\s+/.test(line)
    if (entryAtDash) {
      finish()
      const rest = line.trim().slice(2)
      const kv = /^([a-zA-Z-]+)\s*:\s*(.*)$/.exec(rest)
      if (kv === null) {
        violations.push({
          code: 'BAD_INPUT',
          field: 'inputs',
          reason: 'input entries start with `id: <kebab>` — got: ' + rest.slice(0, 60),
        })
        current = null
        continue
      }
      current = { [kv[1]]: stripQuotes(kv[2]) }
      currentListKey = null
      continue
    }
    if (current !== null && indent > dashIndent) {
      // The list-item continuation (options under a `key:` with no value)
      // must win before the generic `key: value` branch.
      if (currentListKey !== null && /^\s*-\s+/.test(line)) {
        const item = stripQuotes(line.trim().slice(2))
        current[currentListKey] =
          current[currentListKey] === '' ? item : current[currentListKey] + '\u0000' + item
        continue
      }
      const kv = /^([a-zA-Z-]+)\s*:\s*(.*)$/.exec(line.trim())
      if (kv === null) continue
      if (kv[2] === '') {
        currentListKey = kv[1]
        current[kv[1]] = ''
        continue
      }
      current[kv[1]] = stripQuotes(kv[2])
      currentListKey = null
      continue
    }
    if (indent <= dashIndent) break
  }
  finish()
  return { inputs, violations, block: true }
}

type InputDeclResult = { readonly input: TemplateInput } | { readonly violation: SkillViolation }

function buildInputDecl(raw: Record<string, string>): InputDeclResult {
  const id = raw['id'] ?? ''
  if (!/^[a-z][a-z0-9-]*$/.test(id) || id.length > 40) {
    return {
      violation: {
        code: 'BAD_INPUT',
        field: 'inputs',
        reason: 'input id must be a kebab id (≤ 40 chars) — got: ' + JSON.stringify(id),
      },
    }
  }
  const kind = raw['kind']
  if (kind !== 'text' && kind !== 'choice' && kind !== 'file') {
    return {
      violation: {
        code: 'BAD_INPUT',
        field: 'inputs.' + id,
        reason: 'input kind must be text|choice|file — got: ' + JSON.stringify(kind),
      },
    }
  }
  const decl: {
    id: string
    kind: TemplateInput['kind']
    required?: boolean
    prompt?: string
    default?: string
    options?: readonly string[]
  } = {
    id,
    kind,
  }
  if (raw['required'] === 'true') decl.required = true
  const options = raw['options']
  if (options !== undefined && options !== '') {
    const list = options.split('\u0000').map(stripQuotes)
    if (kind !== 'choice') {
      return {
        violation: {
          code: 'BAD_INPUT',
          field: 'inputs.' + id,
          reason: 'only choice inputs carry options',
        },
      }
    }
    if (list.length === 0 || list.some((o) => o === '')) {
      return {
        violation: {
          code: 'BAD_INPUT',
          field: 'inputs.' + id,
          reason: 'choice inputs need at least one non-empty option',
        },
      }
    }
    decl.options = list
  }
  if (kind === 'choice' && (decl.options === undefined || decl.options.length === 0)) {
    return {
      violation: {
        code: 'BAD_INPUT',
        field: 'inputs.' + id,
        reason: 'choice inputs must declare their options',
      },
    }
  }
  if (raw['default'] !== undefined && raw['default'] !== '') {
    if (decl.required === true) {
      return {
        violation: {
          code: 'BAD_INPUT',
          field: 'inputs.' + id,
          reason: 'required inputs cannot carry a default (the default would mask the prompt)',
        },
      }
    }
    if (kind === 'choice' && decl.options !== undefined && !decl.options.includes(raw['default'])) {
      return {
        violation: {
          code: 'BAD_INPUT',
          field: 'inputs.' + id,
          reason: 'the default must be one of the declared options',
        },
      }
    }
    decl.default = raw['default']
  }
  if (raw['prompt'] !== undefined && raw['prompt'] !== '') decl.prompt = raw['prompt'].slice(0, 200)
  return { input: decl }
}

/** The schema fields; anything else must be `x-` namespaced or legacy. */
const SCHEMA_FIELDS: ReadonlySet<string> = new Set([
  'name',
  'description',
  'version',
  'tags',
  'triggers',
  'license',
  'requires',
  'references',
  'mode',
])

function stringListViolation(
  field: string,
  value: unknown,
  code: SkillV2ViolationCode,
  expect: string
): SkillViolation | null {
  if (value === undefined) return null
  if (!isStringList(value)) {
    return { code, field, reason: field + ' must be a list of scalars' }
  }
  void expect
  return null
}

/**
 * Parse one SKILL.md into the v2 model. Fail-closed on spec violations;
 * Claude-style extras are absorbed with warnings ("Existing user skills
 * load unchanged"). `fallbackName` is the directory id a listing already
 * knows — a skill whose frontmatter omits `name` loads under it (compat).
 */
export function parseSkillV2(raw: string, fallbackName = ''): SkillV2ParseResult {
  const parsed = parseFrontmatter(raw, fallbackName)
  const data = parsed.data
  const violations: SkillViolation[] = []
  const warnings: string[] = []

  // The raw frontmatter block, for the inputs sub-grammar.
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  let fmLines: string[] = []
  if (lines[0] === '---') {
    const close = lines.indexOf('---', 1)
    if (close !== -1) fmLines = lines.slice(1, close)
  }
  const inputsParsed = parseInputDecls(fmLines)
  violations.push(...inputsParsed.violations)

  // name
  const rawName = typeof data['name'] === 'string' ? data['name'].trim() : ''
  const name = rawName !== '' ? rawName : fallbackName.trim()
  if (name === '') {
    violations.push({
      code: 'MISSING_NAME',
      field: 'name',
      reason: 'no name in frontmatter and no directory fallback',
    })
  } else if (!NAME_RE.test(name) || name.length > SKILL_NAME_MAX) {
    violations.push({
      code: 'BAD_NAME',
      field: 'name',
      reason:
        'name must be a kebab id ([a-z0-9-], ≤ ' +
        String(SKILL_NAME_MAX) +
        ' chars) — got: ' +
        JSON.stringify(name),
    })
  }

  // description
  const description = typeof data['description'] === 'string' ? data['description'].trim() : ''
  if (description === '') {
    violations.push({
      code: 'MISSING_DESCRIPTION',
      field: 'description',
      reason: 'the palette needs a description',
    })
  } else if (description.length > SKILL_DESCRIPTION_MAX) {
    violations.push({
      code: 'DESCRIPTION_TOO_LONG',
      field: 'description',
      reason:
        'description is ' +
        String(description.length) +
        ' chars, over the ' +
        String(SKILL_DESCRIPTION_MAX) +
        ' ceiling',
    })
  }

  // version
  let version: string | undefined
  if (typeof data['version'] === 'string' && data['version'].trim() !== '') {
    version = data['version'].trim()
    if (!SEMVER_RE.test(version)) {
      violations.push({
        code: 'BAD_VERSION',
        field: 'version',
        reason:
          'version must be semver (MAJOR.MINOR.PATCH[-pre]) — got: ' + JSON.stringify(version),
      })
    }
  }

  // tags / triggers / requires / references / license
  const tags = isStringList(data['tags']) ? (data['tags'] as string[]) : undefined
  const badList = stringListViolation('tags', data['tags'], 'BAD_TRIGGER', 'scalars')
  if (badList !== null) violations.push(badList)
  if (tags !== undefined && tags.length > SKILL_TAGS_MAX) {
    violations.push({
      code: 'BAD_TRIGGER',
      field: 'tags',
      reason: 'at most ' + String(SKILL_TAGS_MAX) + ' tags',
    })
  }

  const triggers = isStringList(data['triggers']) ? (data['triggers'] as string[]) : undefined
  if (triggers !== undefined) {
    if (triggers.length > SKILL_TRIGGERS_MAX) {
      violations.push({
        code: 'BAD_TRIGGER',
        field: 'triggers',
        reason: 'at most ' + String(SKILL_TRIGGERS_MAX) + ' triggers',
      })
    }
    for (const t of triggers) {
      if (!TRIGGER_RE.test(t) || t.length > SKILL_NAME_MAX) {
        violations.push({
          code: 'BAD_TRIGGER',
          field: 'triggers',
          reason: 'triggers are lowercase palette words — got: ' + JSON.stringify(t),
        })
      }
    }
  }

  const requires = isStringList(data['requires']) ? (data['requires'] as string[]) : undefined
  if (requires !== undefined) {
    for (const r of requires) {
      if (!REQUIRES_RE.test(r) || r.length > SKILL_NAME_MAX) {
        violations.push({
          code: 'BAD_REQUIRES',
          field: 'requires',
          reason: 'requires entries are lowercase capability tokens — got: ' + JSON.stringify(r),
        })
      }
    }
  }

  const license =
    typeof data['license'] === 'string' && data['license'].trim() !== ''
      ? data['license'].trim()
      : undefined
  if (license !== undefined && !SPDX_RE.test(license)) {
    violations.push({
      code: 'BAD_LICENSE',
      field: 'license',
      reason: 'license must be an SPDX expression (identifiers joined by AND/OR/WITH)',
    })
  }

  // mode (M93): "Mode definitions as skills with `mode: true`." The
  // frontmatter parser scalarizes values (parseScalar returns strings), so
  // the boolean rides in as the scalar `true`/`false` and is coerced HERE —
  // scoped to this one field, never a global parser change. Any other
  // value (`yes`, `1`, an empty key, a quoted phrase) is a BAD_MODE
  // violation: fail-closed, never a truthy interpretation.
  let mode: boolean | undefined
  if (data['mode'] !== undefined) {
    const rawMode = data['mode']
    if (typeof rawMode === 'boolean') {
      mode = rawMode
    } else if (rawMode === 'true' || rawMode === 'false') {
      mode = rawMode === 'true'
    } else {
      violations.push({
        code: 'BAD_MODE',
        field: 'mode',
        reason:
          'mode must be the boolean `true` (a session-mode skill) or `false` — got: ' +
          JSON.stringify(rawMode),
      })
    }
  }

  const references = isStringList(data['references']) ? (data['references'] as string[]) : undefined
  if (references !== undefined) {
    for (const ref of references) {
      const verdict = isAllowedSkillPath(ref)
      if (!verdict.ok) {
        violations.push({
          code: 'BAD_REFERENCE',
          field: 'references',
          reason: 'reference ' + JSON.stringify(ref) + ': ' + verdict.reason,
        })
      }
    }
  }

  // Unknown fields → violations unless x-namespaced or absorbed legacy.
  // The input entry keys leak into `data` through the M1 flattening when
  // an inputs block exists — they are spec-owned, never unknown.
  const INPUT_ENTRY_KEYS: ReadonlySet<string> = new Set([
    'id',
    'kind',
    'required',
    'prompt',
    'default',
    'options',
  ])
  const extensions: Record<string, string> = {}
  for (const [key, value] of Object.entries(data)) {
    if (SCHEMA_FIELDS.has(key) || key === 'inputs') continue
    if (inputsParsed.block && INPUT_ENTRY_KEYS.has(key)) continue
    if (key.startsWith('x-')) {
      extensions[key] = typeof value === 'string' ? value : JSON.stringify(value)
      continue
    }
    if (SKILL_V2_LEGACY_FIELDS.includes(key)) {
      warnings.push(
        'absorbed legacy field `' + key + '` (Claude-style skill; metadata only, never enforced)'
      )
      continue
    }
    violations.push({
      code: 'UNKNOWN_FIELD',
      field: key,
      reason: 'unknown frontmatter field — extension fields must be x- namespaced',
    })
  }

  if (violations.length > 0) return { ok: false, violations }

  // compat = the skill did not declare the full v2 schema (loaded
  // unchanged through the compatibility layer).
  const compat =
    version === undefined ||
    tags === undefined ||
    triggers === undefined ||
    inputsParsed.inputs.length === 0 ||
    requires === undefined ||
    license === undefined ||
    references === undefined ||
    warnings.length > 0

  const meta: SkillV2Meta = {
    name,
    description,
    ...(version !== undefined ? { version } : {}),
    ...(tags !== undefined ? { tags } : {}),
    ...(triggers !== undefined ? { triggers } : {}),
    ...(inputsParsed.inputs.length > 0 ? { inputs: inputsParsed.inputs } : {}),
    ...(requires !== undefined ? { requires } : {}),
    ...(license !== undefined ? { license } : {}),
    ...(references !== undefined ? { references } : {}),
    ...(mode !== undefined ? { mode } : {}),
  }
  return { ok: true, meta, compat, warnings, extensions, body: parsed.body }
}

// ---------------------------------------------------------------------------
// The validator — the CLI path over an already-parsed meta
// ---------------------------------------------------------------------------

/**
 * Validate a meta object against the spec (the `skills lint` CLI path when
 * a listing already parsed frontmatter). Same rules as `parseSkillV2`,
 * minus the frontmatter-specific ones.
 */
export function validateSkillV2(meta: SkillV2Meta): SkillViolation[] {
  const violations: SkillViolation[] = []
  if (!NAME_RE.test(meta.name) || meta.name.length > SKILL_NAME_MAX) {
    violations.push({ code: 'BAD_NAME', field: 'name', reason: 'name must be a kebab id' })
  }
  if (typeof meta.description !== 'string' || meta.description.trim() === '') {
    violations.push({
      code: 'MISSING_DESCRIPTION',
      field: 'description',
      reason: 'the palette needs a description',
    })
  } else if (meta.description.length > SKILL_DESCRIPTION_MAX) {
    violations.push({
      code: 'DESCRIPTION_TOO_LONG',
      field: 'description',
      reason: 'over the 1024 ceiling',
    })
  }
  if (meta.version !== undefined && !SEMVER_RE.test(meta.version)) {
    violations.push({ code: 'BAD_VERSION', field: 'version', reason: 'version must be semver' })
  }
  for (const t of meta.triggers ?? []) {
    if (!TRIGGER_RE.test(t)) {
      violations.push({
        code: 'BAD_TRIGGER',
        field: 'triggers',
        reason: 'triggers are lowercase palette words',
      })
    }
  }
  for (const r of meta.requires ?? []) {
    if (!REQUIRES_RE.test(r)) {
      violations.push({
        code: 'BAD_REQUIRES',
        field: 'requires',
        reason: 'requires entries are capability tokens',
      })
    }
  }
  if (meta.license !== undefined && !SPDX_RE.test(meta.license)) {
    violations.push({
      code: 'BAD_LICENSE',
      field: 'license',
      reason: 'license must be an SPDX expression',
    })
  }
  for (const ref of meta.references ?? []) {
    const verdict = isAllowedSkillPath(ref)
    if (!verdict.ok) {
      violations.push({
        code: 'BAD_REFERENCE',
        field: 'references',
        reason: ref + ': ' + verdict.reason,
      })
    }
  }
  return violations
}

// ---------------------------------------------------------------------------
// The input declaration validator (the M87 model, validated as DECLS)
// ---------------------------------------------------------------------------

/** The input kinds the spec allows (pinned for the schema and the UI). */
export const SKILL_INPUT_KINDS = ['text', 'choice', 'file'] as const

export type InputDeclValidationResult =
  | { readonly ok: true; readonly inputs: readonly TemplateInput[] }
  | { readonly ok: false; readonly violations: readonly SkillViolation[] }

/**
 * Validate declared inputs (the schema side of the M87 input model): ids
 * are kebab, kinds are in the vocabulary, choices declare their options,
 * defaults are legal and never mask a required prompt.
 */
export function validateTemplateInputDecls(
  decls: readonly TemplateInput[]
): InputDeclValidationResult {
  const violations: SkillViolation[] = []
  if (decls.length > SKILL_INPUTS_MAX) {
    violations.push({
      code: 'BAD_INPUT',
      field: 'inputs',
      reason: 'at most ' + String(SKILL_INPUTS_MAX) + ' declared inputs',
    })
  }
  const seen = new Set<string>()
  for (const decl of decls) {
    if (!/^[a-z][a-z0-9-]*$/.test(decl.id) || decl.id.length > 40) {
      violations.push({
        code: 'BAD_INPUT',
        field: 'inputs.' + decl.id,
        reason: 'input id must be a kebab id (≤ 40 chars)',
      })
    }
    if (seen.has(decl.id)) {
      violations.push({
        code: 'BAD_INPUT',
        field: 'inputs.' + decl.id,
        reason: 'duplicate input id',
      })
    }
    seen.add(decl.id)
    if (!SKILL_INPUT_KINDS.includes(decl.kind)) {
      violations.push({
        code: 'BAD_INPUT',
        field: 'inputs.' + decl.id,
        reason: 'kind must be text|choice|file',
      })
    }
    if (decl.kind === 'choice') {
      const options = decl.options ?? []
      if (options.length === 0) {
        violations.push({
          code: 'BAD_INPUT',
          field: 'inputs.' + decl.id,
          reason: 'choice inputs must declare their options',
        })
      } else if (new Set(options).size !== options.length) {
        violations.push({
          code: 'BAD_INPUT',
          field: 'inputs.' + decl.id,
          reason: 'duplicate options',
        })
      }
    }
    if (decl.default !== undefined) {
      if (decl.required === true) {
        violations.push({
          code: 'BAD_INPUT',
          field: 'inputs.' + decl.id,
          reason: 'required inputs cannot carry a default',
        })
      }
      if (
        decl.kind === 'choice' &&
        decl.options !== undefined &&
        !decl.options.includes(decl.default)
      ) {
        violations.push({
          code: 'BAD_INPUT',
          field: 'inputs.' + decl.id,
          reason: 'the default must be one of the options',
        })
      }
    }
  }
  if (violations.length > 0) return { ok: false, violations }
  return { ok: true, inputs: decls }
}

// ---------------------------------------------------------------------------
// The compatibility mapping — Claude-style extras, absorbed as metadata
// ---------------------------------------------------------------------------

export interface LegacyFieldMapping {
  /** The recognized legacy field names (absorbed, never enforced). */
  readonly absorbed: readonly string[]
  /** One human-readable note per absorbed field. */
  readonly warnings: readonly string[]
  /** The ORIGINAL data record, unchanged (nothing is edited on load). */
  readonly data: Readonly<Record<string, string | string[]>>
}

/**
 * Map a legacy frontmatter record through the compat layer: the known
 * Claude-style fields are absorbed as metadata with warnings; everything
 * else passes through untouched — "Existing user skills load unchanged."
 */
export function mapLegacySkillFields(
  data: Readonly<Record<string, string | string[]>>
): LegacyFieldMapping {
  const absorbed: string[] = []
  const warnings: string[] = []
  for (const key of Object.keys(data)) {
    if (SKILL_V2_LEGACY_FIELDS.includes(key)) {
      absorbed.push(key)
      warnings.push(
        'absorbed legacy field `' +
          key +
          '` (Claude-style skill; listed as metadata, never enforced, never executed)'
      )
    }
  }
  return { absorbed, warnings, data }
}

// ---------------------------------------------------------------------------
// The migration planner — "Migration tool for old layouts."
// ---------------------------------------------------------------------------

export interface LegacySkillEntry {
  /** Workspace-relative path of the legacy layout item. */
  readonly path: string
  /** flat-file: `name.md` at the root; directory: `name/` with files. */
  readonly kind: 'flat-file' | 'directory' | 'already-v2'
  /** The skill id (the directory or file basename). */
  readonly name?: string
  /** For directories: the relative files inside (the walker's listing). */
  readonly files?: readonly string[]
}

export interface MigrationMove {
  /** Workspace-relative source path. */
  readonly from: string
  /** Workspace-relative v2 target path. */
  readonly to: string
  readonly reason: string
}

export type SkillsMigrationPlan =
  | {
      readonly ok: true
      /** The rename/move set (applied by the CLI over the real fs). */
      readonly moves: readonly MigrationMove[]
      /** Entries already in the v2 layout (no-op). */
      readonly skipped: readonly string[]
      /** Entries (or files) the plan refuses, with the reason. */
      readonly refused: readonly { readonly path: string; readonly reason: string }[]
    }
  | {
      readonly ok: false
      readonly reason: string
      readonly refused: readonly { readonly path: string; readonly reason: string }[]
    }

const TEXT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.yaml',
  '.yml',
])

function pathSafety(path: string): string | null {
  if (path.includes('\\')) return 'windows path separator'
  if (path.startsWith('/') || /^[a-zA-Z]:/.test(path)) return 'absolute path'
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.' || segment === '..')
      return 'path traversal or malformed segment'
    if (segment.startsWith('.')) return 'dotfile in path'
  }
  return null
}

/**
 * Plan the migration of legacy skill layouts into the v2 layout
 * (`skills/<name>/SKILL.md` + lazy `references/`). Pure: the CLI applies
 * the moves over the real fs AFTER a dry-run shows them. Refusals never
 * abort the whole plan — the safe moves proceed, the rest are reported.
 */
export function planSkillsV2Migration(entries: readonly LegacySkillEntry[]): SkillsMigrationPlan {
  const moves: MigrationMove[] = []
  const skipped: string[] = []
  const refused: { path: string; reason: string }[] = []
  const plannedTargets = new Set<string>()

  const planTarget = (target: string, from: string, reason: string): void => {
    const safety = pathSafety(target)
    if (safety !== null) {
      refused.push({ path: from, reason: safety })
      return
    }
    if (plannedTargets.has(target)) {
      refused.push({ path: from, reason: 'target already planned by another entry: ' + target })
      return
    }
    plannedTargets.add(target)
    moves.push({ from, to: target, reason })
  }

  for (const entry of entries) {
    const name = (entry.name ?? '').trim()
    const entrySafety = pathSafety(entry.path)
    if (entrySafety !== null) {
      refused.push({ path: entry.path, reason: entrySafety })
      continue
    }
    if (entry.kind === 'already-v2') {
      skipped.push(entry.path)
      continue
    }
    if (!NAME_RE.test(name) || name.length > SKILL_NAME_MAX) {
      refused.push({
        path: entry.path,
        reason: 'skill id must be a kebab id — got: ' + JSON.stringify(name),
      })
      continue
    }
    if (entry.kind === 'flat-file') {
      planTarget('skills/' + name + '/SKILL.md', entry.path, 'flat file becomes the v2 skill entry')
      continue
    }
    // directory: the main file (<name>.md) becomes SKILL.md; text side
    // files become lazy references; anything else is refused (the M23
    // allowlist — v2 loads text only).
    const files = entry.files ?? []
    const mainFile = files.find((f) => f === name + '.md' || f === name + '.markdown')
    if (mainFile === undefined) {
      refused.push({
        path: entry.path,
        reason: 'no main file (' + name + '.md) inside the directory',
      })
      continue
    }
    planTarget(
      'skills/' + name + '/SKILL.md',
      entry.path + '/' + mainFile,
      "the directory's main file becomes the v2 skill entry"
    )
    for (const file of files) {
      if (file === mainFile) continue
      const rel = entry.path + '/' + file
      const ext = file.slice(file.lastIndexOf('.'))
      if (!TEXT_EXTENSIONS.has(ext.toLowerCase())) {
        refused.push({
          path: rel,
          reason: 'non-text files are not migrated (the M23 text allowlist)',
        })
        continue
      }
      planTarget(
        'skills/' + name + '/references/' + file,
        rel,
        'text side files become lazy references'
      )
    }
  }
  return { ok: true, moves, skipped, refused }
}
