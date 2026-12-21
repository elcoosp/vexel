import { t } from '@lingui/core/macro'
import '../i18n'
// The primitives register on import, but @vexel/ui is sideEffects:false: the
// registrations only survive the production bundle when a module that
// CREATES the tag by name also registers it (below).
import {
  adoptVexelTheme,
  defineVxElement,
  VxButtonElement,
  VxChipElement,
  VxDialogElement,
} from '@vexel/ui'
import type { NotifyFn } from './notify'
import type { SiteAdapter } from '../adapters/types'
import { animate } from './waapi'
import { getVexelStores } from '../storage/namespaces'
import { getSettingsSnapshot } from '../settings/store'
import { isAiModeConversationUrl } from './ai-mode-url'
import { BUILTIN_SKILLS } from './builtin-skills'
import { createLucideIcon } from './icons'
import { loadConnectedFolderName, pickLocalFolder } from './local-fs'
import {
  ONBOARDING_STEP_IDS,
  createTourMachine,
  type TourMachine,
  type OnboardingStepId,
} from './onboarding-steps'
import { createTipController, TIP_IDS, type TipController, type TipId } from './tips'

// Register the primitives this module creates by tag name
// (@vexel/ui is sideEffects:false).
defineVxElement('vx-button', VxButtonElement)
defineVxElement('vx-chip', VxChipElement)
defineVxElement('vx-dialog', VxDialogElement)

/**
 * M38 (milestones/M38.md) — onboarding v2: the guided tour becomes
 * verifiable, re-openable and paired with contextual tips; the Doctor page
 * (options) ships as the diagnostics counterpart in `src/doctor/doctor.ts`.
 *
 * M38.md scope lines pinned here (quoted verbatim):
 *   "Gate by adapter detection; run once per profile with re-open from the
 *    popup."
 *   "Steps: try `/` on a built-in skill in a sandbox composer, connect a
 *    folder or pair the bridge, learn shortcuts; each step verifies success."
 *   "Contextual tips (max 1 per session, dismissible, never in streaming)."
 *
 * What changed against the M0.3/M30 surface (all its pins still hold —
 * AI-Mode-only gating, the vx-dialog shell, real built-in demos):
 * - the tour is driven by the PURE `onboarding-steps` machine: every step
 *   has a verifiable completion check (sandbox skill, folder-or-bridge,
 *   cheat-sheet open) and the Next control is disabled while the current
 *   step is pending — with an always-visible per-step "Not now" escape so
 *   a user without a bridge is never stranded (the M38 "skip always
 *   visible" mitigation);
 * - the tour re-opens from the popup through the `onboarding-open` tab
 *   message (the M37 cheat-sheet bridge pattern) — run-once-per-profile
 *   still applies to the automatic first run only;
 * - `mountTips` decides on contextual tips through the PURE `tips`
 *   controller: max 1 per session, dismissible, never while the adapter
 *   reports streaming — the tip itself rides the M33 notification centre
 *   (stacked, deduped, dismissible) instead of a bespoke DOM surface.
 */
