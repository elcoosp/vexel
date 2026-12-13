/**
 * session-modes-bar — the M93 mode bar (the DOM half of session-modes).
 *
 *   M93 (milestones/M93.md): "Mode picker and indicator in the composer."
 *   The bar mounts a shadow-DOM host (data-vexel-ui, AGENTS §3B) with the
 *   picker (Off + every collected `mode: true` skill), the placement
 *   selector ("Instruction placement strategy … configurable"), the Apply
 *   control and a live indicator ("Indicator always reflects true state"
 *   — every state change re-renders from the shared memory, never from a
 *   cached label).
 *
 * The built-in modes are defined HERE as skills-v2 documents with `mode:
 * true` (the M93 "Mode definitions as skills" task): the descriptions are
 * i18n'd and interpolated into the frontmatter, so the built-ins flow
 * through the same fail-closed parse the installed skills take. Custom
 * personas need no code — a skill with `mode: true` joins the picker.
 *
 * Outbound discipline: the bar only ever composes text into the composer
 * (the prompt-template insertion mechanics — textarea prepend, execCommand
 * insertText, clipboard fallback) — the user sends. The pure model and
 * the shared memory live in session-modes.ts (node-safe, benched).
 */
import { t } from '@lingui/core/macro'
import { msg } from '@lingui/core/macro'
import { i18n } from '../i18n'
import type { NotifyFn } from './notify-queue.ts'
import { findVisibleInput } from './palette/composer.ts'
import { UI_FONT_SANS, UI_RADII, UI_SHADOWS } from './ui-tokens.ts'
import {
  collectSessionModes,
  composeModePrompt,
  DEFAULT_MODE_PLACEMENT,
  modePickerOptions,
  nextPrefaceOrdinal,
  onSessionModeMemoryChange,
  rememberThreadMode,
  forgetThreadMode,
  resolveLiveSessionMode,
  setLiveSessionModeMemory,
  settingsBackedSessionModeStore,
  threadKeyFromUrl,
  liveSessionModeMemory,
  type ModePlacement,
  type ModeSkillDoc,
  type SessionModeDefinition,
  type SessionModesStorePort,
} from './session-modes.ts'

// ---------------------------------------------------------------------------
// The built-in mode skills — "Architect, Reviewer, Debugger and custom
// personas" (the custom ones arrive as installed `mode: true` skills)
// ---------------------------------------------------------------------------

const BUILTIN_MODE_DESCRIPTIONS = {
  architect: msg`Set the thread to Architect mode — systems and trade-offs before code.`,
  reviewer: msg`Set the thread to Reviewer mode — rigorous, structured code review.`,
  debugger: msg`Set the thread to Debugger mode — evidence-first root-cause analysis.`,
}

function builtinModeDoc(name: string, label: string, description: string, body: string): string {
  return [
    '---',
    'name: ' + name,
    'description: ' + JSON.stringify(description),
    'x-label: ' + label,
    'mode: true',
    '---',
    '',
    body,
  ].join('\n')
}

export const BUILTIN_SESSION_MODE_DOCS: readonly ModeSkillDoc[] = [
  {
    raw: builtinModeDoc(
      'architect-mode',
      'Architect',
      i18n._(BUILTIN_MODE_DESCRIPTIONS.architect),
      [
        'You are acting as a software architect for this thread.',
        '',
        'Before any implementation detail:',
        '1. Restate the goal and the constraints you can see.',
        '2. Offer 2-3 candidate approaches with trade-offs (complexity, risk, blast radius).',
        '3. Recommend one and name the first verifiable step.',
      ].join('\n')
    ),
  },
  {
    raw: builtinModeDoc(
      'reviewer-mode',
      'Reviewer',
      i18n._(BUILTIN_MODE_DESCRIPTIONS.reviewer),
      [
        'You are acting as a senior code reviewer for this thread.',
        '',
        'For every change discussed:',
        '1. Judge correctness and edge cases first, style last.',
        '2. Flag security and performance risks with exact locations.',
        '3. Give a minimal, copy-pasteable patch for each finding.',
      ].join('\n')
    ),
  },
  {
    raw: builtinModeDoc(
      'debugger-mode',
      'Debugger',
      i18n._(BUILTIN_MODE_DESCRIPTIONS.debugger),
      [
        'You are acting as a systematic debugger for this thread.',
        '',
        'Evidence before theories:',
        '1. Collect the failing signal (stack, log, reproduction) and quote it.',
        '2. Form one primary hypothesis and the cheapest test that falsifies it.',
        '3. Never guess a fix without a reproducing input.',
      ].join('\n')
    ),
  },
]

