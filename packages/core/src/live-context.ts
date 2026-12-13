/**
 * live-context — the M100 core layer: watch files and re-attach diffs.
 *
 * M100 (milestones/M100.md): "Subscribe to files/packs and offer one-click
 * update attachments or send-only-the-diff for changed files during an
 * ongoing conversation."
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "Subscription registry tied to thread and pack." — the bounded
 *     `vexel.live-subs/v1` registry (max 64 threads): per-thread relPath +
 *     pack subscriptions, the hash of the LAST ATTACHED version per path,
 *     and the per-thread mute. Metadata only — paths and content hashes,
 *     never file content (the M91 ledger precedent).
 *   - "Change detection and diff computation vs last attached version." —
 *     `planLiveNudges` consumes the M70 watcher batch shape
 *     (`{relPath, kind, hash}`), consults the registry, and never nudges
 *     for deny-matched paths (the ignore matcher rides the same
 *     `compileGitignore` machinery the watcher uses), hash-identical
 *     paths, or muted threads. Detection is per-thread and pure.
 *   - "Delta format with explicit headers." — `computeLineDelta` emits
 *     `### Delta: <relPath>` over unified hunks (`@@ -a,b +c,d @@` with
 *     ` '/'-'/'+'` lines); `applyLineDelta` parses it back and refuses
 *     anything malformed — the property "Delta attachments reproduce
 *     current file when applied to the old version" is pinned by the
 *     generated-pairs test.
 *   - "Respect budgets and scans." — inputs past LIVE_DELTA_MAX_LINES
 *     refuse honestly (the caller falls back to a FULL re-attach instead
 *     of shipping a truncated — and therefore lying — delta); the composed
 *     attachment rides the M18 secret policy (`applySecretPolicy`) and the
 *     token estimate.
 *
 * ROADMAP.md §14 / M100 acceptance criteria:
 *   - "Delta attachments reproduce current file when applied to the old
 *     version." — structural: the delta carries FULL new-line content per
 *     hunk; apply reconstructs byte-for-byte or refuses.
 *   - "Nudges appear within 2 s of change." — `NUDGE_DEADLINE_MS` pins the
 *     budget; emission is synchronous with the watcher batch handling (the
 *     companion host calls `planLiveNudges` and publishes in one tick).
 *   - "No nudge for ignored files." — the matcher filters the batch BEFORE
 *     the registry is consulted.
 *
 * Pure, zero-dependency on node/browser APIs (the boring-core bar): the
 * same planners run in the companion host, in tests and in examples.
 */
import { fence } from './fence.ts'
import { applySecretPolicy, type SecretMode } from './secrets.ts'
import { estimateTokens } from './tokens.ts'
import type { GitignoreMatcher } from './ignore.ts'

// ---------------------------------------------------------------------------
// The subscription registry (bounded, metadata-only, fail-closed parse)
// ---------------------------------------------------------------------------

export const LIVE_SUBS_SCHEMA = 'vexel.live-subs/v1'
/** The registry cap — subscribing past the cap evicts the oldest thread. */
export const LIVE_MAX_THREADS = 64

export interface LiveSubscription {
  readonly threadKey: string
  readonly relPaths: readonly string[]
  readonly packs: readonly string[]
  /** relPath → content hash of the LAST ATTACHED version (metadata only). */
  readonly versions: Readonly<Record<string, string>>
  readonly muted: boolean
  readonly updatedAt: number
}

export interface LiveRegistry {
  readonly subs: Readonly<Record<string, LiveSubscription>>
}

