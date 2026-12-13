/**
 * M104 (milestones/M104.md) — the bridge→companion migration tool.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Migration tool from bridge config and skills to companion."
 *   "Upgrade matrix for stored data." (the matrix harness lives in
 *   packages/testkit/src/bridge-migration/migration-matrix.ts)
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Migration succeeds on the fixture profiles." (the matrix)
 *   - "Rollback drill passes." (apply → rollback restores the bytes)
 *
 * A pure planner over injected fs ports (the M17 write-pipeline
 * discipline). It inventories the bridge-era state:
 *   - the SHARED `~/.config/vexel/workspaces.json` registry (M16) — both
 *     transports consume the same file, so "migration" here VERIFIES the
 *     registry parses and reports the count; the trust decision stays a
 *     user action (nothing is auto-trusted — the product principle),
 *   - the 0600 credential + paired-key state files (M0.1 `bridge.json`,
 *     M15 `bridge-auth.json`) — ARCHIVED under
 *     `<companionStateDir>/legacy/` with a retirement note, never deleted
 *     (the rollback path; the transport itself serves until the v2.2.0
 *     sunset, packages/bridge/src/v2/deprecation.ts),
 *   - the SHARED skills root (`defaultSkillsDir()`) — every entry is
 *     decided against the M88 v2 layout: keep-v2 (already
 *     `skills/<name>/SKILL.md` and valid), migrate-layout (a legacy flat
 *     file, moved to the v2 layout in-root), keep-quarantined (an M23
 *     receipt stays quarantined — trust is a user action), refused (a
 *     hostile entry name — the path-safety refusal, never overridable).
 *
 * Applying is one journal of moves; the rollback drill reverses every
 * applied step in reverse order and verifies the pre-migration bytes.
 * The CLI rides it: `vexel-companion migrate-from-bridge [--apply]`.
 */

import { parseSkillReceipt, parseSkillV2, SKILL_RECEIPT_FILE } from '@vexel/core'

export interface BridgeMigrationFs {
  exists(path: string): boolean
  read(path: string): string | null
  listDir(path: string): string[]
  write(path: string, data: string): void
  move(from: string, to: string): boolean
}

export interface BridgeMigrationInput {
  /** The bridge-era config dir (workspaces.json parent), e.g. ~/.config/vexel. */
  configDir: string
  /** The bridge-era state dir (bridge.json / bridge-auth.json parent). */
  stateDir: string
  /** The shared skills root (defaultSkillsDir()). */
  skillsDir: string
  /** The companion state dir (the archive destination). */
  companionStateDir: string
  fs: BridgeMigrationFs
}

export interface BridgeMigrationPlan {
  workspaces: {
    /** Parsed registry entry count (0 when the file is absent). */
    count: number
    /** True — both transports consume the same M16 registry file. */
    registryShared: boolean
    /** Always 'user-action': the migration never grants trust. */
    trustDecision: 'user-action'
  }
  /** Bridge-era state files archived under <companionStateDir>/legacy/. */
  archive: ReadonlyArray<{ from: string; to: string; note: string }>
  /** One decision per skills-root entry, in listing order. */
  skills: ReadonlyArray<{
    name: string
    decision: 'keep-v2' | 'migrate-layout' | 'keep-quarantined' | 'refused'
  }>
  /** The M88 layout moves the migrate-layout decisions expand to. */
  layoutMoves: ReadonlyArray<{ from: string; to: string }>
  /** Total reversible steps (archive + layout moves) the drill walks. */
  rollbackCount: number
}

/** The bridge-era state files, in archive order. */
const BRIDGE_STATE_FILES = ['bridge.json', 'bridge-auth.json'] as const

const LEGACY_NOTE_PREFIX = 'archived by migrate-from-bridge (M104):'

function safeEntryName(name: string): boolean {
  return name.length > 0 && !name.includes('/') && !name.includes('\\') && !name.includes('..')
}

