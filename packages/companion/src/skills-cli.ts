/**
 * skills-cli — the M88 validator/migration CLI half ("Validator CLI
 * `vexel skills lint`" / "Migration tool for old layouts") and the M89
 * save half ("Save to workspace `.vexel/skills` or user dir via
 * companion").
 *
 * The pure tables live in @vexel/core (`skills-v2.ts`, `skill-editor.ts`):
 * this module walks the real filesystem, feeds every skill-directory
 * SKILL.md through the same parser the conformance fixtures pin, and
 * prints the per-skill violations. The migration is DRY-RUN by default —
 * `--apply` performs the planned moves with `fs.renameSync` AFTER the plan
 * is shown (the plan never writes anything itself; refusals are reported,
 * never executed). `skills save` rides the SAME `planSkillSave` gate the
 * editor surface uses — "Invalid skills cannot be saved without
 * override."
 *
 * Exit codes: lint 0 = all skills valid, 1 = violations; migrate 0 on a
 * completed run (dry-run or applied), 1 on an unusable directory; save 0
 * on a written skill, 1 on a refusal.
 */
import fsSync from 'node:fs'
import path from 'node:path'
import {
  parseSkillV2,
  planSkillsV2Migration,
  planSkillSave,
  type LegacySkillEntry,
  type SkillViolation,
} from '@vexel/core'

export interface SkillLintFinding {
  readonly skill: string
  readonly compat: boolean
  readonly warnings: readonly string[]
  readonly violations: readonly SkillViolation[]
}

export interface SkillLintReport {
  readonly dir: string
  readonly findings: readonly SkillLintFinding[]
  readonly ok: boolean
}

/**
 * Validate every skill-directory SKILL.md under `dir`. Files that are not valid
 * UTF-8 skill directories are reported as findings, never thrown.
 */
export function runSkillsLint(
  dir: string,
  out: (line: string) => void = (line) => console.log(line)
): SkillLintReport {
  const findings: SkillLintFinding[] = []
  let entries: fsSync.Dirent[]
  try {
    entries = fsSync.readdirSync(dir, { withFileTypes: true })
  } catch (err) {
    out('skills lint: cannot read ' + dir + ' — ' + getErrorMessage(err))
    return { dir, findings, ok: false }
  }
  // The scanned layout: `<dir>/<name>/SKILL.md` (legacy and fixture
  // layouts) AND `<dir>/skills/<name>/SKILL.md` (the v2 layout the
  // migration produces).
  const scanned: Array<{ id: string; path: string }> = []
  const rootDirs = entries
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
  for (const name of rootDirs) {
    scanned.push({ id: name, path: path.join(dir, name) })
  }
  const skillsRoot = path.join(dir, 'skills')
  if (fsSync.existsSync(skillsRoot) && fsSync.statSync(skillsRoot).isDirectory()) {
    for (const name of fsSync
      .readdirSync(skillsRoot, { withFileTypes: true })
      .map((e) => e.name)
      .sort()) {
      scanned.push({ id: name, path: path.join(skillsRoot, name) })
    }
  }
  for (const scan of scanned) {
    const skillPath = path.join(scan.path, 'SKILL.md')
    if (!fsSync.existsSync(skillPath)) continue
    let raw: string
    try {
      raw = fsSync.readFileSync(skillPath, 'utf8')
    } catch (err) {
      findings.push({
        skill: scan.id,
        compat: false,
        warnings: [],
        violations: [
          {
            code: 'MISSING_DESCRIPTION',
            field: 'file',
            reason: 'unreadable: ' + getErrorMessage(err),
          },
        ],
      })
      continue
    }
    const parsed = parseSkillV2(raw, scan.id)
    if (parsed.ok) {
      findings.push({
        skill: scan.id,
        compat: parsed.compat,
        warnings: parsed.warnings,
        violations: [],
      })
      continue
    }
    findings.push({ skill: scan.id, compat: false, warnings: [], violations: parsed.violations })
  }
  for (const finding of findings) {
    out(
      (finding.violations.length === 0 ? 'ok  ' : 'FAIL') +
        ' ' +
        finding.skill +
        (finding.compat ? ' (compat)' : '')
    )
    for (const warning of finding.warnings) out('     warning: ' + warning)
    for (const v of finding.violations) {
      out('     ' + v.code + ' [' + v.field + ']: ' + v.reason)
    }
  }
  const ok = findings.length > 0 && findings.every((f) => f.violations.length === 0)
  out(
    ok
      ? 'skills lint: ' + String(findings.length) + ' skill(s), all valid'
      : 'skills lint: violations found'
  )
  return { dir, findings, ok }
}