export function emptyLiveRegistry(): LiveRegistry {
  return { subs: {} }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

/** Subscribe one thread to paths + packs (pure; evicts the oldest at the cap). */
export function subscribeLive(
  registry: LiveRegistry,
  threadKey: string,
  relPaths: readonly string[],
  packs: readonly string[],
  nowMs: number
): LiveRegistry {
  const existing = registry.subs[threadKey]
  const subs: Record<string, LiveSubscription> = { ...registry.subs }
  subs[threadKey] = {
    threadKey,
    relPaths: [...relPaths],
    packs: [...packs],
    versions: existing?.versions ?? {},
    muted: existing?.muted ?? false,
    updatedAt: nowMs,
  }
  const keys = Object.keys(subs)
  if (keys.length > LIVE_MAX_THREADS) {
    keys
      .sort((a, b) => (subs[a]?.updatedAt ?? 0) - (subs[b]?.updatedAt ?? 0))
      .slice(0, keys.length - LIVE_MAX_THREADS)
      .forEach((k) => delete subs[k])
  }
  return { subs }
}

export function unsubscribeLive(registry: LiveRegistry, threadKey: string): LiveRegistry {
  const subs = { ...registry.subs }
  delete subs[threadKey]
  return { subs }
}

export function muteThread(
  registry: LiveRegistry,
  threadKey: string,
  muted: boolean
): LiveRegistry {
  const existing = registry.subs[threadKey]
  if (existing === undefined) return registry
  return {
    subs: { ...registry.subs, [threadKey]: { ...existing, muted, updatedAt: existing.updatedAt } },
  }
}

/** Record the attached version hash for one path (pure). */
export function recordAttachedVersion(
  registry: LiveRegistry,
  threadKey: string,
  relPath: string,
  hash: string,
  nowMs: number
): LiveRegistry {
  const existing = registry.subs[threadKey]
  if (existing === undefined) return registry
  return {
    subs: {
      ...registry.subs,
      [threadKey]: {
        ...existing,
        versions: { ...existing.versions, [relPath]: hash },
        updatedAt: nowMs,
      },
    },
  }
}

/** Parse the persisted registry fail-closed: any violation → the empty registry. */
export function parseLiveRegistry(raw: string): LiveRegistry {
  if (raw.trim() === '') return emptyLiveRegistry()
  let doc: unknown
  try {
    doc = JSON.parse(raw)
  } catch {
    return emptyLiveRegistry()
  }
  if (!isRecord(doc) || doc['schema'] !== LIVE_SUBS_SCHEMA || !isRecord(doc['subs'])) {
    return emptyLiveRegistry()
  }
  const subs: Record<string, LiveSubscription> = {}
  for (const [key, value] of Object.entries(doc['subs'] as Record<string, unknown>)) {
    if (!isRecord(value)) continue
    const versions: Record<string, string> = {}
    const rawVersions = value['versions']
    if (isRecord(rawVersions)) {
      for (const [p, h] of Object.entries(rawVersions)) {
        if (typeof h === 'string') versions[p] = h
      }
    }
    subs[key] = {
      threadKey: key,
      relPaths: strings(value['relPaths']),
      packs: strings(value['packs']),
      versions,
      muted: value['muted'] === true,
      updatedAt: typeof value['updatedAt'] === 'number' ? value['updatedAt'] : 0,
    }
  }
  return { subs }
}

/** Serialize the registry in its storage envelope. */
export function serializeLiveRegistry(registry: LiveRegistry): string {
  return JSON.stringify({ schema: LIVE_SUBS_SCHEMA, subs: registry.subs })
}

// ---------------------------------------------------------------------------
// Change detection (the watcher batch → per-thread nudges)
// ---------------------------------------------------------------------------

export interface LiveChange {
  readonly relPath: string
  readonly kind: 'changed' | 'removed'
  /** The current content hash ('changed' only). */
  readonly hash?: string
}

export interface LiveNudge {
  readonly threadKey: string
  readonly relPath: string
  readonly kind: 'changed' | 'removed'
  /** Whether a last-attached version exists (delta vs full refresh decision). */
  readonly hasVersion: boolean
}

/**
 * "Nudges appear within 2 s of change." — the emission budget the host
 * must keep between the watcher batch timestamp and the event publish.
 */
export const NUDGE_DEADLINE_MS = 2000

/**
 * Plan the nudges for one watcher batch against one thread's subscription.
 * The ignore matcher (the M70 shared deny machinery) filters the batch
 * BEFORE the registry is consulted; hash-identical paths, muted threads
 * and unsubscribed threads stay silent.
 */
export function planLiveNudges(
  registry: LiveRegistry,
  threadKey: string,
  changes: readonly LiveChange[],
  opts: { ignore?: GitignoreMatcher; nowMs?: number } = {}
): readonly LiveNudge[] {
  const sub = registry.subs[threadKey]
  if (sub === undefined || sub.muted) return []
  const nudges: LiveNudge[] = []
  for (const changeItem of changes) {
    if (opts.ignore?.matches(changeItem.relPath) === true) continue
    const subscribed =
      sub.relPaths.includes(changeItem.relPath) || sub.versions[changeItem.relPath] !== undefined
    if (!subscribed) continue
    if (
      changeItem.kind === 'changed' &&
      changeItem.hash !== undefined &&
      sub.versions[changeItem.relPath] === changeItem.hash
    ) {
      continue
    }
    nudges.push({
      threadKey,
      relPath: changeItem.relPath,
      kind: changeItem.kind,
      hasVersion: sub.versions[changeItem.relPath] !== undefined,
    })
  }
  return nudges
}

// ---------------------------------------------------------------------------
// The delta format (explicit headers, honest budgets, byte-exact apply)
// ---------------------------------------------------------------------------

/** Inputs past this refuse — the caller falls back to a full re-attach. */
export const LIVE_DELTA_MAX_LINES = 2000
export const LIVE_DELTA_HEADER_PREFIX = '### Delta:'

export interface LineDeltaResult {
  readonly ok: true
  /** '' when the texts are identical (nothing to re-attach). */
  readonly delta: string
  readonly added: number
  readonly removed: number
}

export type LineDeltaFailure = { readonly ok: false; readonly reason: string }

interface Hunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}