const ONBOARDING_CSS = [
  ':host { all: initial; color-scheme: light; }',
  '.top-bar { display: flex; align-items: center; justify-content: space-between; padding: 18px 22px 0 22px; }',
  '.brand { display: inline-flex; align-items: center; gap: 10px; font-size: 14.5px; font-weight: 600; color: #1f1f1f; letter-spacing: -0.01em; }',
  '.brand-logo { width: 30px; height: 30px; border-radius: 8px; object-fit: cover; flex-shrink: 0; box-shadow: 0 2px 8px rgba(26, 115, 232, 0.25); }',
  '.body { padding: 20px 24px 22px 24px; }',
  '.step-pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; background: #e8f0fe; color: #1967d2; font-size: 11px; font-weight: 600; margin-bottom: 10px; }',
  '.verify-badge { display: inline-flex; align-items: center; gap: 5px; margin-inline-start: auto; padding: 3px 10px; border-radius: 999px; font-size: 11px; font-weight: 600; background: #f1f3f4; color: #80868b; }',
  '.verify-badge[data-verified="true"] { background: #e6f4ea; color: #137333; }',
  '.title { margin: 0 0 8px 0; font-size: 20px; font-weight: 600; color: #1f1f1f; letter-spacing: -0.02em; line-height: 1.25; }',
  '.desc { margin: 0 0 18px 0; font-size: 13.5px; color: #5f6368; line-height: 1.5; }',
  '.sandbox { background: #f8f9fa; border: 1px solid #e8eaed; border-radius: 14px; padding: 14px; margin-bottom: 18px; }',
  '.demo-chips { display: flex; flex-wrap: wrap; gap: 8px; }',
  '.sandbox-composer { width: 100%; box-sizing: border-box; margin-top: 10px; padding: 10px 12px; border-radius: 10px; border: 1px solid #dadce0; background: #ffffff; color: #1f1f1f; font: 13px/1.45 ui-monospace, SFMono-Regular, Menlo, monospace; resize: vertical; min-height: 44px; }',
  '.sandbox-composer:focus-visible { outline: 2px solid #1a73e8; outline-offset: 1px; border-color: #1a73e8; }',
  '.bridge-line { display: flex; align-items: center; gap: 8px; margin-top: 10px; padding: 10px 12px; border-radius: 10px; background: #ffffff; border: 1px solid #e8eaed; font-size: 12px; color: #3c4043; }',
  '.bridge-line.connected { border-color: #ceead6; background: #e6f4ea; color: #137333; }',
  '.demo-preview { margin-top: 10px; padding: 10px 12px; border-radius: 10px; background: #ffffff; border: 1px solid #e8eaed; font-size: 12px; color: #3c4043; line-height: 1.45; }',
  '.shortcut-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }',
  '.shortcut-card { padding: 10px 12px; border-radius: 11px; background: #ffffff; border: 1px solid #e8eaed; display: flex; flex-direction: column; gap: 4px; }',
  '.kbd { display: inline-block; align-self: flex-start; padding: 2px 7px; border-radius: 6px; background: #f1f3f4; border: 1px solid #dadce0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; font-weight: 600; color: #1f1f1f; }',
  '.shortcut-lbl { font-size: 12px; color: #5f6368; }',
  '.footer { display: flex; align-items: center; justify-content: space-between; padding: 14px 24px; background: #f8f9fa; border-top: 1px solid #eceff1; }',
  '.dots { display: flex; align-items: center; gap: 6px; }',
  '.dot { width: 6px; height: 6px; border-radius: 999px; background: #dadce0; transition: width 0.2s ease, background-color 0.2s ease; }',
  '.dot.active { width: 18px; background: #1a73e8; }',
  '.actions { display: flex; align-items: center; gap: 8px; }',
  // Surface-level layout overrides ride the primitives' parts (never
  // hand-rolled control chrome).
  'vx-button.skip::part(button) { font-weight: 500; background: transparent; color: #80868b; border: none; box-shadow: none; }',
  'vx-button.skip::part(button):hover { background: #f1f3f4; color: #1f1f1f; }',
  'vx-button.not-now::part(button) { font-weight: 500; background: transparent; color: #80868b; border: none; box-shadow: none; }',
  'vx-button.not-now::part(button):hover { background: #f1f3f4; color: #1f1f1f; }',
  'vx-button.folder-cta::part(button) { width: 100%; height: auto; padding: 11px 16px; border-radius: 12px; font-size: 13px; background: #f0f6ff; color: #1967d2; border: 1px dashed #a8c7fa; }',
  'vx-button.folder-cta::part(button):hover { background: #e8f0fe; border-color: #1a73e8; }',
  'vx-button.folder-cta.connected::part(button) { border-style: solid; border-color: #ceead6; background: #e6f4ea; color: #137333; }',
  'vx-button.cheat-cta::part(button) { width: 100%; height: auto; padding: 11px 16px; border-radius: 12px; font-size: 13px; }',
].join('\n')