/**
 * List the legacy layout entries the migration planner consumes: flat
 * `*.md` files at the root, directories without SKILL.md, directories
 * already in the v2 layout.
 */
export function listLegacySkillEntries(dir: string): LegacySkillEntry[] {
  const entries: LegacySkillEntry[] = []
  const dirents = fsSync.readdirSync(dir, { withFileTypes: true })
  const names = dirents.map((e) => e.name).sort()
  const listDirectory = (rel: string, full: string, name: string): void => {
    const hasSkillMd = fsSync.existsSync(path.join(full, 'SKILL.md'))
    if (hasSkillMd) {
      entries.push({ path: rel, kind: 'already-v2', name })
      return
    }
    const files = fsSync
      .readdirSync(full, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name)
      .sort()
    entries.push({ path: rel, kind: 'directory', name, files })
  }
  for (const name of names) {
    const dirent = dirents.find((e) => e.name === name)
    const full = path.join(dir, name)
    if (dirent?.isDirectory() === true) {
      // The v2 root: skills/<name>/ holds the migrated (and new) skills.
      if (name === 'skills') {
        for (const sub of fsSync
          .readdirSync(full, { withFileTypes: true })
          .map((e) => e.name)
          .sort()) {
          listDirectory('skills/' + sub, path.join(full, sub), sub)
        }
        continue
      }
      listDirectory(name, full, name)
      continue
    }
    if (/\.(md|markdown)$/.test(name)) {
      entries.push({ path: name, kind: 'flat-file', name: name.replace(/\.(md|markdown)$/, '') })
    }
  }
  return entries
}

export interface SkillsMigrateResult {
  readonly dir: string
  readonly applied: boolean
  readonly moved: number
  readonly skipped: number
  readonly refused: number
}

/**
 * Plan (and with `apply` perform) the migration of legacy layouts into
 * `skills/<name>/SKILL.md` + lazy `references/`. Dry-run is the default;
 * `--apply` renames through `fs.renameSync` inside the SAME directory
 * tree (no paths leave the given root).
 */
