/**
 * core/skill-editor — the M89 skill editor model (pure half).
 *
 * M89 (milestones/M89.md) scope, quoted verbatim:
 *   - "Editor page (options) with Markdown editing, schema-aware
 *     frontmatter form and variables palette."
 *   - "Live preview with sample inputs and token meter."
 *   - "Lint feedback inline."
 *   - "Save to workspace `.vexel/skills` or user dir via companion."
 *   - "Test-run inserts rendered text into the composer."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "A new skill can be created, linted and test-run in < 2 min." — the
 *     structural pin: ONE chain (draftFromForm → assembleSkillMarkdown →
 *     parseSkillEditorDraft → planSkillPreview) carries a new author from
 *     an empty form to a rendered, token-counted payload. The extension
 *     surface (features/skill-editor.ts) and the companion `skills save`
 *     command ride exactly these functions.
 *   - "Invalid skills cannot be saved without override." — planSkillSave
 *     refuses with the violation codes unless `force` is set; the
 *     path-safety refusal is NOT overridable (a draft whose name is not a
 *     kebab id has no safe directory, forced or not).
 *   - "Keyboard accessible editor." — pinned by the DOM test
 *     (packages/extension/test/dom/skill-editor.dom.test.ts).
 *
 * Design decisions (ADR 0081): the editor never grows a second opinion
 * about what is valid — lint feedback, the preview gate and the save gate
 * all read the SAME parseSkillV2 result the conformance fixtures pin and
 * the `skills lint` CLI reports, so the editor, the CLI and the palette
 * cannot disagree. The form edits the scalar/list frontmatter fields; the
 * structured `inputs` rows ride the M87 declared-input model verbatim
 * (round-tripped through assemble/parse, never re-modeled) — the
 * milestone's "plain textarea first, enhancement later" mitigation. The
 * preview is the M87 engine over the draft body with sample values; the
 * token meter is the M42 estimate previewTemplate already returns, so
 * "Preview equals inserted text" is structural (one rendering, byte
 * identical, dispatched by the M87 seam on test-run).
 *
 * Pure string logic only: no `node:` imports, no DOM, no process.
 */

import { isAllowedSkillPath } from './skill-trust.ts'
import { parseFrontmatter } from './frontmatter.ts'
import {
  SKILL_DESCRIPTION_MAX,
  SKILL_NAME_MAX,
  parseSkillV2,
  type SkillV2Meta,
  type SkillViolation,
} from './skills-v2.ts'
import {
  BUILT_IN_VARIABLES,
  previewTemplate,
  validateTemplateInputs,
  type TemplateInput,
} from './prompt-template.ts'

// ---------------------------------------------------------------------------
// The schema-aware frontmatter form — "schema-aware frontmatter form"
// ---------------------------------------------------------------------------

/** The scalar/list fields the editor form renders (the spec's schema). */
export interface SkillEditorFieldSpec {
  readonly id:
    | 'name'
    | 'description'
    | 'version'
    | 'tags'
    | 'triggers'
    | 'requires'
    | 'license'
    | 'references'
  /** `text` is one input; `list` is a comma-separated input. */
  readonly kind: 'text' | 'list'
  readonly required: boolean
  /** The spec ceiling (characters) where the schema sets one. */
  readonly maxLength?: number
  /** The schema rule the form shows as the input hint. */
  readonly pattern?: string
  readonly hint: string
}

/**
 * The schema the form renders, in assembly order. The structured `inputs`
 * rows are deliberately absent: they ride the M87 declared-input model
 * verbatim (round-tripped, not re-modeled).
 */
