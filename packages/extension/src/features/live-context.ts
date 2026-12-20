/**
 * live-context — the M100 nudge model (pure half).
 *
 * M100 (milestones/M100.md): "Subscribe to files/packs and offer one-click
 * update attachments or send-only-the-diff for changed files during an
 * ongoing conversation." This module is the pure client model the card
 * surface shares: the attach press that ties the registry to the thread
 * and pack (subscribe + version record through the wire methods), the
 * nudge aggregation ("N files changed since attached"), and the
 * delta-vs-refresh decision ("attach diffs or refresh") through the core
 * composer (the explicit `### Delta:` header, the M18 secret policy and
 * the token estimate ride `composeLiveDeltaAttachment`). The DOM layers
 * never shape these decisions.
 *
 * The version cache holds the content the conversation actually attached
 * (the possibly M18-masked view the content source returned) — the delta
 * base must match what the user sent, not the raw disk bytes. The
 * recorded hash lives daemon-side: `live.attach` without a hash resolves
 * the raw current hash through the M16 guard, so the hash-identical skip
 * compares like with like on the watcher side.
 */
import {
  computeLineDelta,
  composeLiveDeltaAttachment,
  type LiveNudge,
  type SecretMode,
} from '@vexel/core'

/** The wire shape of one attached file the palette hands the sink (M35 chip + M100 payload). */
export interface LiveAttachedFile {
  relPath: string
  content: string
}

/**
 * The chip extension the palette's onAttach seam carries (M35 chip +
 * M100 payload): the workspace files (or pack members) behind the chip,
 * so the version cache can seed from the exact content the user sent.
 * `kind`/`label`/`relPath` stay the M35 shape; `files` is additive.
 */
export interface LiveAttachChip {
  kind: 'file' | 'skill' | 'pack'
  label: string
  relPath?: string
  files?: readonly LiveAttachedFile[]
}

/**
 * The palette-side sink: registered by the live-context feature's init
 * (module-level, the setPromptLintPiiDetector discipline) so the palette
 * does not depend on the feature being booted — attach still works
 * without live context, it just records no versions.
 */
type LiveContextAttachSink = (chip: LiveAttachChip) => void

let attachSink: LiveContextAttachSink | null = null

/** Register the attach sink (the live-context feature's init calls this). */
export function setLiveContextAttachSink(sink: LiveContextAttachSink | null): void {
  attachSink = sink
}

/** The palette's one-line hook — a no-op while the feature is not booted. */
export function notifyLiveAttach(chip: LiveAttachChip): void {
  try {
    attachSink?.(chip)
  } catch {
    // A faulting sink must never break the attach flow (M5 boundary).
  }
}

// ---------------------------------------------------------------------------
// The thread key + the version cache
// ---------------------------------------------------------------------------

/** Every live subscription is scoped to one conversation's thread key. */
export const LIVE_THREAD_PREFIX = 'live:'

/**
 * "Subscription registry tied to thread and pack." — the conversation
 * identity is the page's AI-Mode conversation URL (pathname + query);
 * stable across turns within one conversation lifetime, which is the
 * scope the plan's registry needs (re-subscribing after a reload is one
 * attach).
 */
export function liveThreadKeyFromLocation(url: { pathname: string; search: string }): string {
  return LIVE_THREAD_PREFIX + url.pathname + url.search
}

/** The last attached version of one path — the delta base. */
export interface AttachedVersion {
  relPath: string
  content: string
}

export interface LiveContextState {
  readonly threadKey: string
  /** The last attached version per subscribed path. */
  readonly versions: Readonly<Record<string, AttachedVersion>>
  readonly muted: boolean
}

export function emptyLiveContextState(threadKey: string): LiveContextState {
  return { threadKey, versions: {}, muted: false }
}

/** Record attached versions (the attach press) — one entry per path. */
export function withAttachedVersions(
  state: LiveContextState,
  items: readonly AttachedVersion[]
): LiveContextState {
  const versions: Record<string, AttachedVersion> = { ...state.versions }
  for (const item of items) versions[item.relPath] = item
  return { ...state, versions }
}

export function withMuted(state: LiveContextState, muted: boolean): LiveContextState {
  return { ...state, muted }
}

// ---------------------------------------------------------------------------
// The nudge card plan
// ---------------------------------------------------------------------------

export interface LiveNudgeItem {
  relPath: string
  kind: 'changed' | 'removed'
  hasVersion: boolean
  /** hasVersion + the cached base content — the one-click delta is computable. */
  deltaEligible: boolean
}

export interface NudgeCardPlan {
  readonly threadKey: string
  readonly muted: boolean
  /** "N files changed since attached" — deduped per path, last nudge wins. */
  readonly count: number
  readonly items: readonly LiveNudgeItem[]
}

/**
 * Aggregate one `live.nudge` payload into the card plan: dedupe per path
 * (the watcher may batch the same write twice — the last nudge carries
 * the newest state), keep the plan order stable (sorted by path), and
 * mark which items can attach diffs (base content cached) versus refresh.
 */
