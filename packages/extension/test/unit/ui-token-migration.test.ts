/**
 * M29 (milestones/M29.md) — the token migration end state.
 *
 * "Delete `ui-tokens.ts` constants and `Object.assign(style…)` blocks as
 * components migrate (M30)." and "All Vexel surfaces render correctly in
 * light and dark Google themes (visual regression)."
 *
 * The last 19 surfaces still consumed the pre-M29 `ui-tokens.ts` legacy
 * constants, which hardcode the LIGHT palette only: on a dark or
 * high-contrast host page those surfaces kept light shades while every
 * `@vexel/ui` primitive themed correctly, and the "theme switches without
 * reload" acceptance could not hold for them. The migration replaces every
 * constant reference with the generated `var(--vx-…)` custom properties
 * (the same `tokens.css` the primitives adopt — one parse, three themes,
 * forced-colors aware), after which `ui-tokens.ts` is deleted.
 *
 * This is the M1-style import-boundary scan (packages/core/test/env.test.ts):
 * it fails while ANY Vexel surface module still references the legacy
 * constants or the file itself exists, so the migration cannot regress.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const EXT_SRC = path.resolve(import.meta.dirname, '../../src')
const UI_TOKENS_FILE = path.join(EXT_SRC, 'features', 'ui-tokens.ts')

function listSourceFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (statSync(full).isFile() && ent.name.endsWith('.ts')) out.push(full)
    }
  }
  walk(EXT_SRC)
  return out
}

describe('M29 — the legacy ui-tokens.ts constants are gone', () => {
  it('ui-tokens.ts no longer exists in the extension source tree', () => {
    // The file documented itself as "Legacy TS design-token constants …
    // deleted when the last surface CSS role leaves" (AGENTS.md §1); the
    // M196 deprecation registry (`dep-ui-tokens-legacy-constants`) is
    // resolved by this deletion.
    expect(existsSync(UI_TOKENS_FILE)).toBe(false)
  })

  it('no extension module imports ui-tokens or references the legacy constants', () => {
    const legacy = /\b(UI_COLORS|UI_RADII|UI_SHADOWS|UI_FONT_SANS|UI_FONT_MONO)\b/
    const violations: string[] = []
    for (const file of listSourceFiles()) {
      const src = readFileSync(file, 'utf8')
      if (/(from|import)\s+['"][^'"]*ui-tokens['"]/.exec(src)) {
        violations.push(path.relative(EXT_SRC, file) + ': imports ui-tokens')
        continue
      }
      const m = legacy.exec(src)
      if (m) violations.push(path.relative(EXT_SRC, file) + ': references ' + m[0])
    }
    expect(violations).toEqual([])
  })

  it('migrated surfaces color through the generated --vx-* tokens', () => {
    // The surfaces the migration covered (the former 19 consumers) must now
    // reference the generated custom properties in their own CSS.
    const expected = ['features/code-repair.ts', 'features/palette-ui.ts', 'boot.ts']
    for (const rel of expected) {
      const src = readFileSync(path.join(EXT_SRC, rel), 'utf8')
      expect(src, rel).toContain('var(--vx-')
    }
  })
})