function lcsHunks(a: readonly string[], b: readonly string[], aOff: number, bOff: number): Hunk[] {
  // Classic LCS DP over the (prefix/suffix-trimmed) middle; the budget
  // refusal upstream keeps n*m bounded.
  const n = a.length
  const m = b.length
  const dp: Uint32Array = new Uint32Array((n + 1) * (m + 1))
  const at = (i: number, j: number): number => i * (m + 1) + j
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[at(i, j)] =
        a[i] === b[j]
          ? (dp[at(i + 1, j + 1)] ?? 0) + 1
          : Math.max(dp[at(i + 1, j)] ?? 0, dp[at(i, j + 1)] ?? 0)
    }
  }
  const hunks: Hunk[] = []
  let cur: Hunk | null = null
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      if (cur !== null) {
        hunks.push(cur)
        cur = null
      }
      i++
      j++
      continue
    }
    if ((dp[at(i + 1, j)] ?? 0) >= (dp[at(i, j + 1)] ?? 0)) {
      cur ??= {
        oldStart: aOff + i + 1,
        oldLines: 0,
        newStart: bOff + j + 1,
        newLines: 0,
        lines: [],
      }
      cur.lines.push('-' + a[i])
      cur.oldLines++
      i++
    } else {
      cur ??= {
        oldStart: aOff + i + 1,
        oldLines: 0,
        newStart: bOff + j + 1,
        newLines: 0,
        lines: [],
      }
      cur.lines.push('+' + b[j])
      cur.newLines++
      j++
    }
  }
  while (i < n) {
    cur ??= { oldStart: aOff + i + 1, oldLines: 0, newStart: bOff + j + 1, newLines: 0, lines: [] }
    cur.lines.push('-' + a[i])
    cur.oldLines++
    i++
  }
  while (j < m) {
    cur ??= { oldStart: aOff + i + 1, oldLines: 0, newStart: bOff + j + 1, newLines: 0, lines: [] }
    cur.lines.push('+' + b[j])
    cur.newLines++
    j++
  }
  if (cur !== null) hunks.push(cur)
  return hunks
}

/**
 * Compute the line delta between the last-attached version and the current
 * file. Identical texts → `delta: ''` (nothing to re-attach). Inputs past
 * the line budget refuse honestly (full re-attach fallback).
 */
export function computeLineDelta(
  oldText: string,
  newText: string
): LineDeltaResult | LineDeltaFailure {
  const a = oldText.split('\n')
  const b = newText.split('\n')
  if (a.length > LIVE_DELTA_MAX_LINES || b.length > LIVE_DELTA_MAX_LINES) {
    return {
      ok: false,
      reason:
        'the file has ' +
        String(Math.max(a.length, b.length)) +
        ' lines — over the ' +
        String(LIVE_DELTA_MAX_LINES) +
        '-line delta budget; send a full re-attach instead',
    }
  }
  // Trim the common prefix/suffix so the DP stays small.
  let pre = 0
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++
  let suf = 0
  while (
    suf < a.length - pre &&
    suf < b.length - pre &&
    a[a.length - 1 - suf] === b[b.length - 1 - suf]
  )
    suf++
  const midA = a.slice(pre, a.length - suf)
  const midB = b.slice(pre, b.length - suf)
  if (midA.length === 0 && midB.length === 0) {
    return { ok: true, delta: '', added: 0, removed: 0 }
  }
  const hunks = lcsHunks(midA, midB, pre, pre)
  const added = hunks.reduce((acc, h) => acc + h.lines.filter((l) => l.startsWith('+')).length, 0)
  const removed = hunks.reduce((acc, h) => acc + h.lines.filter((l) => l.startsWith('-')).length, 0)
  const body = hunks
    .map(
      (h) =>
        '@@ -' +
        String(h.oldStart) +
        ',' +
        String(h.oldLines) +
        ' +' +
        String(h.newStart) +
        ',' +
        String(h.newLines) +
        ' @@\n' +
        h.lines.join('\n')
    )
    .join('\n')
  return { ok: true, delta: body, added, removed }
}

/**
 * Apply a delta to the old text. Refuses (never guesses) on any shape
 * violation — the caller keeps the old version intact.
 */
