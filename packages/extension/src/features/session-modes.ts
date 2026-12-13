/**
 * session-modes — the M93 pure session-mode semantics (no DOM, no i18n).
 *
 * M93 (milestones/M93.md): "Offer switchable thread modes that prepend
 * scoped instructions and show a visible indicator and exit control."
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "Mode definitions as skills with `mode: true`." — the definitions
 *     are skills-v2 documents (the `mode` frontmatter field the M88 schema
 *     gained); collectSessionModes parses them through the same fail-closed
 *     parser.
 *   - "Instruction placement strategy (first message vs each message)
 *      documented and configurable." — the placement feeds the pure compose
 *     decision table; docs/session-modes.md documents the strategy
 *     (composed text PREPENDS the instructions to the draft).
 *   - "Mode memory per thread." — the memory keys on the conversation URL
 *     (origin + path; query/hash churn per navigation, the conversation
 *     does not) and persists through the M3 store layer.
 *   - "Guard against mode text leaking into exports unless chosen." —
 *     stripModePreface removes the composed block and the M61 export
 *     dialog exposes an include switch (default OFF).
 *
 * Acceptance criteria (quoted where enforced):
 *   - "Mode applied consistently across turns." — composeModePrompt
 *     prefixes EVERY ordinal for `every-message` and ordinal 0 only for
 *     `first-message`; the unit suite pins the table.
 *   - "Export option excludes mode text." — the dialog wires the strip
 *     through the renderer's promptTransform seam (default excluded).
 *
 * Outbound discipline (ROADMAP principle 2): composing and inserting text
 * is ALL the feature ever does — the user sends. The DOM bar (the picker,
 * the indicator and the Apply control) lives in session-modes-bar.ts, the
 * same pure/DOM split the M34 decomposition standardized; this module
 * stays node-safe so the bench can pin the budgets.
 */
import { parseSkillV2 } from '@vexel/core'
import { getVexelStores } from '../storage/namespaces.ts'

// ---------------------------------------------------------------------------
// The pure model — definitions, placement strategy, memory, export guard
// ---------------------------------------------------------------------------

/** Where the scoped instructions ride: only the first message or every one. */
export type ModePlacement = 'first-message' | 'every-message'

export const DEFAULT_MODE_PLACEMENT: ModePlacement = 'first-message'

export interface SessionModeDefinition {
  /** The skill's kebab id (the memory key + the picker value). */
  readonly id: string
  /** The picker label (the `x-label` extension or the id). */
  readonly label: string
  /** The skill description (the picker's tooltip). */
  readonly description: string
  /** The skill body — the scoped instructions the preface carries. */
  readonly instructions: string
}

/** One skills-v2 document to collect modes from. */
export interface ModeSkillDoc {
  readonly raw: string
  readonly fallbackName?: string
}

/**
 * Collect the session-mode definitions: parse each doc through the M88
 * parser and keep the ok results carrying `mode: true`. Sorted by id for a
 * stable picker order; the first definition wins on an id collision. The
 * display label rides the spec's `x-label` vendor extension (preserved
 * verbatim by the parser), falling back to the id.
 */