/** Parse the built-in mode documents into definitions. */
export function builtinSessionModes(): SessionModeDefinition[] {
  return collectSessionModes(BUILTIN_SESSION_MODE_DOCS)
}

// ---------------------------------------------------------------------------
// The mode bar — picker, placement, apply control, indicator
// ---------------------------------------------------------------------------

const BAR_CSS = [
  ':host { all: initial; }',
  '.bar { position: fixed; left: 12px; bottom: 12px; z-index: 2147483644; display: flex;',
  '  align-items: center; gap: 6px; padding: 6px 8px; border-radius: ' + UI_RADII.row + ';',
  '  background: #ffffff; color: #1f2937; font-family: ' + UI_FONT_SANS + '; font-size: 12px;',
  '  box-shadow: ' + UI_SHADOWS.popover + '; border: 1px solid rgba(15, 23, 42, 0.12); }',
  '.mode-indicator { font-weight: 600; max-width: 140px; overflow: hidden;',
  '  text-overflow: ellipsis; white-space: nowrap; }',
  '.bar select { font: inherit; color: inherit; max-width: 130px; }',
  '.bar button { font: inherit; cursor: pointer; border: 1px solid rgba(15, 23, 42, 0.18);',
  '  background: #ffffff; color: #1f2937; border-radius: ' + UI_RADII.row + '; padding: 3px 8px; }',
  '.bar button:focus-visible, .bar select:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; }',
].join('\n')

export interface SessionModesFeatureContext {
  ui: { notify: NotifyFn }
}

export interface SessionModesInitOptions {
  /** Persistence (default: the M3-backed port; null = memory only). */
  readonly store?: SessionModesStorePort | null
  /** The mode definitions (default: the built-ins). */
  readonly docs?: readonly ModeSkillDoc[]
  /** The thread key source (default: the page URL). */
  readonly threadKey?: () => string | null
  /**
   * The composer seam (default: findVisibleInput — the palette's
   * offsetParent-visibility rule). The port exists because the visibility
   * check is a real-browser signal; tests inject the target directly.
   */
  readonly activeInput?: () => HTMLElement | null
}

/**
 * Mount the mode bar. Returns the dispose the M6 lifecycle contract
 * requires: listeners gone, host gone, the render callback unregistered —
 * the shared memory survives (it belongs to the thread, not the widget).
 */
