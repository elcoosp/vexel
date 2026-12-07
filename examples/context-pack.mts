/**
 * M45 example — context packs (@vexel/core).
 *
 * The same pack seam the bridge exposes at /v1/packs (save → attach →
 * freshness) runs here with an in-memory hash io: create a pack from a
 * selection, map it to the M43 planner input ("re-attaching reproduces
 * the same selection rules"), attach a content-hash snapshot, edit a
 * file and watch the freshness indicator flip to stale with the >20%
 * confirm flag from the plan's risk mitigation.
 *
 * Run: node examples/context-pack.mts
 */
import {
  attachPackSnapshot,
  computePackFreshness,
  createContextPack,
  exportContextPack,
  packToPlanInput,
  parseContextPack,
} from '../packages/core/src/index.ts'
import { fnv1a64Hex } from '../packages/core/src/index.ts'

const FILES: Record<string, string> = {
  'src/auth/login.ts': 'export const login = () => "auth"\n',
  'src/auth/session.ts': 'export const session = () => "sess"\n',
  'src/auth/session.test.ts': 'test("session", () => {})\n',
}
const io = {
  hash: async (rel: string) => (FILES[rel] === undefined ? null : fnv1a64Hex(FILES[rel] ?? rel)),
}

// 1. Create: a named pack over the auth review selection.
const pack = createContextPack(
  {
    name: 'Auth Review',
    description: 'Everything the login review needs.',
    selections: ['src/auth/login.ts', 'src/auth/session.ts'],
    includeGlobs: ['src/auth/**'],
    excludeGlobs: ['**/*.test.ts'],
    budgetTokens: 2000,
    skills: ['explain-code'],
  },
  '2027-10-14T09:00:00.000Z'
)
console.log('pack:', pack.id, '|', pack.selections.join(', '))

// 2. Re-attach: the pack maps onto the M43 planner input — the same
//    selection rules every time (the export → parse round-trip is what a
//    team share file rides).
const restored = parseContextPack(exportContextPack(pack))
const plan = packToPlanInput(restored, { budgetTokens: 60_000 })
console.log('plan rules:', plan.selections, '| budget', plan.budgetTokens, '| label', plan.label)

// 3. Attach: stamp the current content hashes as the freshness baseline.
const hashes: Record<string, string> = {}
for (const rel of pack.selections) hashes[rel] = (await io.hash(rel)) ?? ''
const attached = attachPackSnapshot(pack, hashes, '2027-10-14T10:00:00.000Z')
console.log('fresh:', JSON.stringify(await computePackFreshness(attached, io)))

// 4. A file changes → stale; the 20% confirm bar forces confirmation.
FILES['src/auth/login.ts'] = 'export const login = () => "auth-v2"\n'
console.log('stale:', JSON.stringify(await computePackFreshness(attached, io)))
