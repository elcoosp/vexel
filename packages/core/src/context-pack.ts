/**
 * core/context-pack — saved, named, refreshable context bundles (M45).
 *
 * M45 (milestones/M45.md): "Let users save a selection (files, globs,
 * diff, skills, notes) as a named pack, re-attach in one action, and see
 * freshness vs working tree." This module is the pure half: the v1 pack
 * schema with its migration seam, the mapping to the M43 planner input
 * ("Re-attaching a pack reproduces the same selection rules" — property
 * tested), the attach-time snapshot and the freshness computation
 * ("Staleness detection accurate", with the risk mitigation "force
 * confirm if > 20% changed" as PACK_CONFIRM_RATIO), and the team share
 * format ("Export contains no file content" — only selection rules, no
 * snapshot, stable key order for byte-deterministic shares).
 *
 * Security (M45 test plan: "pack cannot reference outside workspace"):
 * every path the schema accepts is checked against absolute forms, drive
 * letters, backslash separators and traversal — a pack stores
 * workspace-relative rules only, and the storage filename is the slug id,
 * so nothing a pack contains can escape the workspace directory.
 *
 * Storage lives with the surfaces that own I/O: the bridge keeps packs at
 * `<workspace>/.vexel/packs/<id>.json` (the extension may mirror them in
 * its storage facade). All hashes ride the M44 `fnv1a64Hex` content hash.
 */

import { checkRelativePath, normalizeRelPath } from './path-policy.ts'
import { fnv1a64Hex } from './repo-map.ts'
import type { ContextPlanInput } from './context-engine.ts'
import type { SecretMode } from './secrets.ts'

/** The pack schema version. Unknown versions refuse with a migration hint. */
export const PACK_SCHEMA_VERSION = 1

/**
 * M45 risk mitigation: "show diffs and force confirm if > 20% changed" —
 * the freshness confirm threshold as a ratio of attached files.
 */
export const PACK_CONFIRM_RATIO = 0.2

export interface ContextPackV1 {
  /** Schema version (1). */
  version: 1
  /** Stable slug id — also the storage filename stem. */
  id: string
  /** Human label shown in the palette/panel. */
  name: string
  description?: string
  /** Workspace-relative files the pack re-attaches. */
  selections: string[]
  /** Gitignore-style include patterns (empty = everything allowed). */
  includeGlobs: string[]
  /** Extra gitignore-style excludes merged over the committed ignores. */
  excludeGlobs: string[]
  /** Optional token-budget override (settings carry the default). */
  budgetTokens?: number
  /** Free-form notes carried with the pack (never file content). */
  notes?: string
  /** Skill ids the pack suggests attaching. */
  skills?: string[]
  /** Creation stamp (ISO 8601). */
  createdAt: string
  /** Last edit stamp (ISO 8601). */
  updatedAt: string
  /** Attach-time content hashes — the freshness baseline. */
  snapshot?: PackSnapshot
}

export interface PackSnapshot {
  /** When the pack was last attached (ISO 8601). */
  at: string
  /** relPath → content hash at attach time. */
  hashes: Record<string, string>
}

export interface PackFreshness {
  /** `fresh` = nothing moved, `stale` = changes exist, `unattached` = never attached. */
  state: 'fresh' | 'stale' | 'unattached'
  /** Attached files whose content hash differs from the snapshot. */
  changed: string[]
  /** Attached files that no longer exist. */
  missing: string[]
  /** (changed + missing) / attached, 0 for unattached packs. */
  changedRatio: number
  /** M45 risk mitigation: ratio > {@link PACK_CONFIRM_RATIO}. */
  needsConfirm: boolean
}

/** Hash source for freshness: `null` when the file is gone. */
export interface PackHashIo {
  hash(relPath: string): Promise<string | null>
}

/** Settings defaults the plan mapping falls back to (M43/M4 seams). */
export interface PackPlanSettings {
  /** The caller's configured budget (settings context.tokenBudget). */
  budgetTokens: number
  maxFileBytes?: number
  secretScan?: SecretMode
  honorIgnore?: boolean
  policyDenyGlobs?: readonly string[]
  defaultTruncation?: 'head' | 'tail' | 'signatures'
}

export interface CreateContextPackInput {
  name: string
  description?: string
  selections: readonly string[]
  includeGlobs?: readonly string[]
  excludeGlobs?: readonly string[]
  budgetTokens?: number
  notes?: string
  skills?: readonly string[]
  /** Explicit slug id; derived from the name when absent. */
  id?: string
}

/** The pack document violated the v1 schema. */
export class PackSchemaError extends Error {
  readonly details: readonly string[]
  constructor(details: readonly string[]) {
    super('pack schema: ' + details.join('; '))
    this.name = 'PackSchemaError'
    this.details = details
  }
}

/** A pack path references outside the workspace (or is not a clean relative path). */
export class PackPathError extends Error {
  readonly path: string
  constructor(path: string, reason: string) {
    super('pack path "' + path + '" is unsafe: ' + reason)
    this.name = 'PackPathError'
    this.path = path
  }
}