export function initSessionModes(
  ctx: SessionModesFeatureContext,
  opts: SessionModesInitOptions = {}
): () => void {
  const modes = collectSessionModes(opts.docs ?? BUILTIN_SESSION_MODE_DOCS)
  const currentKey = opts.threadKey ?? (() => threadKeyFromUrl(document.URL))
  const store = opts.store === undefined ? settingsBackedSessionModeStore() : opts.store
  const activeInput = opts.activeInput ?? findVisibleInput

  const host = document.createElement('vexel-session-modes')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = BAR_CSS
  const bar = document.createElement('div')
  bar.className = 'bar'
  bar.setAttribute('role', 'group')
  bar.setAttribute('aria-label', t`Vexel session modes`)

  const indicator = document.createElement('span')
  indicator.className = 'mode-indicator'
  indicator.setAttribute('role', 'status')

  const picker = document.createElement('select')
  picker.className = 'mode-picker'
  picker.setAttribute('aria-label', t`Vexel session mode`)
  const offOption = document.createElement('option')
  offOption.value = ''
  offOption.textContent = t`Off`
  picker.appendChild(offOption)
  for (const option of modePickerOptions(modes)) {
    const el = document.createElement('option')
    el.value = option.id
    el.textContent = option.label
    picker.appendChild(el)
  }

  const placement = document.createElement('select')
  placement.className = 'mode-placement'
  placement.setAttribute('aria-label', t`Vexel mode placement`)
  for (const candidate of ['first-message', 'every-message'] as const) {
    const el = document.createElement('option')
    el.value = candidate
    el.textContent = candidate === 'first-message' ? t`First message` : t`Every message`
    placement.appendChild(el)
  }

  const apply = document.createElement('button')
  apply.type = 'button'
  apply.className = 'mode-apply'
  apply.setAttribute('aria-label', t`Apply mode text`)
  apply.textContent = t`Apply`

  bar.append(indicator, picker, placement, apply)
  shadow.append(style, bar)
  document.body.appendChild(host)

  /**
   * Select an option by value: mark the ONE target option selected. Per
   * the single-select spec (and engine quirks) this is a set-true-only
   * operation — clearing the siblings explicitly can wipe the selection.
   */
  const selectOption = (sel: HTMLSelectElement, value: string): void => {
    for (const opt of Array.from(sel.options)) {
      if (opt.value === value) {
        opt.selected = true
        return
      }
    }
  }

  /** Insert the composed preface before the draft (the never-send rule). */
  const insertPreface = (text: string): 'inserted' | 'copied' => {
    const target = activeInput()
    if (!target) {
      void navigator.clipboard?.writeText(text)
      ctx.ui.notify({
        title: t`No composer found — the mode text is on the clipboard.`,
        kind: 'success',
      })
      return 'copied'
    }
    if (target.tagName === 'TEXTAREA') {
      const ta = target as HTMLTextAreaElement
      ta.value = text + (ta.value ? '\n\n' + ta.value : '')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    } else {
      target.focus()
      document.execCommand('insertText', false, text + '\n\n')
    }
    return 'inserted'
  }

  const render = (): void => {
    const state = resolveLiveSessionMode(currentKey())
    const active = state !== null ? (modes.find((m) => m.id === state.modeId) ?? null) : null
    selectOption(picker, active?.id ?? '')
    // The placement mirrors the state (or the default) EVERY render — an
    // unset select has no implicit value on every engine.
    selectOption(placement, state?.placement ?? DEFAULT_MODE_PLACEMENT)
    indicator.textContent =
      active !== null ? t`Session mode: ${active.label}` : t`Session mode: none`
  }

  const unsubscribe = onSessionModeMemoryChange(render)

  const persist = (): void => {
    if (store === null) return
    void store.save(liveSessionModeMemory()).catch(() => undefined)
  }

  const onSelectChange = (): void => {
    const key = currentKey()
    if (key === null) return
    if (picker.value === '') {
      setLiveSessionModeMemory(forgetThreadMode(liveSessionModeMemory(), key))
      ctx.ui.notify({ title: t`Session mode off.`, kind: 'info' })
      render()
      persist()
      return
    }
    const active = modes.find((m) => m.id === picker.value)
    if (!active) return
    const chosenPlacement = placement.value as ModePlacement
    const composed = composeModePrompt(active, chosenPlacement, 0, '')
    // The composed preface IS the first applied message (inserted into the
    // composer or staged on the clipboard when no composer resolves) — the
    // counter reflects it so Apply composes ordinal 1 next.
    const appliedTurns = composed.prefixed ? 1 : 0
    setLiveSessionModeMemory(
      rememberThreadMode(liveSessionModeMemory(), key, active.id, chosenPlacement, appliedTurns)
    )
    if (composed.prefixed) insertPreface(composed.text)
    render()
    persist()
  }

  const onPlacementChange = (): void => {
    const key = currentKey()
    const state = resolveLiveSessionMode(key)
    if (key === null || state === null) return
    setLiveSessionModeMemory(
      rememberThreadMode(
        liveSessionModeMemory(),
        key,
        state.modeId,
        placement.value as ModePlacement,
        state.appliedTurns
      )
    )
    render()
    persist()
  }

  const onApply = (): void => {
    const key = currentKey()
    const state = resolveLiveSessionMode(key)
    const active = state !== null ? (modes.find((m) => m.id === state.modeId) ?? null) : null
    if (key === null || state === null || active === null) {
      ctx.ui.notify({ title: t`Select a session mode first.`, kind: 'info' })
      return
    }
    const ordinal = nextPrefaceOrdinal(state)
    const composed = composeModePrompt(active, state.placement, ordinal, '')
    if (!composed.prefixed) {
      ctx.ui.notify({
        title: t`The mode text applies to the first message of this thread.`,
        kind: 'info',
      })
      return
    }
    insertPreface(composed.text)
    setLiveSessionModeMemory(
      rememberThreadMode(liveSessionModeMemory(), key, state.modeId, state.placement, ordinal + 1)
    )
    render()
    persist()
  }

  picker.addEventListener('change', onSelectChange)
  placement.addEventListener('change', onPlacementChange)
  apply.addEventListener('click', onApply)

  // Hydrate once mounted so a reloaded page resumes the thread modes.
  if (store !== null) {
    void store
      .load()
      .then((loaded) => {
        if (loaded !== null) setLiveSessionModeMemory(loaded)
        render()
      })
      .catch(() => undefined)
  }
  render()

  return () => {
    picker.removeEventListener('change', onSelectChange)
    placement.removeEventListener('change', onPlacementChange)
    apply.removeEventListener('click', onApply)
    unsubscribe()
    host.remove()
  }
}