/** The popup → content re-open message (the M37 cheat-sheet bridge shape). */
const ONBOARDING_OPEN_MESSAGE_TYPE = 'onboarding-open'

/** The contextual tip copy, localized here; the controller stays i18n-free. */
function tipTitle(id: TipId): string {
  if (id === 'save-code') return t`Tip: hover any code block to save it to a file`
  if (id === 'palette-open') return t`Tip: type / for instant prompt skills`
  return t`Tip: export the whole thread as Markdown from the thread toolbar`
}

export interface TipsPorts {
  /** The M7 adapter, when the page has one (streaming probe + turn events). */
  adapter: Pick<SiteAdapter, 'isStreaming' | 'onTurnComplete'> | undefined
}

/**
 * M38: mount the contextual tips (max 1 per session, dismissible, never in
 * streaming). Tips fire on adapter turn completions — event-driven, no
 * timers (the M10 no-feature-timers guard). Returns the unsubscribe fn.
 */
export function mountTips(notify: NotifyFn, ports?: TipsPorts): () => void {
  const controller: TipController = createTipController({
    isStreaming: ports?.adapter ? () => ports.adapter!.isStreaming() : undefined,
  })
  let cursor = 0
  const fire = (): void => {
    const id = TIP_IDS[cursor]
    if (!id) return
    const decision = controller.maybeTip(id)
    if (decision === 'suppressed-streaming') return
    cursor += 1
    if (decision === 'shown') {
      // The M33 AST guard requires the kind literal at the call site.
      notify({ kind: 'info', title: tipTitle(id), key: 'vexel-tip' })
    }
  }
  if (!ports?.adapter) return () => undefined
  const off = ports.adapter.onTurnComplete(() => fire())
  return () => {
    off()
  }
}

