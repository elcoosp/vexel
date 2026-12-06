/**
 * M24 (milestones/M24.md) — the palette's stale-while-revalidate cache.
 *
 * "Palette uses stale-while-revalidate with the last index." / "Palette
 * opens instantly from cache."
 *
 * The last metadata list returned by `skills.list` (names, descriptions,
 * lengths, quarantine state — never skill content) is mirrored in memory
 * and persisted through the versioned storage facade (M3) under the
 * `cache` namespace, so the palette renders instantly on the next open
 * and reconciles against the bridge in the background. The known M24 risk
 * ("stale cache shows removed skills") is mitigated at the consumer: the
 * wire revalidation always lands afterwards and replaces the render.
 *
 * PRIV-02 (M0.2): extension storage ONLY — no page-origin writes.
 */
import type { SkillWarning } from '@vexel/core'
import { getVexelStores, type SkillIndexCacheV1 } from '../storage/namespaces'

/** One cached skill: exactly the metadata the list wire carries (M24). */
export interface CachedSkillMeta {
  id: string
  name: string
  description: string
  smartLength: number
  fullLength: number
  refCount: number
  refMeta?: { relPath: string; length: number }[]
  quarantined?: boolean
  warnings?: SkillWarning[]
  receipt?: { repo: string; commit: string; treeHash: string; reviewedAt?: string | null }
  sourceRepo?: string
  installs?: string | number
}

export interface SkillIndexCache {
  fetchedAt: number
  skills: CachedSkillMeta[]
}

const SKILL_INDEX_MAX = 500

function parseCache(raw: unknown): SkillIndexCache | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  if (typeof rec.fetchedAt !== 'number' || !Array.isArray(rec.skills)) return null
  const skills: CachedSkillMeta[] = []
  for (const entry of rec.skills) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const s = entry as Record<string, unknown>
    if (typeof s.id !== 'string' || typeof s.name !== 'string') continue
    skills.push({
      id: s.id,
      name: s.name,
      description: typeof s.description === 'string' ? s.description : '',
      smartLength: typeof s.smartLength === 'number' ? s.smartLength : 0,
      fullLength: typeof s.fullLength === 'number' ? s.fullLength : 0,
      refCount: typeof s.refCount === 'number' ? s.refCount : 0,
      ...(Array.isArray(s.refMeta) ? { refMeta: s.refMeta as CachedSkillMeta['refMeta'] } : {}),
      ...(s.quarantined === true ? { quarantined: true } : {}),
      ...(Array.isArray(s.warnings) ? { warnings: s.warnings as SkillWarning[] } : {}),
      ...(s.receipt && typeof s.receipt === 'object'
        ? { receipt: s.receipt as CachedSkillMeta['receipt'] }
        : {}),
      ...(typeof s.sourceRepo === 'string' ? { sourceRepo: s.sourceRepo } : {}),
      ...(typeof s.installs === 'string' || typeof s.installs === 'number'
        ? { installs: s.installs }
        : {}),
    })
  }
  return { fetchedAt: rec.fetchedAt, skills: skills.slice(0, SKILL_INDEX_MAX) }
}

let mirror: SkillIndexCache | null = null
let hydrated = false

/** Hydrate the in-memory mirror once per context (storage degrade = miss). */
export function initSkillIndexCache(): void {
  if (hydrated) return
  hydrated = true
  try {
    const store = getVexelStores().cache.skillIndex
    void store
      .get()
      .then((res) => {
        if (res.ok && !mirror) mirror = parseCache(res.value)
      })
      .catch(() => {
        // PAT-04 (M5): storage unavailable — the palette just starts cold.
      })
  } catch {
    // In-memory only for this session.
  }
}

/** The last index (possibly stale) or null — synchronous for instant renders. */
export function cachedSkillIndex(): SkillIndexCache | null {
  return mirror
}

/** Persist the fresh index after a successful wire revalidation. */
export function saveSkillIndexCache(skills: CachedSkillMeta[]): void {
  mirror = { fetchedAt: Date.now(), skills: skills.slice(0, SKILL_INDEX_MAX) }
  try {
    void getVexelStores()
      .cache.skillIndex.set(mirror as unknown as SkillIndexCacheV1)
      .then((res) => {
        if (!res.ok) {
          // Quota/schema failures degrade: the in-memory mirror stays
          // authoritative for this session, nothing throws.
          console.warn('[Vexel] Skill index not persisted:', res.code)
        }
      })
  } catch {
    // PAT-04 (M5): storage may be unavailable; memory mirror is enough.
  }
}

/** Test seam: reset the mirror + hydration flag between scenarios. */
export function resetSkillIndexCacheForTests(): void {
  mirror = null
  hydrated = false
}