export function planNudgeCard(
  state: LiveContextState,
  nudges: readonly LiveNudge[]
): NudgeCardPlan {
  const byPath = new Map<string, LiveNudge>()
  for (const nudge of nudges) {
    if (nudge.threadKey !== state.threadKey) continue
    byPath.set(nudge.relPath, nudge)
  }
  const items: LiveNudgeItem[] = [...byPath.values()]
    .sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0))
    .map((nudge) => ({
      relPath: nudge.relPath,
      kind: nudge.kind,
      hasVersion: nudge.hasVersion,
      deltaEligible: nudge.kind === 'changed' && state.versions[nudge.relPath] !== undefined,
    }))
  return { threadKey: state.threadKey, muted: state.muted, count: items.length, items }
}

// ---------------------------------------------------------------------------
// The one-click actions (attach diffs / refresh)
// ---------------------------------------------------------------------------

export interface LiveAttachActionItem {
  relPath: string
  mode: 'delta' | 'refresh' | 'skipped'
  /** The composed attachment body ('' when skipped). */
  body: string
  label: string
  reason: string
}

export interface LiveAttachPlan {
  readonly items: readonly LiveAttachActionItem[]
  /** The state after the actions (the version cache updated per attach). */
  readonly nextState: LiveContextState
}

export interface LiveAttachDiffsOptions {
  /** The M18 mode for the composed payload (default 'redact' — deltas carry source). */
  secretMode?: SecretMode
}

/**
 * "Attach diffs or refresh." — for every nudged path with fresh content
 * (the caller fetched the current view through `fs.read`), compose the
 * one-click attachment: the explicit-header delta against the cached
 * base when the delta is computable and within the line budget, a full
 * refresh otherwise. Nothing here sends — the payload joins the composer
 * draft (the M96 no-send guardrail); the daemon records the new version
 * through `live.attach` (hash resolved daemon-side).
 */
export function planAttachDiffs(
  state: LiveContextState,
  current: Readonly<Record<string, { content: string }>>,
  opts: LiveAttachDiffsOptions = {}
): LiveAttachPlan {
  const items: LiveAttachActionItem[] = []
  const versions: Record<string, AttachedVersion> = { ...state.versions }
  for (const relPath of Object.keys(current).sort()) {
    const cur = current[relPath]!
    const base = state.versions[relPath]
    const safeName = relPath.replaceAll(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '')
    if (base === undefined) {
      // No cached base — the full refresh side of "attach diffs or refresh".
      items.push({
        relPath,
        mode: 'refresh',
        body: cur.content,
        label: safeName + '.txt',
        reason: 'no attached version to diff against — full content attached',
      })
      versions[relPath] = { relPath, content: cur.content }
      continue
    }
    const delta = computeLineDelta(base.content, cur.content)
    if (!delta.ok) {
      items.push({
        relPath,
        mode: 'refresh',
        body: cur.content,
        label: safeName + '.txt',
        reason: delta.reason,
      })
      versions[relPath] = { relPath, content: cur.content }
      continue
    }
    if (delta.delta === '') {
      // Identical content — nothing to attach (the daemon-side skip also
      // keeps the future nudges silent for hash-identical writes).
      items.push({ relPath, mode: 'skipped', body: '', label: '', reason: 'already up to date' })
      versions[relPath] = { relPath, content: cur.content }
      continue
    }
    const composed = composeLiveDeltaAttachment({
      relPath,
      fromVersion: 'attached',
      toVersion: 'now',
      deltaText: delta.delta,
      secretMode: opts.secretMode,
    })
    if (composed.action === 'blocked') {
      items.push({
        relPath,
        mode: 'skipped',
        body: '',
        label: '',
        reason: composed.reason,
      })
      versions[relPath] = { relPath, content: cur.content }
      continue
    }
    items.push({
      relPath,
      mode: 'delta',
      body: composed.body,
      label: composed.label,
      reason: composed.reason,
    })
    versions[relPath] = { relPath, content: cur.content }
  }
  return { items, nextState: { ...state, versions } }
}

/**
 * "Refresh" — re-attach the full current content for every nudged path,
 * delta-eligibility notwithstanding (the explicit second action).
 */
export function planRefresh(
  state: LiveContextState,
  current: Readonly<Record<string, { content: string }>>
): LiveAttachPlan {
  const items: LiveAttachActionItem[] = []
  const versions: Record<string, AttachedVersion> = { ...state.versions }
  for (const relPath of Object.keys(current).sort()) {
    const cur = current[relPath]!
    const safeName = relPath.replaceAll(/[^a-z0-9._-]+/gi, '-').replace(/^-+|-+$/g, '')
    items.push({
      relPath,
      mode: 'refresh',
      body: cur.content,
      label: safeName + '.txt',
      reason: 'full re-attach',
    })
    versions[relPath] = { relPath, content: cur.content }
  }
  return { items, nextState: { ...state, versions } }
}

/** The subscription request the attach press sends (bounded like the route). */
export function planSubscribeParams(state: LiveContextState): {
  threadKey: string
  relPaths: string[]
} {
  return {
    threadKey: state.threadKey,
    relPaths: Object.keys(state.versions).slice(0, 64),
  }
}