export const SKILL_EDITOR_FIELDS: readonly SkillEditorFieldSpec[] = [
  {
    id: 'name',
    kind: 'text',
    required: true,
    maxLength: SKILL_NAME_MAX,
    pattern: '^[a-z0-9][a-z0-9-]*$',
    hint: 'Kebab id ([a-z0-9-]) — the skill identity everywhere.',
  },
  {
    id: 'description',
    kind: 'text',
    required: true,
    maxLength: SKILL_DESCRIPTION_MAX,
    hint: 'One line the palette shows under the name.',
  },
  {
    id: 'version',
    kind: 'text',
    required: false,
    pattern: 'MAJOR.MINOR.PATCH[-pre]',
    hint: 'Semver, optional.',
  },
  { id: 'tags', kind: 'list', required: false, hint: 'Comma-separated tags (≤ 10).' },
  {
    id: 'triggers',
    kind: 'list',
    required: false,
    hint: 'Comma-separated slash triggers (≤ 5).',
  },
  { id: 'requires', kind: 'list', required: false, hint: 'Comma-separated capability tokens.' },
  { id: 'license', kind: 'text', required: false, hint: 'SPDX expression, e.g. MIT.' },
  { id: 'references', kind: 'list', required: false, hint: 'Comma-separated lazy paths.' },
]

/** The editor's draft model — the form values plus the Markdown body. */
export interface SkillEditorDraft {
  readonly name: string
  readonly description: string
  readonly version?: string
  readonly tags?: readonly string[]
  readonly triggers?: readonly string[]
  /** The M87 declared inputs, carried verbatim (round-trip, never re-modeled). */
  readonly inputs?: readonly TemplateInput[]
  readonly requires?: readonly string[]
  readonly license?: string
  readonly references?: readonly string[]
  readonly body: string
}

function splitList(raw: string | undefined): string[] | undefined {
  const items = (raw ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '')
  return items.length > 0 ? items : undefined
}

/**
 * Build the draft from the form values (the field ids of
 * SKILL_EDITOR_FIELDS) and the body textarea. List fields arrive
 * comma-separated from the form; unknown keys are ignored, so the form
 * cannot smuggle frontmatter the validator would reject.
 */
export function draftFromForm(
  values: Readonly<Record<string, string>>,
  body: string,
  inputs?: readonly TemplateInput[]
): SkillEditorDraft {
  const draft: {
    name: string
    description: string
    version?: string
    tags?: string[]
    triggers?: string[]
    inputs?: readonly TemplateInput[]
    requires?: string[]
    license?: string
    references?: string[]
    body: string
  } = {
    name: (values['name'] ?? '').trim(),
    description: (values['description'] ?? '').trim(),
    body,
  }
  const version = (values['version'] ?? '').trim()
  if (version !== '') draft.version = version
  const tags = splitList(values['tags'])
  if (tags !== undefined) draft.tags = tags
  const triggers = splitList(values['triggers'])
  if (triggers !== undefined) draft.triggers = triggers
  const requires = splitList(values['requires'])
  if (requires !== undefined) draft.requires = requires
  const license = (values['license'] ?? '').trim()
  if (license !== '') draft.license = license
  const references = splitList(values['references'])
  if (references !== undefined) draft.references = references
  if (inputs !== undefined && inputs.length > 0) draft.inputs = inputs
  return draft
}

// ---------------------------------------------------------------------------
// The assembler — deterministic frontmatter in the spec field order
// ---------------------------------------------------------------------------

function frontmatterListLine(key: string, items: readonly string[]): string[] {
  return [key + ':', ...items.map((item) => '  - ' + item)]
}

function frontmatterInputLines(inputs: readonly TemplateInput[]): string[] {
  const lines: string[] = ['inputs:']
  for (const input of inputs) {
    lines.push('  - id: ' + input.id)
    lines.push('    kind: ' + input.kind)
    if (input.required === true) lines.push('    required: true')
    if (input.prompt !== undefined && input.prompt !== '') lines.push('    prompt: ' + input.prompt)
    if (input.default !== undefined && input.default !== '')
      lines.push('    default: ' + input.default)
    if (input.options !== undefined && input.options.length > 0) {
      lines.push('    options:')
      for (const option of input.options) lines.push('      - ' + option)
    }
  }
  return lines
}

/**
 * Assemble one draft into SKILL.md text. Deterministic: the frontmatter
 * fields emit in the spec order (name, description, version, tags,
 * triggers, inputs, requires, license, references), empty fields are
 * omitted, and the body follows the closing marker verbatim. The result
 * round-trips: parseSkillEditorDraft(assemble(d)) has the same meta and
 * body as d.
 */
