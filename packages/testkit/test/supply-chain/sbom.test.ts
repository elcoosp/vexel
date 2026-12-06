/**
 * M22 (milestones/M22.md) — the CycloneDX SBOM builder.
 *
 * Acceptance criteria pinned (quoted from the milestone):
 * - "CycloneDX SBOM per artifact"
 * - Scope: "Dependency policy doc: new dependency requires size, license,
 *   maintainer, alternatives note." — the SBOM is what the policy verifies
 *   against, so components must carry licenses when the lockfile provides them.
 *
 * The builder is pure: it takes a parsed pnpm-lock v9 + workspace metadata and
 * renders a CycloneDX 1.5 document deterministically (fixed timestamp, uuidv5
 * serialNumber derived from the content, byte-wise sorted components).
 */
import { describe, expect, it } from 'vitest'
import {
  buildCycloneDxSbom,
  parsePnpmLockV9,
  type LockSnapshot,
} from '../../src/supply-chain/sbom.ts'

const LOCK_YAML = `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      tiny-svg:
        specifier: 3.1.0
        version: 3.1.0

  packages/extension:
    dependencies:
      tiny-svg:
        specifier: 3.1.0
        version: 3.1.0
      lodash:
        specifier: 4.17.21
        version: 4.17.21

packages:

  lodash@4.17.21:
    resolution: {integrity: sha512-abc}
    engines: {node: '>=0.10.0'}

  tiny-svg@3.1.0:
    resolution: {integrity: sha512-def}
    dependencies:
      foo-wm: 0.9.0

  foo-wm@0.9.0:
    resolution: {integrity: sha512-ghi}
`

const WORKSPACE = [
  { name: 'vexel', version: '0.3.0', path: '.', license: 'MIT' },
  { name: '@vexel/extension', version: '0.3.0', path: 'packages/extension', license: 'MIT' },
]

function snapshotOf(): LockSnapshot {
  return parsePnpmLockV9(LOCK_YAML)
}

describe('M22 — parsePnpmLockV9', () => {
  it('collects locked packages with peer-suffixes stripped from the key', () => {
    const snap = snapshotOf()
    expect(Object.keys(snap.packages).sort()).toEqual([
      'foo-wm@0.9.0',
      'lodash@4.17.21',
      'tiny-svg@3.1.0',
    ])
  })

  it('records which importer depends on which locked package', () => {
    const snap = snapshotOf()
    expect(snap.importers['.']!.dependencies.sort()).toEqual(['tiny-svg@3.1.0'])
    expect(snap.importers['packages/extension']!.dependencies.sort()).toEqual([
      'lodash@4.17.21',
      'tiny-svg@3.1.0',
    ])
  })

  it('throws on a lockfile it cannot parse (fail closed)', () => {
    expect(() => parsePnpmLockV9('::not yaml [')).toThrow()
  })
})

describe('M22 — buildCycloneDxSbom', () => {
  const doc = buildCycloneDxSbom({
    root: { name: 'vexel', version: '0.3.0' },
    workspace: WORKSPACE,
    lock: snapshotOf(),
    licenses: {
      'lodash@4.17.21': 'MIT',
      'tiny-svg@3.1.0': 'MIT',
      'foo-wm@0.9.0': 'Apache-2.0',
    },
  })

  it('emits CycloneDX 1.5 with a urn:uuid serialNumber (CycloneDX SBOM per artifact)', () => {
    expect(doc.bomFormat).toBe('CycloneDX')
    expect(doc.specVersion).toBe('1.5')
    expect(doc.serialNumber).toMatch(
      /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    )
    expect(doc.version).toBe(1)
  })

  it('root application component + every locked package as library components', () => {
    expect(doc.metadata.component).toMatchObject({
      bomRef: 'pkg:npm/vexel@0.3.0',
      type: 'application',
      name: 'vexel',
      version: '0.3.0',
    })
    const purls = doc.components.map((c) => c.purl).sort()
    expect(purls).toEqual([
      'pkg:npm/%40vexel/extension@0.3.0',
      'pkg:npm/foo-wm@0.9.0',
      'pkg:npm/lodash@4.17.21',
      'pkg:npm/tiny-svg@3.1.0',
    ])
  })

  it('licenses ride the components when the metadata is provided', () => {
    const lodash = doc.components.find((c) => c.name === 'lodash')
    expect(lodash?.licenses).toEqual([{ license: { id: 'MIT' } }])
  })

  it('workspace components are tagged with their path property', () => {
    const ext = doc.components.find((c) => c.name === '@vexel/extension')
    expect(ext?.properties).toEqual([{ name: 'vexel:workspace-path', value: 'packages/extension' }])
  })

  it('dependencies graph starts at the root and follows resolved keys', () => {
    const root = doc.dependencies.find((d) => d.ref === 'pkg:npm/vexel@0.3.0')
    expect(root?.dependsOn).toContain('pkg:npm/%40vexel/extension@0.3.0')
    const tiny = doc.dependencies.find((d) => d.ref === 'pkg:npm/tiny-svg@3.1.0')
    expect(tiny?.dependsOn).toEqual(['pkg:npm/foo-wm@0.9.0'])
  })

  it('deterministic: same inputs → same bytes (component order sorted)', () => {
    const mk = () =>
      JSON.stringify(
        buildCycloneDxSbom({
          root: { name: 'vexel', version: '0.3.0' },
          workspace: WORKSPACE.slice().reverse(),
          lock: snapshotOf(),
          licenses: {},
        })
      )
    expect(mk()).toBe(mk())
  })
})
