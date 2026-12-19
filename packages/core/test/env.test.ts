import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * M1 (milestones/M1.md) — "Create packages/core ... ESM only, no node: or DOM
 * imports (enforced by an ESLint-style test that scans imports)."
 *
 * core is consumed by both the Node bridge and the browser extension, so its
 * runtime import graph must stay environment-agnostic.
 */
const CORE_SRC = path.join(import.meta.dirname, '..', 'src')

function listSourceFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.isFile() && ent.name.endsWith('.ts')) out.push(full)
    }
  }
  walk(CORE_SRC)
  return out
}

/** Strip comments so documentation prose cannot trip the boundary scan. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/**
 * Strip string-literal CONTENTS as well (M174): the scan targets executable
 * references, and inert strings legitimately carry words like the axe rule
 * id "document-title" (an axe datum, not a DOM access). Prose inside
 * strings must not fail the boundary; real `window.` / `document.` calls
 * stay outside strings and keep failing it.
 */
function stripStrings(src: string): string {
  return src.replace(/'[^'\n]*'|"[^"\n]*"/g, "''").replace(/`[^`]*`/g, '``')
}

describe('core boundary — environment-agnostic imports', () => {
  it('every core module imports no node: builtins and only relative modules', () => {
    const files = listSourceFiles()
    expect(files.length).toBeGreaterThan(0)
    const violations: string[] = []
    for (const file of files) {
      const src = fs.readFileSync(file, 'utf8')
      const imports = [...src.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1])
      for (const spec of imports) {
        if (spec.startsWith('node:')) violations.push(`${file}: node import ${spec}`)
        if (!spec.startsWith('.')) violations.push(`${file}: non-relative import ${spec}`)
      }
    }
    expect(violations).toEqual([])
  })

  it('core modules reference no DOM-only globals', () => {
    const domGlobals = /\b(document|window|indexedDB|localStorage|navigator)\b/
    const violations: string[] = []
    for (const file of listSourceFiles()) {
      const src = stripStrings(stripComments(fs.readFileSync(file, 'utf8')))
      const m = domGlobals.exec(src)
      if (m) violations.push(`${file}: DOM global ${m[0]}`)
    }
    expect(violations).toEqual([])
  })

  it('package manifest declares sideEffects:false and a single zero-dep entrypoint', () => {
    const pkg: { sideEffects?: boolean; dependencies?: unknown; exports?: unknown } = JSON.parse(
      fs.readFileSync(path.join(CORE_SRC, '..', 'package.json'), 'utf8')
    )
    expect(pkg.sideEffects).toBe(false)
    expect(pkg.dependencies).toBeUndefined()
    expect(pkg.exports).toEqual({ '.': './src/index.ts' })
  })
})
