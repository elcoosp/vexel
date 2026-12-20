/**
 * M140 (milestones/M140.md) — "Upgrade tests for library schema."
 *
 * Scope line pinned here (quoted verbatim):
 *   "Upgrade tests for library schema."
 *
 * The M12 upgrade matrix proved the v0.3.x settings/recents eras; M140
 * closes the same gap for the P4 stores: the thread library (M108) and
 * its sibling intelligence-suite envelopes, upgraded across eras over
 * the REAL `createVexelStores` factory — the same aggregate `boot.ts`,
 * the popup, the side panel and the options page boot through — over
 * in-memory port areas, the M12 matrix discipline.
 *
 * Era fidelity (derived from the storage seams, not invented):
 * - pre-M108: the `vexel:thread-library:v1` key does not exist; the first
 *   library build must find the store's empty sealed envelope (never a
 *   crash, never plaintext).
 * - v1 current: a sealed envelope written through the real store reads
 *   back byte-identically (the round-trip a v2.5.0 upgrade relies on).
 * - plaintext corruption: a raw non-envelope value (the M0-era bug class)
 *   is DROPPED to the empty envelope — the M20 sealed-envelope rule
 *   "privacy at rest beats continuity", never resurrected.
 * - corrupt envelope: a version-1 envelope carrying garbage is refused
 *   with the typed `schema-mismatch` code — a crash would strand the
 *   whole library panel on upgrade day.
 * - future version: a v99 envelope (a rolled-forward install) is refused
 *   with `schema-mismatch` — the downgrade-safety contract the M64 drill
 *   established for recents, now proven for the library.
 * - over-budget: an envelope past NAMESPACE_BUDGETS.library is refused
 *   with `quota-exceeded` instead of silently truncating user threads.
 *
 * Never throws; failures are typed rows (the M104 matrix discipline).
 */
import {
  createVexelStores,
  NAMESPACE_BUDGETS,
  type ThreadLibraryEnvelopeV1,
} from '../../../extension/src/storage/namespaces.ts'
import type { StorageAreaLike } from '../../../extension/src/storage/store.ts'

/** One era/corruption leg of the library upgrade matrix. */
export interface LibraryUpgradeLeg {
  id: string
  label: string
  verdict: 'pass' | 'fail'
  detail: string
}

export interface LibraryUpgradeReport {
  legs: LibraryUpgradeLeg[]
  passed: boolean
}

/**
 * A chrome-shaped `StorageAreaLike` over a dump object — the shape
 * `createVexelStores` expects (the aggregate `promisifyChromeArea`s it).
 * Reads and writes mutate the caller's dump so the matrix can plant
 * era payloads and corruption on purpose.
 */
function chromeLikeAreaFromDump(dump: Record<string, unknown>): StorageAreaLike {
  return {
    get(keys, cb) {
      const names = Array.isArray(keys) ? keys : keys === null ? Object.keys(dump) : [keys]
      const items: Record<string, unknown> = {}
      for (const name of names) if (name in dump) items[name] = dump[name]
      cb(items)
    },
    set(items, cb) {
      Object.assign(dump, items)
      cb?.()
    },
    remove(keys, cb) {
      for (const name of Array.isArray(keys) ? keys : [keys]) delete dump[name]
      cb?.()
    },
  }
}

const EMPTY_ENVELOPE: ThreadLibraryEnvelopeV1 = { enc: { iv: '', ct: '' }, updatedAt: 0 }

/** A sealed v1 envelope the way the feature's persistence layer writes it. */
function sealedEnvelope(ct: string, updatedAt: number): ThreadLibraryEnvelopeV1 {
  return { enc: { iv: 'aGVsbG8=', ct }, updatedAt }
}

/** Run one leg, converting a throw into a typed fail row (never throws). */
async function leg(
  id: string,
  label: string,
  body: () => Promise<string>
): Promise<LibraryUpgradeLeg> {
  try {
    const detail = await body()
    return { id, label, verdict: 'pass', detail }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { id, label, verdict: 'fail', detail: `threw: ${message}` }
  }
}

