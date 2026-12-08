/**
 * formatter-service — the v2 formatter seam (M57).
 *
 * M57 (milestones/M57.md): "Rebuild formatting as a service with a
 * concurrency queue, content-hash cache, deadline budgets, process-group
 * kills, exit-code taxonomy and workspace-aware configuration." The
 * process layer stays in `formatter.ts` (the native chain over
 * stdin/stdout); this module adds the service properties around it:
 *
 * - Queue with concurrency 2 (quoted acceptance: "Parallel 50 requests
 *   never exceed 2 processes") — the fallback chain of a request runs
 *   inside one slot, so concurrency counts real formatter processes.
 * - LRU cache keyed by `sha256(lang|code|tool-version|config-hash)` —
 *   the tool version is captured once per binary (`--version`, cached),
 *   so a tool upgrade invalidates entries. Only successful formats are
 *   cached; failures are never cached forever (the BUG-17 lesson).
 * - Per-request deadline budgets shared across the fallback chain
 *   (BUG-33 lineage, quoted scope: "per-request deadline shared across
 *   fallback chain").
 * - `format` vs `fix` modes: autofix runs only on explicit request.
 *
 * Pure Node: `node:crypto` for the content hash — this file lives in the
 * bridge, not in the zero-dep core.
 */
import { createHash } from 'node:crypto'

import {
  formatCodeWithNativeTool,
  getCandidateSpecs,
  resolveFirstAvailable,
  resolveTargetExtension,
  safeFilenameHint,
  classifyExit,
  resetBinaryPathCacheForTests,
  resetToolVersionCacheForTests,
  windowsTreeKillArgs,
  type FormatResult,
  type FormatRunOptions,
} from './formatter.ts'

export {
  formatCodeWithNativeTool,
  getCandidateSpecs,
  resolveTargetExtension,
  safeFilenameHint,
  classifyExit,
  resetBinaryPathCacheForTests,
  resetToolVersionCacheForTests,
  windowsTreeKillArgs,
}
export type { FormatResult, FormatRunOptions }

export interface FormatterRequest {
  code: string
  lang: string
  filenameHint?: string
  /** Autofix only on explicit request (M57). */
  mode?: 'format' | 'fix'
  /** Per-request deadline budget shared across the fallback chain. */
  deadlineMs?: number
  /** Quoted scope: "Spawn in temp cwd or workspace root by explicit policy". */
  spawnPolicy?: 'temp-cwd' | 'workspace-root'
  /** Absolute workspace root for `spawnPolicy: 'workspace-root'`. */
  workspaceRoot?: string
}

export type FormatterResponse = FormatResult & { cached?: boolean }

export interface FormatterServiceMetrics {
  /** Cache hits (the acceptance measures the hit RATE over hits+misses). */
  hits: number
  misses: number
  evictions: number
  /** Requests waiting for a queue slot right now. */
  queued: number
  /** Formatter chains running right now (≤ concurrency). */
  inFlight: number
  /** High-water mark of concurrent formatter chains. */
  maxInFlight: number
  /** Current cache entry count. */
  cacheSize: number
}

export interface FormatterServiceOptions {
  /** Queue width — M57 pins the default at 2. */
  concurrency?: number
  /** LRU entry cap (default 128; entries are full FormatResults). */
  cacheMaxEntries?: number
  /** Default per-request deadline (ms); the route layer passes 8500. */
  deadlineMs?: number
}

export interface FormatterService {
  format(request: FormatterRequest): Promise<FormatterResponse>
  metrics(): FormatterServiceMetrics
  clearCache(): void
}