export function applyLineDelta(
  oldText: string,
  delta: string
): { readonly ok: true; readonly text: string } | { readonly ok: false; readonly reason: string } {
  const lines = delta.split('\n')
  let idx = 0
  // Skip a composed header if the caller passes the full attachment body.
  while (
    idx < lines.length &&
    (lines[idx]?.startsWith(LIVE_DELTA_HEADER_PREFIX) === true || lines[idx] === '')
  )
    idx++
  const old = oldText.split('\n')
  const out: string[] = []
  let oi = 0
  while (idx < lines.length) {
    const header = lines[idx]
    const m = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(header ?? '')
    if (m === null)
      return {
        ok: false,
        reason: 'malformed delta: expected a hunk header, got ' + JSON.stringify(header),
      }
    const oldStart = Number(m[1])
    const oldCount = Number(m[2])
    const newCount = Number(m[4])
    idx++
    const hunkLines: string[] = []
    let seen = 0
    while (idx < lines.length && seen < oldCount + newCount + 1) {
      const line = lines[idx]
      if (line === undefined) break
      if (/^@@ -\d+,\d+ \+\d+,\d+ @@$/.test(line)) break
      hunkLines.push(line)
      idx++
      seen++
    }
    // Copy the unchanged old lines before the hunk.
    const copyUntil = oldStart - 1
    if (copyUntil < oi || copyUntil > old.length) {
      return {
        ok: false,
        reason: 'malformed delta: hunk start ' + String(oldStart) + ' is out of sequence',
      }
    }
    for (; oi < copyUntil; oi++) out.push(old[oi] ?? '')
    // Replace the hunk's old lines with the new content.
    let applied = 0
    for (const line of hunkLines) {
      if (line.startsWith('+')) {
        out.push(line.slice(1))
        applied++
      } else if (line.startsWith('-')) {
        if (old[oi] !== line.slice(1)) {
          return {
            ok: false,
            reason: 'malformed delta: removed line does not match the old version',
          }
        }
        oi++
        applied++
      } else if (line.startsWith(' ')) {
        if (old[oi] !== line.slice(1)) {
          return {
            ok: false,
            reason: 'malformed delta: context line does not match the old version',
          }
        }
        out.push(old[oi] ?? '')
        oi++
        applied++
      } else if (line === '') {
        if (old[oi] !== '') {
          return { ok: false, reason: 'malformed delta: empty line does not match the old version' }
        }
        out.push(old[oi] ?? '')
        oi++
        applied++
      } else {
        return {
          ok: false,
          reason: 'malformed delta: unknown line prefix ' + JSON.stringify(line.slice(0, 1)),
        }
      }
    }
    if (applied !== oldCount + newCount) {
      return { ok: false, reason: 'malformed delta: hunk line counts do not match the header' }
    }
  }
  for (; oi < old.length; oi++) out.push(old[oi] ?? '')
  return { ok: true, text: out.join('\n') }
}

// ---------------------------------------------------------------------------
// The composed attachment (header + fence + M18 scan + token estimate)
// ---------------------------------------------------------------------------

export interface LiveDeltaAttachment {
  /** The full composer body (provenance header, then the fenced delta). */
  readonly body: string
  readonly label: string
  readonly sizeBytes: number
  readonly tokensEst: number
  /** The M18 policy action ('insert' | 'redacted' | 'blocked'). */
  readonly action: 'insert' | 'redacted' | 'blocked'
  readonly reason: string
}

/**
 * Compose the one-click delta attachment: the explicit header (path +
 * from/to versions), then the delta body in a fence, gated through the
 * M18 secret policy (default `redact` — deltas carry source content, the
 * same trust level as command output).
 */
export function composeLiveDeltaAttachment(input: {
  relPath: string
  fromVersion: string
  toVersion: string
  deltaText: string
  secretMode?: SecretMode
}): LiveDeltaAttachment {
  const header =
    LIVE_DELTA_HEADER_PREFIX +
    ' ' +
    input.relPath.replaceAll(/[\r\n]+/g, ' ') +
    ' (' +
    input.fromVersion +
    ' → ' +
    input.toVersion +
    ')'
  const raw = input.deltaText === '' ? '(no changes — already up to date)' : input.deltaText
  const policy = applySecretPolicy(raw, input.secretMode ?? 'redact')
  const action: LiveDeltaAttachment['action'] =
    policy.action === 'blocked' ? 'blocked' : policy.action === 'redacted' ? 'redacted' : 'insert'
  const content = policy.action === 'blocked' ? '' : policy.content
  const body = header + '\n\n' + fence(content)
  const safeName = input.relPath.replaceAll(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '')
  return {
    body,
    label: 'delta-' + safeName + '.md',
    sizeBytes: new TextEncoder().encode(body).length,
    tokensEst: estimateTokens(body),
    action,
    reason:
      action === 'blocked'
        ? 'the secret scan blocked this delta (' + String(policy.findings.length) + ' finding(s))'
        : action === 'redacted'
          ? String(policy.redactedCount ?? policy.findings.length) +
            ' secret(s) redacted before attach'
          : '',
  }
}
