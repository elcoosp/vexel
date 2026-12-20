#!/usr/bin/env node
/**
 * M29 (milestones/M29.md) — migrate the legacy ui-tokens.ts constants onto
 * the generated `--vx-*` custom properties, then delete the legacy file.
 *
 * Context-aware replacement (the constants appear in three JS shapes):
 *   1. template interpolation  `${UI_COLORS.primary}`        -> `var(--vx-accent)`
 *   2. string concat operand   `+ UI_COLORS.borderSubtle`    -> `+ 'var(--vx-border-subtle)'`
 *   3. object property value   `borderRadius: UI_RADII.chip` -> `borderRadius: 'var(--vx-radius-chip)'`
 * Import statements are dropped afterwards (only when fully migrated) and
 * any leftover reference is reported for manual review.
 *
 * Run: node scripts/migrate-ui-tokens.mjs
 */
import fs from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const FILES = [
  'packages/extension/src/features/code-repair.ts',
  'packages/extension/src/features/palette-ui.ts',
  'packages/extension/src/features/instant-preview.ts',
  'packages/extension/src/features/skill-review.ts',
  'packages/extension/src/features/secrets-dialog.ts',
  'packages/extension/src/features/export-dialog.ts',
  'packages/extension/src/boot.ts',
  'packages/extension/src/features/workflow-runner-panel.ts',
  'packages/extension/src/features/session-modes-bar.ts',
  'packages/extension/src/features/snippet-panel.ts',
  'packages/extension/src/features/reading-panel.ts',
  'packages/extension/src/features/prompt-lint-card.ts',
  'packages/extension/src/features/ocr-preview-card.ts',
  'packages/extension/src/features/deep-links.ts',
  'packages/extension/src/features/compare-panel.ts',
  'packages/extension/src/features/clipper-panel.ts',
  'packages/extension/src/features/citations-panel.ts',
  'packages/extension/src/features/budget-panel.ts',
  'packages/extension/src/features/branch-panel.ts',
]

const COLOR_VARS = {
  primary: 'accent',
  primaryHover: 'accent-hover',
  primaryText: 'accent-text',
  primarySoft: 'accent-soft',
  primaryTint: 'accent-tint',
  primaryBorder: 'accent-border',
  primaryBorderStrong: 'accent-border-strong',
  surface: 'surface',
  surfaceSolid: 'surface-solid',
  surfaceSubtle: 'surface-subtle',
  surfaceHeader: 'surface-header',
  surfaceHover: 'surface-hover',
  border: 'border',
  borderSubtle: 'border-subtle',
  text: 'on-surface',
  textSecondary: 'on-surface-secondary',
  textMuted: 'on-surface-muted',
  textSubtle: 'on-surface-subtle',
  success: 'success',
  successSoft: 'success-soft',
  successBorder: 'success-border',
  danger: 'danger',
  dangerSoft: 'danger-soft',
}

/** One `UI_COLORS.x` / `UI_RADII.x` / `UI_SHADOWS.x` / `UI_FONT_*` reference. */
const REF =
  /\b(UI_COLORS)\.([a-zA-Z]+)|\b(UI_RADII)\.([a-zA-Z]+)|\b(UI_SHADOWS)\.([a-zA-Z]+)|\b(UI_FONT_SANS|UI_FONT_MONO)\b/g

function varFor(match) {
  if (match[1]) {
    const role = COLOR_VARS[match[2]]
    if (!role) throw new Error('unmapped UI_COLORS key: ' + match[2])
    return { prop: 'colors', varName: '--vx-' + role }
  }
  if (match[3]) return { prop: 'radii', varName: '--vx-radius-' + kebab(match[4]) }
  if (match[5]) return { prop: 'shadows', varName: '--vx-shadow-' + kebab(match[6]) }
  return {
    prop: 'fonts',
    varName: match[7] === 'UI_FONT_SANS' ? '--vx-font-sans' : '--vx-font-mono',
  }
}

function kebab(name) {
  return name.replace(/[A-Z]/g, (c) => '-' + c.toLowerCase())
}

for (const rel of FILES) {
  const file = path.join(ROOT, rel)
  let src = fs.readFileSync(file, 'utf8')
  const before = src

  // 0. Drop the ui-tokens import line FIRST — its identifiers are code, not
  // style values, and the replacement passes below must not touch them.
  // (Matches the clean form and any partially-mangled form left by a
  // previous run: the braces may contain replaced var() strings.)
  src = src.replace(/^import\s*\{[^}]*\}\s*from\s*'[^']*ui-tokens(?:\.ts)?'\n/m, '')

  // 1. Template interpolation: `${UI_COLORS.primary}` -> `var(--vx-accent)`
  src = src.replace(/\$\{(?:UI_COLORS)\.[a-zA-Z]+\}/g, (whole) => {
    const m = REF.exec(whole.slice(2, -1))
    REF.lastIndex = 0
    return 'var(' + varFor(m).varName + ')'
  })
  src = src.replace(/\$\{(?:UI_RADII|UI_SHADOWS)\.[a-zA-Z]+\}/g, (whole) => {
    const m = REF.exec(whole.slice(2, -1))
    REF.lastIndex = 0
    return 'var(' + varFor(m).varName + ')'
  })
  src = src.replace(/\$\{UI_FONT_(?:SANS|MONO)\}/g, (whole) => {
    const m = REF.exec(whole.slice(2, -1))
    REF.lastIndex = 0
    return 'var(' + varFor(m).varName + ')'
  })

  // 2+3. Concat operands and property values: quote the var() reference.
  src = src.replace(REF, (m0, c1, c2, r1, r2, s1, s2, f1) => {
    const { varName } = varFor([m0, c1, c2, r1, r2, s1, s2, f1])
    return "'var(" + varName + ")'"
  })

  if (src === before) {
    console.log('SKIP (no references): ' + rel)
    continue
  }
  if (/UI_(COLORS|RADII|SHADOWS|FONT_)/.exec(src)) {
    console.log('LEFTOVER REFERENCES in ' + rel + ' — manual review required')
  }

  fs.writeFileSync(file, src)
  console.log('migrated: ' + rel)
}