export function assembleSkillMarkdown(draft: SkillEditorDraft): string {
  const fm: string[] = ['name: ' + draft.name, 'description: ' + draft.description]
  if (draft.version !== undefined && draft.version !== '') fm.push('version: ' + draft.version)
  if (draft.tags !== undefined && draft.tags.length > 0)
    fm.push(...frontmatterListLine('tags', draft.tags))
  if (draft.triggers !== undefined && draft.triggers.length > 0)
    fm.push(...frontmatterListLine('triggers', draft.triggers))
  if (draft.inputs !== undefined && draft.inputs.length > 0)
    fm.push(...frontmatterInputLines(draft.inputs))
  if (draft.requires !== undefined && draft.requires.length > 0)
    fm.push(...frontmatterListLine('requires', draft.requires))
  if (draft.license !== undefined && draft.license !== '') fm.push('license: ' + draft.license)
  if (draft.references !== undefined && draft.references.length > 0)
    fm.push(...frontmatterListLine('references', draft.references))
  return ['---', ...fm, '---', '', draft.body].join('\n')
}

// ---------------------------------------------------------------------------
// The parse — lint feedback inline (the SAME validator everywhere)
// ---------------------------------------------------------------------------

export type SkillEditorParse =
  | {
      readonly ok: true
      readonly draft: SkillEditorDraft
      /** True when the skill relies on compatibility (v2 fields missing). */
      readonly compat: boolean
      /** Absorbed-legacy and provenance notes (never violations). */
      readonly warnings: readonly string[]
    }
  | { readonly ok: false; readonly violations: readonly SkillViolation[] }

function metaToDraft(meta: SkillV2Meta, body: string): SkillEditorDraft {
  return {
    name: meta.name,
    description: meta.description,
    ...(meta.version !== undefined ? { version: meta.version } : {}),
    ...(meta.tags !== undefined ? { tags: meta.tags } : {}),
    ...(meta.triggers !== undefined ? { triggers: meta.triggers } : {}),
    ...(meta.inputs !== undefined ? { inputs: meta.inputs } : {}),
    ...(meta.requires !== undefined ? { requires: meta.requires } : {}),
    ...(meta.license !== undefined ? { license: meta.license } : {}),
    ...(meta.references !== undefined ? { references: meta.references } : {}),
    body,
  }
}

/**
 * Parse one SKILL.md draft for the editor: the meta/body plus the SAME
 * violations and warnings `skills lint` reports, so the editor's inline
 * lint feedback cannot drift from what the palette will load.
 */
export function parseSkillEditorDraft(raw: string, fallbackName = ''): SkillEditorParse {
  const parsed = parseSkillV2(raw, fallbackName)
  if (!parsed.ok) return { ok: false, violations: parsed.violations }
  return {
    ok: true,
    draft: metaToDraft(parsed.meta, parsed.body),
    compat: parsed.compat,
    warnings: parsed.warnings,
  }
}

// ---------------------------------------------------------------------------
// The preview — "Live preview with sample inputs and token meter"
// ---------------------------------------------------------------------------

export type SkillPreviewPlan =
  | {
      readonly ok: true
      /** The EXACT text the surface previews and test-run inserts. */
      readonly text: string
      /** The M42 token estimate over `text` (the token meter's value). */
      readonly tokens: number
    }
  | {
      readonly ok: false
      /** SPEC (the draft is invalid), INPUT, PARSE, LIMIT or UNRESOLVED. */
      readonly code: 'SPEC' | 'INPUT' | 'PARSE' | 'LIMIT' | 'UNRESOLVED'
      readonly reason: string
      /** The required input ids that received no sample (INPUT code). */
      readonly missing: readonly string[]
    }

/**
 * Plan one preview: validate the draft (SPEC — the editor previews nothing
 * a lint would flag), validate the sample values against the declared
 * inputs (INPUT, fail-closed), render the body through the M87 engine.
 * The returned text is what the surface shows AND what test-run inserts —
 * one rendering, byte identical.
 */