/** Run every library-schema upgrade leg over the real store wiring. */
export async function runLibraryUpgradeMatrix(): Promise<LibraryUpgradeReport> {
  const legs: LibraryUpgradeLeg[] = []
  const key = 'vexel:thread-library:v1'

  // Leg 1 — pre-M108: the key does not exist yet; the first library build
  // must find the store's empty sealed envelope.
  legs.push(
    await leg(
      'pre-m108-absent',
      'Pre-M108 era (no library key) upgrades to the empty envelope',
      async () => {
        const dump: Record<string, unknown> = {}
        const stores = createVexelStores({ local: chromeLikeAreaFromDump(dump) })
        const read = await stores.library.threads.get()
        if (!read.ok) {
          throw new Error(`absent key refused: ${read.code}`)
        }
        if (JSON.stringify(read.value) !== JSON.stringify(EMPTY_ENVELOPE)) {
          throw new Error(
            `absent key did not read as the empty envelope: ${JSON.stringify(read.value)}`
          )
        }
        return 'absent key reads as the empty sealed envelope (enc.iv/ct "") — the M108 store boots clean on upgrade'
      }
    )
  )

  // Leg 2 — v1 current: a sealed envelope written through the real store
  // reads back byte-identically.
  legs.push(
    await leg(
      'v1-roundtrip',
      'A v1 sealed envelope round-trips through the real store',
      async () => {
        const dump: Record<string, unknown> = {}
        const stores = createVexelStores({ local: chromeLikeAreaFromDump(dump) })
        const envelope = sealedEnvelope('c2VhbGVkLXQ=', 1700000000000)
        const written = await stores.library.threads.set(envelope)
        if (!written.ok) {
          throw new Error(`seed write failed: ${written.code}`)
        }
        const read = await stores.library.threads.get()
        if (!read.ok) {
          throw new Error(`round-trip read failed: ${read.code}`)
        }
        if (JSON.stringify(read.value) !== JSON.stringify(envelope)) {
          throw new Error('round-trip read differs from the written envelope')
        }
        return 'sealed v1 envelope written and read back byte-identically through createVexelStores'
      }
    )
  )

  // Leg 3 — plaintext corruption is DROPPED to the empty envelope (the M20
  // rule: privacy at rest beats continuity; plaintext never resurrects).
  legs.push(
    await leg(
      'corrupt-plaintext-dropped',
      'A raw plaintext value is dropped to the empty envelope, never resurrected',
      async () => {
        const dump: Record<string, unknown> = {}
        dump[key] = [{ id: 't1', title: 'legacy plaintext threads' }]
        const stores = createVexelStores({ local: chromeLikeAreaFromDump(dump) })
        const read = await stores.library.threads.get()
        if (!read.ok) {
          throw new Error(`plaintext era refused instead of dropped: ${read.code}`)
        }
        if (JSON.stringify(read.value) !== JSON.stringify(EMPTY_ENVELOPE)) {
          throw new Error('plaintext corruption was not dropped to the empty envelope')
        }
        return 'raw plaintext upgraded to the empty sealed envelope — the M20 sealed-envelope discipline holds'
      }
    )
  )

  // Leg 4 — a corrupt version-1 envelope is refused with a typed code.
  legs.push(
    await leg('corrupt-refused', 'A corrupt v1 envelope is refused with a typed code', async () => {
      const dump: Record<string, unknown> = {}
      dump[key] = { __vexelStore: 1, version: 1, updatedAt: 0, data: { enc: 'garbage' } }
      const stores = createVexelStores({ local: chromeLikeAreaFromDump(dump) })
      const read = await stores.library.threads.get()
      if (read.ok) {
        throw new Error('a corrupt envelope was accepted')
      }
      if (read.code !== 'schema-mismatch') {
        throw new Error(`corrupt envelope refused with ${read.code}, expected schema-mismatch`)
      }
      return 'corrupt v1 envelope refused: schema-mismatch (typed, no crash, no partial read)'
    })
  )

  // Leg 5 — a future-version envelope is refused (downgrade safety).
  legs.push(
    await leg(
      'future-version-refused',
      'A future-version envelope is refused (rollback safety)',
      async () => {
        const dump: Record<string, unknown> = {}
        dump[key] = { __vexelStore: 1, version: 99, updatedAt: 0, data: sealedEnvelope('eA==', 0) }
        const stores = createVexelStores({ local: chromeLikeAreaFromDump(dump) })
        const read = await stores.library.threads.get()
        if (read.ok) {
          throw new Error('a future-version envelope was accepted')
        }
        if (read.code !== 'schema-mismatch') {
          throw new Error(`future version refused with ${read.code}, expected schema-mismatch`)
        }
        return 'future-version (v99) envelope refused: schema-mismatch — the M64 downgrade-safety contract'
      }
    )
  )

  // Leg 6 — an over-budget envelope hits the quota wall.
  legs.push(
    await leg(
      'cap-quota-refused',
      'An envelope past the library byte budget is refused, not truncated',
      async () => {
        const dump: Record<string, unknown> = {}
        const stores = createVexelStores({ local: chromeLikeAreaFromDump(dump) })
        const oversized = sealedEnvelope('eA'.repeat(NAMESPACE_BUDGETS.library), 0)
        const written = await stores.library.threads.set(oversized)
        if (written.ok) {
          throw new Error('an over-budget envelope was accepted')
        }
        if (written.code !== 'quota-exceeded') {
          throw new Error(`over-budget write refused with ${written.code}, expected quota-exceeded`)
        }
        return `over-budget envelope refused: quota-exceeded at the ${NAMESPACE_BUDGETS.library} byte budget (no silent truncation)`
      }
    )
  )

  const passed = legs.every((l) => l.verdict === 'pass')
  return { legs, passed }
}
