/**
 * M75 (milestones/M75.md) — the companion audit store.
 *
 * "Append-only log with per-entry hash chain and rotation; stored by the
 * companion with 0600 permissions." The daemon keeps one store per state
 * dir (`audit.jsonl`, 0600 — the trust.json/policy.json discipline): every
 * audited action appends one hash-chained entry, the file rotates at
 * rotationBytes (one kept generation, `.1`), the chain resumes across
 * restarts (load = rotated generation + current file), and verify-chain
 * recomputes the whole chain — an edited line on disk breaks it at that
 * seq. Retention settings (sidecar `audit.settings.json`, 0600) trim the
 * newest-kept entries in memory and on disk; seqs never reuse, so the
 * chain stays contiguous after a trim.
 *
 * The store keeps a bounded in-memory index (maxMemEntries, default the
 * M75 viewer's 100k bar) — tail filters and the JSONL export answer from
 * memory without touching the disk hot path.
 */
import fs from 'node:fs'
import path from 'node:path'
import {
  AUDIT_GENESIS,
  buildAuditEntry,
  parseAuditJsonl,
  planRetention,
  rebaseAuditChain,
  serializeAuditJsonl,
  verifyAuditChain,
  type AuditActor,
  type AuditEntry,
  type AuditOutcome,
} from '@vexel/core'
import type { CompanionEventBroker } from './events.ts'

export interface AuditEntryInputWire {
  actor: AuditActor
  capability: string
  action?: string
  target: string
  outcome: AuditOutcome
  durationMs?: number
  thread?: string
  detail?: string
}

export interface AuditTailQuery {
  limit?: number
  capability?: string
  actor?: string
  outcome?: string
  thread?: string
  /** Substring match over target + action (the viewer's text filter). */
  q?: string
}

export interface AuditRetention {
  maxEntries?: number
  maxAgeDays?: number
}

export interface AuditStore {
  append(input: AuditEntryInputWire): Promise<AuditEntry>
  tail(query?: AuditTailQuery): Promise<{ entries: AuditEntry[]; total: number }>
  exportJsonl(query?: AuditTailQuery): Promise<string>
  verifyChain(): Promise<{ ok: boolean; brokenAt?: number; reason?: string }>
  retention(): AuditRetention
  setRetention(settings: AuditRetention): Promise<void>
  /** Entries currently held in memory (bounded by maxMemEntries). */
  size(): number
  /** True when the persisted log contained an unreadable line. */
  readonly corrupt: boolean
}

export interface AuditStoreOptions {
  /** Persist to this file; `null` keeps the log in memory (tests). */
  file?: string | null
  /** Rotate when the current file exceeds this many bytes (default 4 MiB). */
  rotationBytes?: number
  /** Memory index cap (default 100_000 — the M75 viewer bar). */
  maxMemEntries?: number
  /** The daemon event broker — every append emits `audit.appended`. */
  events?: CompanionEventBroker
}

const DEFAULT_ROTATION_BYTES = 4 * 1024 * 1024
const DEFAULT_MEM_ENTRIES = 100_000

function matchesQuery(entry: AuditEntry, query: AuditTailQuery): boolean {
  if (query.capability !== undefined && entry.capability !== query.capability) return false
  if (query.actor !== undefined && entry.actor !== query.actor) return false
  if (query.outcome !== undefined && entry.outcome !== query.outcome) return false
  if (query.thread !== undefined && entry.thread !== query.thread) return false
  if (query.q !== undefined && query.q !== '') {
    const needle = query.q.toLowerCase()
    const hay = (entry.target + ' ' + entry.action).toLowerCase()
    if (!hay.includes(needle)) return false
  }
  return true
}