export function collectSessionModes(docs: readonly ModeSkillDoc[]): SessionModeDefinition[] {
  const byId = new Map<string, SessionModeDefinition>()
  for (const doc of docs) {
    const parsed = parseSkillV2(doc.raw, doc.fallbackName ?? '')
    if (!parsed.ok) continue
    if (parsed.meta.mode !== true) continue
    if (byId.has(parsed.meta.name)) continue
    const label = parsed.extensions['x-label'] ?? parsed.meta.name
    byId.set(parsed.meta.name, {
      id: parsed.meta.name,
      label,
      description: parsed.meta.description,
      instructions: parsed.body,
    })
  }
  return [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

// ---------------------------------------------------------------------------
// The preface format + the placement strategy
// ---------------------------------------------------------------------------

/** The opening marker for one mode's preface block. */
export function modePrefaceOpen(modeId: string): string {
  return '[[vexel-mode:' + modeId + ']]'
}

/** The closing marker (id-free — any mode's block ends the same way). */
export const MODE_PREFACE_CLOSE = '[[/vexel-mode]]'

/**
 * One leading preface block, matched at the START of a prompt. The loop in
 * stripModePreface peels repeated blocks (a draft that accumulated several
 * applies still exports clean).
 */
const MODE_PREFACE_RE =
  /^\[\[vexel-mode:[a-z0-9][a-z0-9-]*\]\]\n[\s\S]*?\n\[\[\/vexel-mode\]\]\n\n?/

export interface ComposedModePrompt {
  /** True when THIS ordinal carries the preface under the placement. */
  readonly prefixed: boolean
  /** The full text: preface block + separator + the user text (or as-is). */
  readonly text: string
}

/**
 * The placement decision table — "Mode applied consistently across turns":
 * `every-message` prefixes every ordinal; `first-message` prefixes ordinal
 * 0 only and returns the user text untouched afterwards. The user text is
 * never rewritten, only preceded.
 */
export function composeModePrompt(
  mode: { readonly id: string; readonly instructions: string },
  placement: ModePlacement,
  turnOrdinal: number,
  userText: string
): ComposedModePrompt {
  if (placement === 'first-message' && turnOrdinal > 0) {
    return { prefixed: false, text: userText }
  }
  const block = modePrefaceOpen(mode.id) + '\n' + mode.instructions + '\n' + MODE_PREFACE_CLOSE
  return { prefixed: true, text: block + '\n\n' + userText }
}

/**
 * The export guard: remove EVERY leading preface block (any mode id) and
 * return the remainder. Prompts without a preface come back byte-identical;
 * a prompt that was preface-only comes back empty (the renderer maps that
 * to null — an exported turn never shows a phantom prompt line).
 */
export function stripModePreface(prompt: string): string {
  let text = prompt
  for (;;) {
    const stripped = text.replace(MODE_PREFACE_RE, '')
    if (stripped === text) return text
    text = stripped
  }
}

// ---------------------------------------------------------------------------
// Mode memory per thread
// ---------------------------------------------------------------------------

export interface ThreadModeState {
  readonly modeId: string
  readonly placement: ModePlacement
  /** How many messages already carry the preface (the next ordinal). */
  readonly appliedTurns: number
}

export type ThreadModeMemory = Readonly<Record<string, ThreadModeState>>

/**
 * The thread key: origin + path, query and hash dropped — navigation
 * churns query params (session tokens, `hl=en`) but the conversation is
 * the path. Non-http(s) and unusable input answer null (no memory attach).
 */
export function threadKeyFromUrl(url: string | null | undefined): string | null {
  if (typeof url !== 'string' || url === '') return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  return parsed.host + (parsed.pathname === '' ? '/' : parsed.pathname)
}

/** Activate (or replace) the mode for one thread. Immutable update. */
export function rememberThreadMode(
  memory: ThreadModeMemory,
  threadKey: string,
  modeId: string,
  placement: ModePlacement,
  appliedTurns = 0
): ThreadModeMemory {
  return { ...memory, [threadKey]: { modeId, placement, appliedTurns } }
}

/** Exit the mode for one thread. Immutable update. */
export function forgetThreadMode(memory: ThreadModeMemory, threadKey: string): ThreadModeMemory {
  const next: Record<string, ThreadModeState> = { ...memory }
  delete next[threadKey]
  return next
}

/** The active mode for one thread (null when none). */
export function resolveThreadMode(
  memory: ThreadModeMemory,
  threadKey: string
): ThreadModeState | null {
  return memory[threadKey] ?? null
}

/** The ordinal the next composed message uses (0 when no mode is active). */
export function nextPrefaceOrdinal(state: ThreadModeState | null): number {
  return state?.appliedTurns ?? 0
}

/** The picker options, sorted by label (the Off sentinel is the UI's). */
export function modePickerOptions(
  modes: readonly SessionModeDefinition[]
): ReadonlyArray<{ readonly id: string; readonly label: string }> {
  return [...modes]
    .sort((a, b) => (a.label < b.label ? -1 : a.label > b.label ? 1 : 0))
    .map((mode) => ({ id: mode.id, label: mode.label }))
}

// ---------------------------------------------------------------------------
// The live module state — the memory the bar and the export dialog share
// ---------------------------------------------------------------------------

let liveMemory: ThreadModeMemory = {}
const renderListeners = new Set<() => void>()

/**
 * The active mode for an explicit thread key (the export dialog and the
 * tests read this; the bar writes through setLiveSessionModeMemory).
 */
export function resolveLiveSessionMode(threadKey: string | null): ThreadModeState | null {
  return threadKey === null ? null : (resolveThreadMode(liveMemory, threadKey) ?? null)
}

/** The active mode for the page the dialog runs on. */
export function activeSessionModeForCurrentThread(): ThreadModeState | null {
  return resolveLiveSessionMode(threadKeyFromUrl(document.URL))
}

/** Publish a new memory and re-render every mounted bar. */
export function setLiveSessionModeMemory(next: ThreadModeMemory): void {
  liveMemory = next
  for (const listener of renderListeners) listener()
}

/** The live memory (the bar's render loop and the store hydration read it). */
export function liveSessionModeMemory(): ThreadModeMemory {
  return liveMemory
}

/** Subscribe a bar render callback; returns the unsubscribe. */
export function onSessionModeMemoryChange(listener: () => void): () => void {
  renderListeners.add(listener)
  return () => renderListeners.delete(listener)
}

// ---------------------------------------------------------------------------
// The store port — the M3 layer persists the memory (ids only, no content)
// ---------------------------------------------------------------------------

export interface SessionModesStorePort {
  load(): Promise<ThreadModeMemory | null>
  save(memory: ThreadModeMemory): Promise<void>
}

/**
 * The real port over the M3 store layer (`vexel:session-modes:v1`, local
 * area): the memory holds mode ids, placements and counters — vocabulary
 * and bookkeeping, never prompt content — so it rides a plain versioned
 * envelope (the TUTORIAL_PROGRESS precedent), not the sealed vault.
 */
export function settingsBackedSessionModeStore(): SessionModesStorePort {
  const store = getVexelStores().modes.threadModes
  return {
    load: async () => {
      const result = await store.get()
      return result.ok ? result.value : null
    },
    save: async (memory) => {
      await store.set(memory)
    },
  }
}