export function openOnboardingModal(notify: NotifyFn): void {
  if (document.getElementById('vexel-onboarding-host')) return

  const machine: TourMachine = createTourMachine()

  const host = document.createElement('div')
  host.id = 'vexel-onboarding-host'
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  adoptVexelTheme(shadow)

  const styleEl = document.createElement('style')
  styleEl.textContent = ONBOARDING_CSS

  // M30: the modal shell is the shared dialog primitive — role=dialog,
  // aria-modal, the accessible name, the focus trap and the focus restore
  // are the primitive's contract (BUG-30 semantics, tested in @vexel/ui).
  const dialog = document.createElement('vx-dialog') as HTMLElement & VxDialogElement
  dialog.setAttribute('label', t`Welcome to Vexel`)

  const topBar = document.createElement('div')
  topBar.className = 'top-bar'

  const brand = document.createElement('div')
  brand.className = 'brand'
  const brandLogo = document.createElement('img')
  brandLogo.className = 'brand-logo'
  brandLogo.alt = 'Vexel'
  brandLogo.src =
    'data:image/png;base64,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'
  brand.append(brandLogo, document.createTextNode(t`Welcome to Vexel`))

  const skipBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  skipBtn.setAttribute('variant', 'ghost')
  skipBtn.setAttribute('size', 'sm')
  skipBtn.className = 'skip'
  skipBtn.textContent = t`Skip`

  topBar.append(brand, skipBtn)

  const body = document.createElement('div')
  body.className = 'body'

  const footer = document.createElement('div')
  footer.className = 'footer'

  const dotsWrap = document.createElement('div')
  dotsWrap.className = 'dots'
  const dotEls = ONBOARDING_STEP_IDS.map(() => {
    const d = document.createElement('div')
    d.className = 'dot'
    dotsWrap.appendChild(d)
    return d
  })

  const actions = document.createElement('div')
  actions.className = 'actions'
  const backBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  backBtn.setAttribute('variant', 'secondary')
  backBtn.setAttribute('size', 'sm')
  backBtn.textContent = t`Back`

  const notNowBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  notNowBtn.setAttribute('variant', 'ghost')
  notNowBtn.setAttribute('size', 'sm')
  notNowBtn.className = 'not-now'
  notNowBtn.textContent = t`Not now`

  const nextBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  nextBtn.setAttribute('variant', 'primary')
  nextBtn.setAttribute('size', 'sm')
  nextBtn.className = 'next'

  actions.append(backBtn, notNowBtn, nextBtn)
  footer.append(dotsWrap, actions)

  dialog.append(topBar, body, footer)
  shadow.append(styleEl, dialog)
  document.body.appendChild(host)
  // Open after connect: the dialog's first-connect render builds its shadow
  // box; opening then runs the initial-focus rule (first focusable = Skip).
  dialog.setAttribute('open', '')

  let selectedDemoSkill = 'review-pr'

  let closing = false
  const finishOnboarding = () => {
    if (closing) return
    closing = true
    try {
      // M3: persisted through the versioned settings namespace.
      void getVexelStores().settings.onboarded.set(true)
    } catch {
      // PAT-04 (M5): persistence is best-effort — the tour also respects the
      // in-context flag, so a storage failure only risks one repeat tour.
    }
    animate(host, { opacity: 0 }, { preset: 'exit' })
    // BUG-30 (M0.3): the modal is torn down on a timer, not on the
    // animation's `finished` promise — test DOMs and interrupted springs
    // must never leave a hidden overlay stuck on the page.
    window.setTimeout(() => {
      host.remove()
      const input = document.querySelector<HTMLElement>('textarea, [contenteditable="true"]')
      input?.focus()
    }, 180)
  }
  // The primitive owns Escape (cancelable vx-cancel → vx-close) and the Tab
  // trap; the surface reacts to the close decision.
  dialog.addEventListener('vx-close', () => {
    finishOnboarding()
  })

  const verifiedBadge = (): HTMLElement => {
    const badge = document.createElement('span')
    const verified = machine.canAdvance() && machine.states[machine.step] !== 'skipped'
    badge.className = 'verify-badge'
    badge.dataset.verified = verified ? 'true' : 'false'
    badge.textContent = verified ? t`✓ Done` : t`Not verified yet`
    return badge
  }

  /**
   * Refresh only the footer + badge after a machine event: re-rendering the
   * whole step body on every sandbox keystroke would drop focus and typed
   * text, so the composer input path never rebuilds.
   */
  const refreshFooter = (): void => {
    const canAdvance = machine.canAdvance()
    if (canAdvance) nextBtn.removeAttribute('disabled')
    else nextBtn.setAttribute('disabled', '')
    notNowBtn.hidden = machine.states[machine.step] !== 'pending'
    const badge = body.querySelector<HTMLElement>('.verify-badge')
    if (badge) {
      const verified = canAdvance && machine.states[machine.step] !== 'skipped'
      badge.dataset.verified = verified ? 'true' : 'false'
      badge.textContent = verified ? t`✓ Done` : t`Not verified yet`
    }
  }

  const renderSandboxStep = (sandbox: HTMLElement): void => {
    const chips = document.createElement('div')
    chips.className = 'demo-chips'
    // BUG-30 (M0.3): the demo advertises REAL built-in skills derived from
    // BUILTIN_SKILLS — the old copy showcased `/explain-architecture` and
    // `/fix-bug`, which do not exist. M30: chips are the shared primitive.
    const demos = BUILTIN_SKILLS.slice(0, 3)
    const previews = new Map<string, string>()
    for (const skill of demos) {
      previews.set(skill.name, skill.description)
    }
    for (const skillKey of previews.keys()) {
      const chip = document.createElement('vx-chip') as HTMLElement & VxChipElement
      chip.setAttribute('selectable', '')
      chip.setAttribute('label', skillKey)
      if (selectedDemoSkill === skillKey) chip.setAttribute('selected', '')
      chip.textContent = '/' + skillKey
      chip.addEventListener('vx-select', () => {
        selectedDemoSkill = skillKey
        chips.querySelectorAll('vx-chip').forEach((c) => c.removeAttribute('selected'))
        chip.setAttribute('selected', '')
        animate(chip, { scale: Array(0.95, 1) }, { preset: 'press' })
        const composer = sandbox.querySelector<HTMLTextAreaElement>('textarea.sandbox-composer')
        if (composer) {
          composer.value = '/' + skillKey + ' '
          machine.sandboxInput(composer.value)
          refreshFooter()
          composer.focus()
        }
        const previewBox = sandbox.querySelector<HTMLElement>('.demo-preview')
        if (previewBox) previewBox.textContent = previews.get(selectedDemoSkill) || ''
      })
      chips.appendChild(chip)
    }

    const composer = document.createElement('textarea')
    composer.className = 'sandbox-composer'
    composer.setAttribute('aria-label', t`Sandbox composer — try a slash skill here`)
    composer.placeholder = t`Type / here to try a skill…`
    composer.addEventListener('input', () => {
      machine.sandboxInput(composer.value)
      refreshFooter()
    })

    const previewBox = document.createElement('div')
    previewBox.className = 'demo-preview'
    previewBox.textContent = previews.get(selectedDemoSkill) || ''

    sandbox.append(chips, composer, previewBox)
  }

  const renderWorkspaceStep = (sandbox: HTMLElement): void => {
    const folderBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
    const refreshFolderCta = (name: string | null): void => {
      folderBtn.className = 'folder-cta' + (name ? ' connected' : '')
      folderBtn.setAttribute('variant', 'soft')
      folderBtn.setAttribute('shape', 'square')
      folderBtn.replaceChildren(
        createLucideIcon(name ? 'check' : 'folder', 15, 'currentColor'),
        document.createTextNode(
          name ? t`Connected: ${name} (click to switch)` : t`Connect a Project Folder`
        )
      )
    }
    refreshFolderCta(null)
    folderBtn.addEventListener('click', async () => {
      animate(folderBtn, { scale: Array(0.97, 1) }, { preset: 'press' })
      const handle = await pickLocalFolder()
      if (handle) {
        notify({ title: t`Connected folder: ${handle.name}`, kind: 'success' })
        machine.workspaceResolved(handle.name, isBridgePaired())
        renderStep()
      }
    })

    const bridgeLine = document.createElement('div')
    bridgeLine.className = 'bridge-line'
    refreshBridgeLine(bridgeLine)

    sandbox.append(folderBtn, bridgeLine)
    // The workspace check is folder OR pairing: resolve the live folder
    // state (the M21 fs.status answer) and re-render when it lands.
    void loadConnectedFolderName().then((name) => {
      machine.workspaceResolved(name, isBridgePaired())
      if (machine.step === 'workspace' && !closing) {
        refreshFolderCta(name)
        renderStep()
      }
    })
  }

  const isBridgePaired = (): boolean => {
    try {
      return getSettingsSnapshot().bridge.pairingStatus === 'paired'
    } catch {
      // PAT-04 (M5): a storage failure must not break the tour — the
      // pairing line renders as unpaired and the folder path still verifies.
      return false
    }
  }

  const refreshBridgeLine = (bridgeLine: HTMLElement): void => {
    const paired = isBridgePaired()
    bridgeLine.classList.toggle('connected', paired)
    bridgeLine.replaceChildren(
      createLucideIcon(paired ? 'check' : 'link', 14, 'currentColor'),
      document.createTextNode(
        paired
          ? t`Bridge paired — signed requests enabled`
          : t`Bridge optional — pair it later from the popup`
      )
    )
  }

  const renderShortcutsStep = (sandbox: HTMLElement): void => {
    const grid = document.createElement('div')
    grid.className = 'shortcut-grid'
    const items = [
      { kbd: '/', lbl: t`Insert prompt skill` },
      { kbd: '@', lbl: t`Attach file or Pack folder` },
      { kbd: t`Save to file`, lbl: t`Hover any code block to write` },
      { kbd: 'Alt + ↓', lbl: t`Jump to last user prompt` },
    ]
    items.forEach((it) => {
      const sc = document.createElement('div')
      sc.className = 'shortcut-card'
      const k = document.createElement('span')
      k.className = 'kbd'
      k.textContent = it.kbd
      const l = document.createElement('span')
      l.className = 'shortcut-lbl'
      l.textContent = it.lbl
      sc.append(k, l)
      grid.appendChild(sc)
    })

    const cheatBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
    cheatBtn.className = 'cheat-cta'
    cheatBtn.setAttribute('variant', 'soft')
    cheatBtn.setAttribute('shape', 'square')
    cheatBtn.append(
      createLucideIcon('keyboard', 15, 'currentColor'),
      document.createTextNode(t`Open the shortcut cheat sheet`)
    )
    cheatBtn.addEventListener('click', () => {
      animate(cheatBtn, { scale: Array(0.97, 1) }, { preset: 'press' })
      // M37: the cheat-sheet feature owns the overlay; the tour verifies
      // the step through the same public seam (`isCheatSheetOpen`).
      void import('./cheat-sheet.ts').then((m) => {
        m.toggleCheatSheet()
        if (m.isCheatSheetOpen()) {
          machine.cheatSheetOpened()
          if (!closing) renderStep()
        }
      })
    })

    sandbox.append(grid, cheatBtn)
  }

  const stepCopy = (step: OnboardingStepId): { pill: string; title: string; desc: string } => {
    if (step === 'skills') {
      return {
        pill: t`Step 1 of 3 · Instant Prompts`,
        title: t`Type / anywhere to summon reusable skills`,
        desc: t`Try it in the sandbox below — the step completes when you invoke a real built-in skill.`,
      }
    }
    if (step === 'workspace') {
      return {
        pill: t`Step 2 of 3 · Zero-Server Workspace`,
        title: t`Attach files & pack entire folders with @`,
        desc: t`Connect a folder, or pair the bridge — either one completes the step.`,
      }
    }
    return {
      pill: t`Step 3 of 3 · Flow & Speed`,
      title: t`Built for effortless keyboard flow`,
      desc: t`Open the cheat sheet once to complete the step — every action stays out of your way until you need it.`,
    }
  }

  const renderStep = (): void => {
    dotEls.forEach((d, idx) =>
      d.classList.toggle('active', ONBOARDING_STEP_IDS[idx] === machine.step)
    )
    backBtn.hidden = machine.step === 'skills'
    notNowBtn.hidden = machine.states[machine.step] !== 'pending'
    nextBtn.textContent = machine.step === 'shortcuts' ? t`Start using Vexel` : t`Continue`
    // M38: Next stays disabled while the current step is pending — the
    // tour cannot silently advance past an unverified step. Attribute
    // presence disables the vx-button, so enabling REMOVES it.
    if (machine.canAdvance()) nextBtn.removeAttribute('disabled')
    else nextBtn.setAttribute('disabled', '')

    body.replaceChildren()

    const pill = document.createElement('div')
    pill.className = 'step-pill'

    const title = document.createElement('h2')
    title.className = 'title'

    const desc = document.createElement('p')
    desc.className = 'desc'

    const copy = stepCopy(machine.step)
    pill.textContent = copy.pill
    title.textContent = copy.title
    desc.textContent = copy.desc

    const sandbox = document.createElement('div')
    sandbox.className = 'sandbox'

    if (machine.step === 'skills') renderSandboxStep(sandbox)
    else if (machine.step === 'workspace') renderWorkspaceStep(sandbox)
    else renderShortcutsStep(sandbox)

    body.append(pill, title, desc, verifiedBadge(), sandbox)
    animate(body, { opacity: Array(0, 1), y: Array(6, 0) }, { preset: 'enter' })
  }
  backBtn.addEventListener('click', () => {
    if (machine.back()) renderStep()
  })
  notNowBtn.addEventListener('click', () => {
    // The M38 per-step escape: skip unblocks the tour, never verifies.
    machine.skipStep()
    renderStep()
  })
  nextBtn.addEventListener('click', () => {
    animate(nextBtn, { scale: Array(0.95, 1) }, { preset: 'press' })
    if (!machine.advance()) return
    if (machine.done) finishOnboarding()
    else renderStep()
  })
  skipBtn.addEventListener('click', finishOnboarding)
  renderStep()
  // After connect the dialog's box exists — animate the card itself (the
  // backdrop is the primitive's; scaling the light host would break its
  // fixed positioning).
  const box = dialog.box ?? (dialog as unknown as HTMLElement)
  animate(
    box,
    { opacity: Array(0, 1), scale: Array(0.94, 1), y: Array(12, 0) },
    { type: 'spring', stiffness: 460, damping: 32, mass: 0.75 }
  )
}
/**
 * BUG-30 (M0.3): the first-run tour opens on AI Mode conversations ONLY —
 * not on every Google search page. `opts.href` exists for tests; production
 * reads the live document URL.
 *
 * M38: the tour also mounts the contextual tips (`mountTips`, one per
 * session, never in streaming) and registers the popup re-open bridge
 * (`onboarding-open` tab message) — re-opening is explicit, so the
 * run-once-per-profile rule still applies to the automatic first run only.
 */