export function createAuditStore(opts: AuditStoreOptions | string | null = {}): AuditStore {
  const resolved: AuditStoreOptions =
    typeof opts === 'string' || opts === null ? { file: opts } : opts
  const file = resolved.file === undefined ? null : resolved.file
  const rotationBytes = resolved.rotationBytes ?? DEFAULT_ROTATION_BYTES
  const maxMemEntries = resolved.maxMemEntries ?? DEFAULT_MEM_ENTRIES
  const events = resolved.events

  let entries: AuditEntry[] = []
  let nextSeq = 1
  let prevHash = AUDIT_GENESIS
  let corrupt = false
  let retentionSettings: AuditRetention = {}
  /** First seq not yet rotated to `.1` (compaction rewrites only these). */
  let diskStartSeq = 1

  const settingsFile = file !== null ? file + '.settings.json' : null
  if (settingsFile !== null) {
    try {
      const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as Record<string, unknown>
      const parsed: AuditRetention = {}
      if (typeof raw.maxEntries === 'number') parsed.maxEntries = raw.maxEntries
      if (typeof raw.maxAgeDays === 'number') parsed.maxAgeDays = raw.maxAgeDays
      retentionSettings = parsed
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') corrupt = true
    }
  }

  if (file !== null) {
    // Resume the chain across rotation: the kept generation (.1) precedes
    // the current file — unless the current file is a post-compaction
    // rewrite whose seqs supersede the rotated generation. A line that no
    // longer parses truncates the load at that point and flags corrupt —
    // verify-chain reports the break, the store never silently rewrites
    // history.
    const readGen = (candidate: string): AuditEntry[] => {
      const out: AuditEntry[] = []
      const lines = fs.readFileSync(candidate, 'utf8').split('\n')
      for (const line of lines) {
        if (line.trim() === '') continue
        try {
          const [entry] = parseAuditJsonl(line)
          if (!entry) continue
          out.push(entry)
        } catch {
          corrupt = true
          break
        }
      }
      return out
    }
    const current = fs.existsSync(file) ? readGen(file) : []
    const rotated = fs.existsSync(file + '.1') ? readGen(file + '.1') : []
    const superseded =
      current.length > 0 &&
      rotated.length > 0 &&
      current[0]!.seq <= rotated[rotated.length - 1]!.seq
    if (superseded) {
      entries = current
    } else {
      entries = [...rotated, ...current]
    }
    const last = entries[entries.length - 1]
    if (last) {
      prevHash = last.hash
      nextSeq = last.seq + 1
    }
    // Compaction rewrites only the current generation: everything the
    // rotated `.1` already holds stays there.
    diskStartSeq = superseded ? current[0]!.seq : nextSeq
  }

  const rewrite = (): void => {
    if (file === null) return
    const dir = path.dirname(file)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const keep = entries.filter((e) => e.seq >= diskStartSeq)
    const tmp = path.join(dir, '.audit.jsonl.tmp')
    fs.writeFileSync(tmp, serializeAuditJsonl(keep), { mode: 0o600 })
    fs.renameSync(tmp, file)
  }

  const applyRetention = async (): Promise<void> => {
    if (retentionSettings.maxEntries === undefined && retentionSettings.maxAgeDays === undefined) {
      return
    }
    const plan = planRetention(entries, { ...retentionSettings })
    if (plan.dropped > 0) {
      // Compaction re-anchors the chain at the oldest kept entry: the kept
      // window is internally verifiable, the dropped window is gone by
      // design (the seqs never reuse).
      entries = await rebaseAuditChain(plan.keep)
      rewrite()
    }
  }

  return {
    async append(input: AuditEntryInputWire): Promise<AuditEntry> {
      const entry = await buildAuditEntry(input, { seq: nextSeq, prevHash })
      nextSeq += 1
      prevHash = entry.hash
      entries.push(entry)
      if (entries.length > maxMemEntries) {
        entries = entries.slice(entries.length - maxMemEntries)
      }
      if (file !== null) {
        const dir = path.dirname(file)
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        if (!fs.existsSync(file)) {
          fs.writeFileSync(file, '', { mode: 0o600 })
        }
        fs.appendFileSync(file, JSON.stringify(entry) + '\n')
        if (fs.statSync(file).size > rotationBytes) {
          // Rotation cumulates: the current window appends to `.1` (the
          // older generation stays contiguous for the restart resume) and
          // the current file truncates. Retention compaction bounds the
          // total; seqs never reuse.
          fs.appendFileSync(file + '.1', fs.readFileSync(file))
          fs.writeFileSync(file, '', { mode: 0o600 })
        }
      }
      applyRetention().catch(() => {
        // Retention compaction must never break an append; the next append
        // retries the trim with the same settings.
      })
      events?.emit('audit.appended', {
        seq: entry.seq,
        action: entry.action,
        outcome: entry.outcome,
      })
      return entry
    },
    async tail(query: AuditTailQuery = {}) {
      const filtered = entries.filter((e) => matchesQuery(e, query))
      const limit =
        typeof query.limit === 'number' && query.limit > 0
          ? Math.floor(query.limit)
          : filtered.length
      return {
        entries: filtered
          .slice(-limit)
          .reverse()
          .map((e) => ({ ...e })),
        total: filtered.length,
      }
    },
    async exportJsonl(query: AuditTailQuery = {}) {
      return serializeAuditJsonl(entries.filter((e) => matchesQuery(e, query)))
    },
    async verifyChain() {
      return await verifyAuditChain(entries)
    },
    retention(): AuditRetention {
      return { ...retentionSettings }
    },
    async setRetention(settings: AuditRetention): Promise<void> {
      retentionSettings = { ...retentionSettings, ...settings }
      if (settings.maxEntries === undefined && settings.maxAgeDays === undefined) {
        retentionSettings = {}
      }
      if (settingsFile !== null) {
        const dir = path.dirname(settingsFile)
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        const tmp = path.join(dir, '.audit.settings.tmp')
        fs.writeFileSync(tmp, JSON.stringify(retentionSettings, null, 2) + '\n', { mode: 0o600 })
        fs.renameSync(tmp, settingsFile)
      }
      await applyRetention()
    },
    size(): number {
      return entries.length
    },
    get corrupt(): boolean {
      return corrupt
    },
  }
}
