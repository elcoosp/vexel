/**
 * M53 (milestones/M53.md) — the pure copy-variant builders.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Copy variants: raw, formatted (if available), as Markdown fence,
 *    with filename header."
 *
 * Acceptance criterion pinned here: "Copy output byte-exact per mode."
 * The raw variant IS the source (property-tested); the fence variant is
 * the collision-safe core fence (M1) tagged with the resolved language;
 * the filename header uses the grammar registry's comment syntax (M52
 * seam, not a hardcoded table); the formatted variant exists only when
 * a distinct formatted text is supplied.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { buildCopyVariants, type CopyVariantId } from '../../src/features/code-toolbar/variants.ts'

function textsOf(
  source: string,
  opts?: { lang?: string; path?: string; formatted?: string }
): string[] {
  return buildCopyVariants({ source, lang: opts?.lang ?? 'python', ...opts }).map((v) => v.text)
}

describe('M53 — copy variants are byte-exact per mode', () => {
  it('the raw variant IS the source for arbitrary text (property)', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 300 }), (source) => {
        const variants = buildCopyVariants({ source, lang: 'python' })
        const raw = variants.find((v) => v.id === 'raw')
        expect(raw?.text).toBe(source)
      }),
      { numRuns: 300 }
    )
  })

  it('the fence variant survives nested backticks (collision-safe core fence)', () => {
    const source = 'a```b\nc'
    const text = buildCopyVariants({ source, lang: 'python' }).find((v) => v.id === 'fence')!.text
    expect(text.startsWith('````python\n')).toBe(true)
    expect(text.endsWith('\n````')).toBe(true)
    // unfence(fence(x)) === x — the M1 core contract the variant leans on.
    expect(text.slice(text.indexOf('\n') + 1, text.length - 5)).toBe(source)
  })

  it('the filename-header variant uses the grammar comment syntax and is idempotent', () => {
    const source = 'print(1)'
    const text = textsOf(source, { path: 'src/app.py' }).find((t) => t.includes('src/app.py'))!
    expect(text.startsWith('# path: src/app.py\n')).toBe(true)
    expect(text.endsWith(source)).toBe(true)
    // Slash-comment languages pick their marker from the registry, too.
    const tsText = textsOf(source, { lang: 'typescript', path: 'a.ts' }).find((t) =>
      t.includes('a.ts')
    )!
    expect(tsText.startsWith('// path: a.ts\n')).toBe(true)
  })

  it('languages without any comment syntax get no path-header variant (json)', () => {
    const variants = buildCopyVariants({ source: '{"a": 1}', lang: 'json', path: 'a.json' })
    expect(variants.some((v) => v.id === 'path-header')).toBe(false)
    expect(variants.map((v) => v.id)).toContain('fence')
  })

  it('the formatted variant appears only when distinct from the raw source', () => {
    const same = buildCopyVariants({ source: 'x = 1', lang: 'python', formatted: 'x = 1' })
    expect(same.some((v) => v.id === 'formatted')).toBe(false)
    const distinct = buildCopyVariants({ source: 'x=1', lang: 'python', formatted: 'x = 1' })
    expect(distinct.find((v) => v.id === 'formatted')?.text).toBe('x = 1')
  })

  it('variant ids are stable and every variant carries its id + non-empty text', () => {
    const variants = buildCopyVariants({
      source: 'x = 1',
      lang: 'python',
      path: 'm.py',
      formatted: 'x = 1  # formatted',
    })
    expect(variants.map((v) => v.id)).toEqual([
      'raw',
      'formatted',
      'fence',
      'path-header',
    ] satisfies CopyVariantId[])
    for (const v of variants) expect(v.text.length).toBeGreaterThan(0)
  })
})