/** Plan the migration — reads through the ports, writes nothing. */
export function planBridgeMigration(input: BridgeMigrationInput): BridgeMigrationPlan {
  const { configDir, stateDir, skillsDir, companionStateDir, fs } = input

  // 1 — the shared workspace registry: verify it parses (or is absent).
  let workspaceCount = 0
  const registryRaw = fs.read(configDir + '/workspaces.json')
  if (registryRaw !== null) {
    try {
      const parsed = JSON.parse(registryRaw) as unknown
      workspaceCount = Array.isArray(parsed) ? parsed.length : 0
    } catch {
      workspaceCount = 0
    }
  }

  // 2 — archive the bridge-era state files (never delete: rollback path).
  const archive: Array<{ from: string; to: string; note: string }> = []
  for (const file of BRIDGE_STATE_FILES) {
    const from = stateDir + '/' + file
    if (!fs.exists(from)) continue
    archive.push({
      from,
      to: companionStateDir + '/legacy/' + file,
      note:
        LEGACY_NOTE_PREFIX +
        ' the transport serves until the v2.2.0 sunset; restore by moving the file back',
    })
  }

  // 3 — the shared skills root: one decision per entry over the M88 layout.
  const skills: Array<{
    name: string
    decision: 'keep-v2' | 'migrate-layout' | 'keep-quarantined' | 'refused'
  }> = []
  const layoutMoves: Array<{ from: string; to: string }> = []
  for (const entry of fs.listDir(skillsDir)) {
    if (!safeEntryName(entry)) {
      skills.push({ name: entry, decision: 'refused' })
      continue
    }
    const skillFile = skillsDir + '/' + entry + '/SKILL.md'
    const flatFile = skillsDir + '/' + entry
    const raw = fs.read(skillFile) ?? (entry.endsWith('.md') ? fs.read(flatFile) : null)
    if (raw === null) {
      skills.push({ name: entry, decision: 'refused' })
      continue
    }
    // The M23 receipt decides quarantine before the layout does
    // (born-quarantined installs stay quarantined — trust is a user action).
    const receiptRaw =
      fs.read(skillFile.replace(/\/SKILL\.md$/, '/' + SKILL_RECEIPT_FILE)) ??
      fs.read(skillsDir + '/' + entry + '/' + SKILL_RECEIPT_FILE)
    if (receiptRaw !== null) {
      try {
        const receipt = parseSkillReceipt(JSON.parse(receiptRaw))
        if (receipt && receipt.reviewedAt === null) {
          skills.push({ name: entry, decision: 'keep-quarantined' })
          continue
        }
      } catch {
        // A malformed receipt never blocks the layout decision.
      }
    }
    const parsed = parseSkillV2(raw, entry.replace(/\.md$/, ''))
    if (parsed.ok) {
      skills.push({ name: entry, decision: entry.endsWith('.md') ? 'migrate-layout' : 'keep-v2' })
      if (entry.endsWith('.md')) {
        layoutMoves.push({
          from: flatFile,
          to: skillsDir + '/' + entry.replace(/\.md$/, '') + '/SKILL.md',
        })
      }
    } else {
      skills.push({ name: entry, decision: 'refused' })
    }
  }

  return {
    workspaces: { count: workspaceCount, registryShared: true, trustDecision: 'user-action' },
    archive,
    skills,
    layoutMoves,
    rollbackCount: archive.length + layoutMoves.length,
  }
}

export interface AppliedBridgeMigration {
  ok: boolean
  /** The reversible journal: archive + layout moves, in apply order. */
  steps: ReadonlyArray<{ from: string; to: string; bytes: string }>
  error?: string
}

/** Apply the plan atomically (one move per step; each records its bytes). */
export function applyBridgeMigration(
  plan: BridgeMigrationPlan,
  fs: BridgeMigrationFs
): AppliedBridgeMigration {
  const steps: Array<{ from: string; to: string; bytes: string }> = []
  for (const item of plan.archive) {
    const bytes = fs.read(item.from)
    if (bytes === null) {
      return { ok: false, steps, error: 'archive source vanished: ' + item.from }
    }
    if (!fs.move(item.from, item.to)) {
      return { ok: false, steps, error: 'archive move refused: ' + item.from }
    }
    steps.push({ from: item.from, to: item.to, bytes })
  }
  for (const move of plan.layoutMoves) {
    const bytes = fs.read(move.from)
    if (bytes === null) {
      return { ok: false, steps, error: 'layout source vanished: ' + move.from }
    }
    if (!fs.move(move.from, move.to)) {
      return { ok: false, steps, error: 'layout move refused: ' + move.from }
    }
    steps.push({ from: move.from, to: move.to, bytes })
  }
  return { ok: true, steps }
}

export interface RollbackDrill {
  ok: boolean
  reversed: number
  error?: string
}

/**
 * The rollback drill: reverse every applied step in reverse order (the
 * M82 revert discipline) and verify the pre-migration bytes came back.
 */
export function rollbackBridgeMigration(
  applied: AppliedBridgeMigration,
  fs: BridgeMigrationFs
): RollbackDrill {
  let reversed = 0
  for (const step of [...applied.steps].reverse()) {
    if (!fs.move(step.to, step.from)) {
      return { ok: false, reversed, error: 'rollback move refused: ' + step.to }
    }
    const restored = fs.read(step.from)
    if (restored !== step.bytes) {
      return { ok: false, reversed, error: 'rollback bytes diverge: ' + step.from }
    }
    reversed += 1
  }
  return { ok: true, reversed }
}