export function planSkillPreview(
  raw: string,
  sampleValues: Readonly<Record<string, unknown>> = {},
  fallbackName = ''
): SkillPreviewPlan {
  const parsed = parseSkillEditorDraft(raw, fallbackName)
  if (!parsed.ok) {
    const first = parsed.violations[0]
    return {
      ok: false,
      code: 'SPEC',
      reason:
        first !== undefined
          ? first.code + ' [' + first.field + ']: ' + first.reason
          : 'invalid draft',
      missing: [],
    }
  }
  const inputs = parsed.draft.inputs ?? []
  const validated = validateTemplateInputs(inputs, sampleValues)
  if (!validated.ok) {
    return { ok: false, code: 'INPUT', reason: validated.reason, missing: validated.missing }
  }
  const rendered = previewTemplate(parsed.draft.body, { vars: validated.values })
  if (!rendered.ok) {
    return { ok: false, code: rendered.code, reason: rendered.reason, missing: [] }
  }
  return { ok: true, text: rendered.text, tokens: rendered.tokens }
}

// ---------------------------------------------------------------------------
// The save gate — "Invalid skills cannot be saved without override."
// ---------------------------------------------------------------------------

export type SkillSavePlan =
  | {
      readonly ok: true
      /** The validated skill name (the directory id). */
      readonly name: string
      /** The target path under the skills root, path-policy checked. */
      readonly relPath: string
    }
  | {
      readonly ok: false
      /** Overridable with force. */
      readonly code: 'VIOLATIONS'
      /** The validator violations (always present for this refusal). */
      readonly violations: readonly SkillViolation[]
    }
  | {
      readonly ok: false
      /** Never overridable — there is no safe directory to force. */
      readonly code: 'PATH'
      readonly reason: string
    }

/**
 * The save decision the editor surface and the companion `skills save`
 * command share: an invalid draft is refused with its violation codes
 * unless `force` is set; the PATH refusal (a name that is not a safe kebab
 * id — no traversal, no dotfiles, through the M23 text-path policy) is
 * NEVER overridable, because there is no safe directory to force it into.
 */
export function planSkillSave(raw: string, opts: { force?: boolean } = {}): SkillSavePlan {
  const parsed = parseSkillV2(raw, '')
  if (!parsed.ok && opts.force !== true) {
    return { ok: false, code: 'VIOLATIONS', violations: parsed.violations }
  }
  const name = parsed.ok ? parsed.meta.name : (parseFrontmatter(raw, '').name ?? '')
  if (name === '' || !/^[a-z0-9][a-z0-9-]*$/.test(name) || name.length > SKILL_NAME_MAX) {
    return {
      ok: false,
      code: 'PATH',
      reason:
        'name must be a kebab id ([a-z0-9-], ≤ ' +
        String(SKILL_NAME_MAX) +
        ' chars) to form a safe skills directory — got: ' +
        JSON.stringify(name),
    }
  }
  const relPath = 'skills/' + name + '/SKILL.md'
  const verdict = isAllowedSkillPath(relPath)
  if (!verdict.ok) return { ok: false, code: 'PATH', reason: verdict.reason }
  return { ok: true, name, relPath }
}

// ---------------------------------------------------------------------------
// The variables palette — declared inputs first, then the built-ins
// ---------------------------------------------------------------------------

export interface VariablePaletteEntry {
  /** The token the palette inserts at the cursor, verbatim. */
  readonly token: string
  /** The label the palette chip shows. */
  readonly label: string
  /** True for the built-in workspace vocabulary (M87). */
  readonly builtin: boolean
}

/**
 * The palette entries for one draft: the declared inputs first (they are
 * the ones the insertion form collects), then the built-in workspace
 * vocabulary. `file` is shown with its argument placeholder.
 */
export function variablePaletteEntries(inputs?: readonly TemplateInput[]): VariablePaletteEntry[] {
  const declared: VariablePaletteEntry[] = (inputs ?? []).map((input) => ({
    token: '{{' + input.id + '}}',
    label: input.prompt ?? input.id,
    builtin: false,
  }))
  const builtIn: VariablePaletteEntry[] = BUILT_IN_VARIABLES.map((name) => ({
    token: name === 'file' ? '{{file path}}' : '{{' + name + '}}',
    label: name,
    builtin: true,
  }))
  return [...declared, ...builtIn]
}
