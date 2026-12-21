/**
 * M30 guard — every module that CREATES a `<vx-*>` element by tag name must
 * also REGISTER that tag, in the same module or in a module it imports
 * lazily.
 *
 * Why this is not covered by the DOM suites: `@vexel/ui` declares
 * `sideEffects: false`, so a type-only (or otherwise elided) import never
 * carries the primitive's `customElements.define` into the production
 * bundle. Test realms evaluate every module (no tree-shaking), so the
 * primitives always exist there while the shipped extension silently
 * renders unknown elements with none of their shadow CSS. This static
 * scan pins the production requirement at the source level:
 *
 *   createElement('vx-button')  ⇒  defineVxElement('vx-button', …)
 *
 * A tag registered in a lazily imported module (notify's toast family)
 * satisfies the rule through the `import('./ui-toast')` edge.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC_DIR = path.resolve(import.meta.dirname, '../../src')

const CREATED = /createElement\('(vx-[a-z-]+)'\)/g
const REGISTERED = /defineVxElement\('(vx-[a-z-]+)'/g
const LAZY_IMPORT = /import\('(\.[^']+)'\)/g

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name)
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p))
    else if (name.endsWith('.ts')) out.push(p)
  }
  return out.sort()
}

function matches(source: string, re: RegExp): Set<string> {
  const out = new Set<string>()
  for (const m of source.matchAll(re)) out.add(m[1])
  return out
}

describe('M30 — vx-* primitives are registered by the modules that create them', () => {
  it('every created tag is registered in the same module or one it imports lazily', () => {
    const files = sourceFiles(SRC_DIR)
    const sources = new Map(files.map((f) => [f, readFileSync(f, 'utf8')]))
    // tag → files registering it
    const registeredIn = new Map<string, Set<string>>()
    for (const [file, source] of sources) {
      for (const tag of matches(source, REGISTERED)) {
        const set = registeredIn.get(tag) ?? new Set<string>()
        set.add(file)
        registeredIn.set(tag, set)
      }
    }
    const violations: string[] = []
    for (const [file, source] of sources) {
      const lazy = new Set<string>([file])
      for (const m of source.matchAll(LAZY_IMPORT)) {
        const resolved = path.resolve(path.dirname(file), m[1])
        for (const candidate of [resolved, resolved + '.ts', path.join(resolved, 'index.ts')]) {
          if (sources.has(candidate)) lazy.add(candidate)
        }
      }
      for (const tag of matches(source, CREATED)) {
        const owners = registeredIn.get(tag) ?? new Set<string>()
        if (![...owners].some((owner) => lazy.has(owner))) {
          violations.push(
            `${path.relative(SRC_DIR, file)} creates <${tag}> but no module it loads registers it ` +
              `(add defineVxElement('${tag}', <the class>) next to the import)`
          )
        }
      }
    }
    expect(violations).toEqual([])
  })
})