export function initOnboarding(
  notify: NotifyFn,
  opts?: { href?: string; adapter?: SiteAdapter | undefined }
): (() => void) | undefined {
  const href = opts?.href ?? (typeof window !== 'undefined' ? (window.location?.href ?? '') : '')
  if (!isAiModeConversationUrl(href)) return undefined
  let openTimer: number | undefined
  try {
    // M3 (milestones/M3.md): the onboarding flag lives in the versioned
    // settings namespace (migrated from the v0.3.x raw boolean); quota or
    // schema failures degrade to "show the tour again", never throw.
    void getVexelStores()
      .settings.onboarded.get()
      .then((res) => {
        if (res.ok && !res.value) {
          openTimer = window.setTimeout(() => openOnboardingModal(notify), 650)
        }
      })
  } catch {
    // PAT-04 (M5): storage unavailable → the tour gating stays with the
    // popup's in-context defaults; never block boot.
  }
  // M38: the tips controller rides the adapter's turn lifecycle (event-driven
  // — no timers); without an adapter the mount is inert but still disposed.
  const offTips = mountTips(notify, { adapter: opts?.adapter })
  // M38: the popup re-open bridge — the same tab-message pattern the M37
  // cheat-sheet commands bridge uses. No egress: the message stays on the
  // extension wire.
  const onMessage = (message: unknown): void => {
    if (
      !!message &&
      typeof message === 'object' &&
      (message as { type?: string }).type === ONBOARDING_OPEN_MESSAGE_TYPE
    ) {
      openOnboardingModal(notify)
    }
  }
  const chromeApi = (
    globalThis as unknown as {
      chrome?: {
        runtime?: {
          onMessage?: {
            addListener?: (fn: (message: unknown) => void) => void
            removeListener?: (fn: (message: unknown) => void) => void
          }
        }
      }
    }
  ).chrome?.runtime?.onMessage
  chromeApi?.addListener?.(onMessage)
  // M2 dispose() contract: cancel a pending open, unmount the tips, drop the
  // message listener. The storage read resolves asynchronously, so the
  // canceller is unconditional and tolerates the timer not being scheduled.
  return () => {
    if (openTimer !== undefined) {
      window.clearTimeout(openTimer)
    }
    offTips()
    chromeApi?.removeListener?.(onMessage)
  }
}