export function runSkillsMigrate(
  dir: string,
  apply: boolean,
  out: (line: string) => void = (line) => console.log(line)
): SkillsMigrateResult {
  let entries: LegacySkillEntry[]
  try {
    entries = listLegacySkillEntries(dir)
  } catch (err) {
    out('skills migrate: cannot read ' + dir + ' — ' + getErrorMessage(err))
    return { dir, applied: false, moved: 0, skipped: 0, refused: 0 }
  }
  const plan = planSkillsV2Migration(entries)
  if (!plan.ok) {
    out('skills migrate: ' + plan.reason)
    return { dir, applied: false, moved: 0, skipped: 0, refused: plan.refused.length }
  }
  for (const move of plan.moves)
    out((apply ? 'move ' : 'would move ') + move.from + ' -> ' + move.to)
  for (const skip of plan.skipped) out('skip (already v2) ' + skip)
  for (const r of plan.refused) out('refuse ' + r.path + ': ' + r.reason)
  if (!apply || plan.moves.length === 0) {
    out(
      (apply ? 'migrate done' : 'dry-run (pass --apply to perform)') +
        ': ' +
        String(plan.moves.length) +
        ' move(s), ' +
        String(plan.skipped.length) +
        ' skipped, ' +
        String(plan.refused.length) +
        ' refused'
    )
    return {
      dir,
      applied: false,
      moved: 0,
      skipped: plan.skipped.length,
      refused: plan.refused.length,
    }
  }
  let moved = 0
  for (const move of plan.moves) {
    const from = path.join(dir, move.from)
    const to = path.join(dir, move.to)
    try {
      fsSync.mkdirSync(path.dirname(to), { recursive: true })
      fsSync.renameSync(from, to)
      moved += 1
    } catch (err) {
      out('refuse ' + move.from + ': rename failed — ' + getErrorMessage(err))
    }
  }
  out(
    'migrate done: ' +
      String(moved) +
      ' move(s), ' +
      String(plan.skipped.length) +
      ' skipped, ' +
      String(plan.refused.length) +
      ' refused'
  )
  return { dir, applied: true, moved, skipped: plan.skipped.length, refused: plan.refused.length }
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export interface SkillsSaveResult {
  readonly dir: string
  readonly written: string | null
  readonly refused: boolean
}

/**
 * M89 — "Save to workspace `.vexel/skills` or user dir via companion."
 * Validate the draft at `file` through the SAME `planSkillSave` gate the
 * editor surface uses, then write it to `<dir>/skills/<name>/SKILL.md`.
 * An invalid draft is refused (nothing written) and the violation codes
 * are printed with the `--force` hint; `--force` overrides spec
 * violations but never the path-safety refusal.
 */
export function runSkillsSave(
  dir: string,
  file: string,
  force: boolean,
  out: (line: string) => void = (line) => console.log(line)
): SkillsSaveResult {
  let raw: string
  try {
    raw = fsSync.readFileSync(file, 'utf8')
  } catch (err) {
    out('skills save: cannot read ' + file + ' — ' + getErrorMessage(err))
    return { dir, written: null, refused: true }
  }
  const plan = planSkillSave(raw, { force })
  if (!plan.ok) {
    if (plan.code === 'VIOLATIONS') {
      for (const v of plan.violations ?? []) out(v.code + ' [' + v.field + ']: ' + v.reason)
      out('skills save: refused — pass --force to override spec violations')
    } else {
      out('refuse: ' + (plan.reason ?? 'unsafe target path'))
    }
    return { dir, written: null, refused: true }
  }
  const target = path.join(dir, plan.relPath)
  try {
    fsSync.mkdirSync(path.dirname(target), { recursive: true })
    fsSync.writeFileSync(target, raw, 'utf8')
  } catch (err) {
    out('refuse: write failed — ' + getErrorMessage(err))
    return { dir, written: null, refused: true }
  }
  out('saved ' + plan.relPath)
  return { dir, written: plan.relPath, refused: false }
}

/** The CLI entry the bin dispatches: `skills lint <dir>` / `skills migrate <dir> [--apply]`. */
export function runSkillsCommand(
  args: readonly string[],
  out: (line: string) => void = (line) => console.log(line)
): number {
  const sub = args[0] ?? ''
  if (sub === 'lint') {
    const dir = args[1]
    if (dir === undefined) {
      out('usage: skills lint <skills-dir>')
      return 1
    }
    const report = runSkillsLint(path.resolve(dir), out)
    return report.ok ? 0 : 1
  }
  if (sub === 'migrate') {
    const rest = args.slice(1)
    const apply = rest.includes('--apply')
    const dir = rest.find((a) => a !== '--apply')
    if (dir === undefined) {
      out('usage: skills migrate <skills-dir> [--apply]')
      return 1
    }
    runSkillsMigrate(path.resolve(dir), apply, out)
    return 0
  }
  if (sub === 'save') {
    const rest = args.slice(1)
    const force = rest.includes('--force')
    const positional = rest.filter((a) => a !== '--force')
    const dir = positional[0]
    const file = positional[1]
    if (dir === undefined || file === undefined) {
      out('usage: skills save <skills-dir> <skill.md> [--force]')
      return 1
    }
    const result = runSkillsSave(path.resolve(dir), file, force, out)
    return result.refused ? 1 : 0
  }
  out(
    'usage: skills lint <skills-dir> | skills migrate <skills-dir> [--apply] | skills save <skills-dir> <skill.md> [--force]'
  )
  return 1
}