interface CacheEntry {
  result: FormatterResponse
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

/**
 * The cache key, exactly the quoted shape:
 * `sha256(lang|code|tool-version|config-hash)`. `configHash` covers the
 * request configuration that changes the tool's behavior (mode, resolved
 * extension, safe filename hint).
 */
export function computeFormatterCacheKey(parts: {
  lang: string
  code: string
  toolVersion: string
  configHash: string
}): string {
  return sha256(parts.lang + '|' + parts.code + '|' + parts.toolVersion + '|' + parts.configHash)
}

/**
 * Create the M57 formatter service. The returned service is stateful (the
 * LRU cache and the queue live in the closure); the bridge route table
 * shares ONE instance across requests.
 */
export function createFormatterService(options: FormatterServiceOptions = {}): FormatterService {
  const concurrency = Math.max(1, options.concurrency ?? 2)
  const cacheMaxEntries = Math.max(1, options.cacheMaxEntries ?? 128)
  const defaultDeadlineMs = options.deadlineMs ?? 8_500

  const cache = new Map<string, CacheEntry>()
  const waiting: Array<(slot: () => void) => void> = []
  let inFlight = 0
  let maxInFlight = 0
  let hits = 0
  let misses = 0
  let evictions = 0

  const cacheGet = (key: string): CacheEntry | null => {
    const entry = cache.get(key)
    if (!entry) return null
    // LRU touch: re-insert so iteration order is oldest-first.
    cache.delete(key)
    cache.set(key, entry)
    return entry
  }

  const cachePut = (key: string, result: FormatterResponse): void => {
    cache.set(key, { result })
    while (cache.size > cacheMaxEntries) {
      const oldest = cache.keys().next().value
      if (oldest === undefined) break
      cache.delete(oldest)
      evictions += 1
    }
  }

  // Queue invariant: `inFlight` changes ONLY in tryAcquire/pump/release —
  // synchronously, so concurrent submissions can never over-admit past
  // `concurrency` (quoted acceptance: "Parallel 50 requests never exceed 2
  // processes" — measured by the fake tools in the test, not just here).
  const releaseSlot = (): void => {
    inFlight -= 1
    pump()
  }

  const pump = (): void => {
    const next = waiting.shift()
    if (!next) return
    inFlight += 1
    if (inFlight > maxInFlight) maxInFlight = inFlight
    next(releaseSlot)
  }

  const tryAcquire = (): (() => void) | null => {
    if (inFlight >= concurrency) return null
    inFlight += 1
    if (inFlight > maxInFlight) maxInFlight = inFlight
    return releaseSlot
  }

  const acquireSlot = async (): Promise<() => void> => {
    const slot = tryAcquire()
    if (slot) return slot
    return new Promise((resolve) => {
      waiting.push(resolve)
    })
  }

  const unavailable = (code: string): FormatterResponse => ({
    ok: true,
    status: 'unavailable',
    formatted: code,
    engine: 'fallback',
  })

  const service: FormatterService = {
    format: async (request: FormatterRequest): Promise<FormatterResponse> => {
      const deadlineMs = request.deadlineMs ?? defaultDeadlineMs
      if (!request.code.trim()) {
        return { ok: true, status: 'empty', formatted: request.code, engine: 'empty' }
      }
      const ext = resolveTargetExtension(request.lang, request.filenameHint)
      // No tool for this extension → nothing can be cached yet either; the
      // BUG-17 TTL re-check keeps "installed after start" working upstream.
      const available = await resolveFirstAvailable(ext, request.mode)
      if (!available) return unavailable(request.code)

      const configHash = sha256(
        [request.mode ?? 'auto', ext, safeFilenameHint(request.filenameHint, ext)].join('|')
      )
      const key = computeFormatterCacheKey({
        lang: ext,
        code: request.code,
        toolVersion: available.version,
        configHash,
      })
      const cached = cacheGet(key)
      if (cached) {
        hits += 1
        return { ...cached.result, cached: true }
      }
      misses += 1
      const runOpts: FormatRunOptions = {
        ...(request.mode ? { mode: request.mode } : {}),
        ...(request.spawnPolicy ? { spawnPolicy: request.spawnPolicy } : {}),
        ...(request.workspaceRoot ? { workspaceRoot: request.workspaceRoot } : {}),
      }
      const release = await acquireSlot()
      try {
        const result = await formatCodeWithNativeTool(
          request.code,
          request.lang,
          request.filenameHint,
          deadlineMs,
          runOpts
        )
        // Only successful formats are cached — failures are never cached
        // forever (BUG-17 lineage), and a `timeout` may succeed on a warm run.
        if (result.status === 'formatted') {
          cachePut(key, result)
        }
        return { ...result, cached: false }
      } finally {
        release()
      }
    },
    metrics: (): FormatterServiceMetrics => ({
      hits,
      misses,
      evictions,
      queued: waiting.length,
      inFlight,
      maxInFlight,
      cacheSize: cache.size,
    }),
    clearCache: (): void => {
      cache.clear()
    },
  }
  return service
}

let sharedService: FormatterService | null = null

/** The bridge-wide service instance (the route table's seam). */
export function getSharedFormatterService(): FormatterService {
  if (!sharedService) sharedService = createFormatterService({ concurrency: 2 })
  return sharedService
}