const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/

/** Deterministic slug for storage filenames and stable ids (M45 schema). */
export function slugifyPackId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '')
  return slug === '' ? 'pack' : slug
}

/**
 * Workspace-relative rules only: refuse absolute forms, drive letters,
 * backslash separators and traversal before the shared path policy runs.
 */
function assertSafePackPath(raw: string, field: string): string {
  if (raw === '') throw new PackPathError(raw, field + ': empty path')
  if (raw.startsWith('/') || raw.startsWith('\\')) {
    throw new PackPathError(raw, field + ': absolute path')
  }
  if (/^[a-zA-Z]:/.test(raw)) throw new PackPathError(raw, field + ': drive-letter path')
  if (raw.includes('\\')) throw new PackPathError(raw, field + ': backslash separator')
  const check = checkRelativePath(raw)
  if (!check.ok) throw new PackPathError(raw, field + ': ' + (check.reason ?? 'unsafe path'))
  return normalizeRelPath(raw)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(value: unknown, field: string, maxLen: number): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLen) {
    throw new PackSchemaError([field + ': expected a non-empty string max ' + String(maxLen)])
  }
  return value
}

function stringArray(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw new PackSchemaError([field + ': expected an array of strings'])
  return value.map((entry) => {
    if (typeof entry !== 'string') {
      throw new PackSchemaError([field + ': expected an array of strings'])
    }
    return entry
  })
}

/**
 * Validate and normalize an unknown document into a v1 pack (the
 * migration seam: version 1 normalizes in place, anything else refuses
 * with the supported-version hint; unknown fields strip so newer share
 * files keep loading).
 */
export function validateContextPack(value: unknown): ContextPackV1 {
  if (!isPlainObject(value)) throw new PackSchemaError(['expected a JSON object'])
  const raw = value
  const version = raw.version
  if (version !== PACK_SCHEMA_VERSION) {
    throw new PackSchemaError([
      'unsupported pack version ' + String(version) + '; supported: ' + String(PACK_SCHEMA_VERSION),
    ])
  }
  const errors: string[] = []

  const id = typeof raw.id === 'string' ? raw.id : ''
  if (!ID_PATTERN.test(id)) errors.push('id: expected a slug ([a-z0-9-], max 64 chars)')

  const name = optionalString(raw.name, 'name', 80)
  if (name === undefined) errors.push('name: required non-empty string')

  const selections: string[] = []
  if (Array.isArray(raw.selections)) {
    for (const entry of raw.selections as unknown[]) {
      if (typeof entry !== 'string') {
        errors.push('selections: expected an array of strings')
        break
      }
      try {
        selections.push(assertSafePackPath(entry, 'selections'))
      } catch (err: unknown) {
        if (err instanceof PackPathError) {
          throw new PackPathError(err.path, 'selections: ' + err.message)
        }
        throw err
      }
    }
  } else {
    errors.push('selections: required array of workspace-relative paths')
  }

  const readGlobs = (field: string): string[] => {
    if (raw[field] === undefined) return []
    try {
      return stringArray(raw[field], field).map((glob) => assertSafePackPath(glob, field))
    } catch (err: unknown) {
      if (err instanceof PackPathError) {
        throw new PackPathError(err.path, field + ': ' + err.message)
      }
      throw err
    }
  }

  let budgetTokens: number | undefined
  if (raw.budgetTokens !== undefined) {
    const value2 = raw.budgetTokens
    if (
      typeof value2 !== 'number' ||
      !Number.isInteger(value2) ||
      value2 < 200 ||
      value2 > 2_000_000
    ) {
      errors.push('budgetTokens: expected an integer between 200 and 2000000')
    } else {
      budgetTokens = value2
    }
  }

  let snapshot: PackSnapshot | undefined
  if (raw.snapshot !== undefined) {
    const snap = raw.snapshot
    if (!isPlainObject(snap) || typeof snap.at !== 'string' || !isPlainObject(snap.hashes)) {
      errors.push('snapshot: expected { at, hashes }')
    } else {
      const hashes: Record<string, string> = {}
      for (const [rel, hash] of Object.entries(snap.hashes)) {
        try {
          hashes[assertSafePackPath(rel, 'snapshot.hashes')] = String(hash)
        } catch (err: unknown) {
          if (err instanceof PackPathError) {
            throw new PackPathError(err.path, 'snapshot.hashes: ' + err.message)
          }
          throw err
        }
      }
      snapshot = { at: String(snap.at), hashes }
    }
  }

  if (errors.length > 0) throw new PackSchemaError(errors)

  // Unknown fields strip (forward compatibility): the output object is
  // built explicitly, never spread from the raw document.
  return {
    version: 1,
    id,
    name: name ?? '',
    ...(optionalString(raw.description, 'description', 500) !== undefined
      ? { description: optionalString(raw.description, 'description', 500) }
      : {}),
    selections,
    includeGlobs: readGlobs('includeGlobs'),
    excludeGlobs: readGlobs('excludeGlobs'),
    ...(budgetTokens !== undefined ? { budgetTokens } : {}),
    ...(optionalString(raw.notes, 'notes', 2000) !== undefined
      ? { notes: optionalString(raw.notes, 'notes', 2000) }
      : {}),
    ...(raw.skills !== undefined
      ? { skills: stringArray(raw.skills, 'skills').slice(0, 100) }
      : {}),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    ...(snapshot !== undefined ? { snapshot } : {}),
  }
}

