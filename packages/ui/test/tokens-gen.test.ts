/**
 * M29 (milestones/M29.md) — "Define token set (color roles, spacing, radius,
 * elevation, type scale, motion durations) in `packages/ui/tokens.css` with
 * semantic names (`--vx-surface`, `--vx-on-surface`, `--vx-accent`)" and
 * "Docs page with swatches generated from tokens."
 *
 * The palette module is the single source; `tokens.css` and
 * `docs/design-tokens.md` are generated artifacts checked against their
 * generator output here — the same docs-match-code contract the settings
 * doc already enforces (M4).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { generateTokensCss, generateTokensDoc } from '../src/tokens-gen.ts'

const UI_DIR = path.resolve(import.meta.dirname, '..')
const REPO_ROOT = path.resolve(UI_DIR, '../..')

describe('M29 — tokens.css is generated from the palette (docs-match-code)', () => {
  it('the committed tokens.css equals the generated output byte-for-byte', () => {
    const committed = fs.readFileSync(path.join(UI_DIR, 'tokens.css'), 'utf8')
    expect(committed).toBe(generateTokensCss())
  })

  it('pins the semantic custom-property names the milestone names', () => {
    const css = generateTokensCss()
    for (const name of ['--vx-surface', '--vx-on-surface', '--vx-accent']) {
      expect(css).toContain(name + ':')
    }
  })

  it('carries all three themes as scoped blocks', () => {
    const css = generateTokensCss()
    expect(css).toMatch(/:root,\s*\[data-vexel-theme='light'\]/)
    expect(css).toMatch(/\[data-vexel-theme='dark'\]/)
    expect(css).toMatch(/\[data-vexel-theme='high-contrast'\]/)
    expect(css).toMatch(/forced-colors/)
  })

  it('carries shadow-tree selectors so adopted sheets theme shadow roots directly', () => {
    const css = generateTokensCss()
    // Inside a shadow tree `:root`/`[data-vexel-theme]` on <html> cannot
    // match, so the adopted sheet needs `:host` (light defaults) and
    // `:host-context(...)` (the html attribute, seen from the host).
    expect(css).toContain(':host-context(')
    expect(css).toMatch(/:host-context\(\[data-vexel-theme='dark'\]\)/)
    expect(css).toMatch(/:host[,\s{]/)
  })
})

describe('M29 — docs/design-tokens.md swatch page (docs-match-code)', () => {
  it('the committed doc equals the generated swatch table', () => {
    const committed = fs.readFileSync(path.join(REPO_ROOT, 'docs/design-tokens.md'), 'utf8')
    expect(committed).toBe(generateTokensDoc())
  })
})