/** Parse a pack document (JSON string) into a validated v1 pack. */
export function parseContextPack(raw: string): ContextPackV1 {
  let value: unknown
  try {
    value = JSON.parse(raw) as unknown
  } catch {
    throw new PackSchemaError(['invalid JSON'])
  }
  return validateContextPack(value)
}

/** Create a validated pack with a slug id and the given timestamps. */
export function createContextPack(input: CreateContextPackInput, now: string): ContextPackV1 {
  const pack = validateContextPack({
    version: 1,
    id: input.id ?? slugifyPackId(input.name),
    name: input.name,
    description: input.description,
    selections: [...input.selections],
    includeGlobs: input.includeGlobs ?? [],
    excludeGlobs: input.excludeGlobs ?? [],
    budgetTokens: input.budgetTokens,
    notes: input.notes,
    skills: input.skills === undefined ? undefined : [...input.skills],
    createdAt: now,
    updatedAt: now,
  })
  return pack
}

/**
 * Map a pack to the M43 planner input — the seam "re-attaching a pack
 * reproduces the same selection rules" rides (property-tested): the
 * caller's settings carry the defaults, the pack's own budget override
 * wins when present.
 */
export function packToPlanInput(pack: ContextPackV1, settings: PackPlanSettings): ContextPlanInput {
  return {
    selections: [...pack.selections],
    includeGlobs: [...pack.includeGlobs],
    excludeGlobs: [...pack.excludeGlobs],
    budgetTokens: pack.budgetTokens ?? settings.budgetTokens,
    maxFileBytes: settings.maxFileBytes ?? 1024 * 1024,
    honorIgnore: settings.honorIgnore,
    policyDenyGlobs: settings.policyDenyGlobs,
    secretScan: settings.secretScan,
    defaultTruncation: settings.defaultTruncation,
    label: pack.name,
  }
}

/**
 * Refresh a pack's snapshot against the working tree: "quick re-pack" —
 * the attach surface stores the resulting snapshot and bumps updatedAt.
 */
export function attachPackSnapshot(
  pack: ContextPackV1,
  hashes: Record<string, string>,
  now: string
): ContextPackV1 {
  return {
    ...pack,
    updatedAt: now,
    snapshot: { at: now, hashes: { ...hashes } },
  }
}

/**
 * Freshness vs working tree (M45: "Staleness detection accurate",
 * "force confirm if > 20% changed"). The comparison set is the attached
 * snapshot; rules added after the attach cannot be stale.
 */
export async function computePackFreshness(
  pack: ContextPackV1,
  io: PackHashIo
): Promise<PackFreshness> {
  const snapshot = pack.snapshot
  if (snapshot === undefined || Object.keys(snapshot.hashes).length === 0) {
    // Never attached (or nothing attachable) — nothing to compare against.
    return { state: 'unattached', changed: [], missing: [], changedRatio: 0, needsConfirm: false }
  }
  const changed: string[] = []
  const missing: string[] = []
  const rels = Object.keys(snapshot.hashes)
  for (const rel of rels) {
    const current = await io.hash(rel)
    if (current === null) missing.push(rel)
    else if (current !== snapshot.hashes[rel]) changed.push(rel)
  }
  const ratio = rels.length === 0 ? 0 : (changed.length + missing.length) / rels.length
  return {
    state: ratio === 0 ? 'fresh' : 'stale',
    changed,
    missing,
    changedRatio: ratio,
    needsConfirm: ratio > PACK_CONFIRM_RATIO,
  }
}

/** The share format's key order — byte-deterministic exports for teams. */
const SHARE_KEY_ORDER: readonly string[] = [
  'version',
  'id',
  'name',
  'description',
  'selections',
  'includeGlobs',
  'excludeGlobs',
  'budgetTokens',
  'notes',
  'skills',
  'createdAt',
  'updatedAt',
]

/**
 * Serialize a pack for sharing (M45: "Share/export as file (no content,
 * only selection rules)"): rule fields in stable key order, snapshot and
 * hashes stripped — a fresh teammate starts unattached.
 */
export function exportContextPack(pack: ContextPackV1): string {
  const source = pack as unknown as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of SHARE_KEY_ORDER) {
    const value = source[key]
    if (value !== undefined) out[key] = value
  }
  return JSON.stringify(out, null, 2) + '\n'
}

/** Convenience re-export: the content hash packs and freshness share. */
export { fnv1a64Hex as packContentHash }
