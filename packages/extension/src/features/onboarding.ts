import { t } from '@lingui/core/macro'
import '../i18n'
// adoptVexelTheme is a value import from '@vexel/ui', so the package (and
// with it the M30 primitive registrations) is always evaluated in this realm.
import { adoptVexelTheme } from '@vexel/ui'
import type { VxButtonElement, VxChipElement, VxDialogElement } from '@vexel/ui'
import type { NotifyFn } from './notify'
import { animate } from './waapi'
import { getVexelStores } from '../storage/namespaces'
import { isAiModeConversationUrl } from './ai-mode-url'
import { BUILTIN_SKILLS } from './builtin-skills'
import { createLucideIcon } from './icons'
import { loadConnectedFolderName, pickLocalFolder } from './local-fs'

/**
 * M30 (milestones/M30.md) — the onboarding tour migrates to the shared
 * primitives: the modal shell is `vx-dialog` (role=dialog, aria-modal, the
 * accessible name, and the BUG-30 focus trap/restore live in the primitive
 * — see packages/ui/test/components/overlays.test.ts), the actions are
 * `vx-button`, and the demo skills are `vx-chip`. The surface keeps only
 * its layout CSS (top bar, step body, footer); control chrome comes from
 * the primitives' token styles.
 */
const ONBOARDING_CSS = [
  ':host { all: initial; color-scheme: light; }',
  '.top-bar { display: flex; align-items: center; justify-content: space-between; padding: 18px 22px 0 22px; }',
  '.brand { display: inline-flex; align-items: center; gap: 10px; font-size: 14.5px; font-weight: 600; color: #1f1f1f; letter-spacing: -0.01em; }',
  '.brand-logo { width: 30px; height: 30px; border-radius: 8px; object-fit: cover; flex-shrink: 0; box-shadow: 0 2px 8px rgba(26, 115, 232, 0.25); }',
  '.body { padding: 20px 24px 22px 24px; }',
  '.step-pill { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; background: #e8f0fe; color: #1967d2; font-size: 11px; font-weight: 600; margin-bottom: 10px; }',
  '.title { margin: 0 0 8px 0; font-size: 20px; font-weight: 600; color: #1f1f1f; letter-spacing: -0.02em; line-height: 1.25; }',
  '.desc { margin: 0 0 18px 0; font-size: 13.5px; color: #5f6368; line-height: 1.5; }',
  '.sandbox { background: #f8f9fa; border: 1px solid #e8eaed; border-radius: 14px; padding: 14px; margin-bottom: 18px; }',
  '.demo-chips { display: flex; flex-wrap: wrap; gap: 8px; }',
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
  'vx-button.folder-cta::part(button) { width: 100%; height: auto; padding: 11px 16px; border-radius: 12px; font-size: 13px; background: #f0f6ff; color: #1967d2; border: 1px dashed #a8c7fa; }',
  'vx-button.folder-cta::part(button):hover { background: #e8f0fe; border-color: #1a73e8; }',
  'vx-button.folder-cta.connected::part(button) { border-style: solid; border-color: #ceead6; background: #e6f4ea; color: #137333; }',
].join('\n')

export function openOnboardingModal(notify: NotifyFn): void {
  if (document.getElementById('vexel-onboarding-host')) return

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
  const dotEls = Array(0, 1, 2).map(() => {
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

  const nextBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
  nextBtn.setAttribute('variant', 'primary')
  nextBtn.setAttribute('size', 'sm')

  actions.append(backBtn, nextBtn)
  footer.append(dotsWrap, actions)

  dialog.append(topBar, body, footer)
  shadow.append(styleEl, dialog)
  document.body.appendChild(host)
  // Open after connect: the dialog's first-connect render builds its shadow
  // box; opening then runs the initial-focus rule (first focusable = Skip).
  dialog.setAttribute('open', '')

  let step = 0
  let connectedFolderName = ''
  let selectedDemoSkill = 'review-pr'

  loadConnectedFolderName().then((name) => {
    if (name) {
      connectedFolderName = name
      if (step === 1) renderStep()
    }
  })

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

  const renderStep = () => {
    dotEls.forEach((d, idx) => d.classList.toggle('active', idx === step))
    backBtn.hidden = step === 0
    nextBtn.textContent = step === 2 ? t`Start using Vexel` : t`Continue`

    body.replaceChildren()

    const pill = document.createElement('div')
    pill.className = 'step-pill'

    const title = document.createElement('h2')
    title.className = 'title'

    const desc = document.createElement('p')
    desc.className = 'desc'

    const sandbox = document.createElement('div')
    sandbox.className = 'sandbox'

    if (step === 0) {
      pill.textContent = t`Step 1 of 3 · Instant Prompts`
      title.textContent = t`Type / anywhere to summon reusable skills`
      desc.textContent = t`Turn repetitive engineering prompts into one-keystroke slash commands—ready out of the box with zero setup.`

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
          if (selectedDemoSkill === skillKey) return
          selectedDemoSkill = skillKey
          chips.querySelectorAll('vx-chip').forEach((c) => c.removeAttribute('selected'))
          chip.setAttribute('selected', '')
          animate(chip, { scale: Array(0.95, 1) }, { preset: 'press' })
          previewBox.textContent = previews.get(selectedDemoSkill) || ''
          animate(previewBox, { opacity: Array(0.45, 1) }, { preset: 'press' })
        })
        chips.appendChild(chip)
      }

      const previewBox = document.createElement('div')
      previewBox.className = 'demo-preview'
      previewBox.textContent = previews.get(selectedDemoSkill) || ''
      sandbox.append(chips, previewBox)
    } else if (step === 1) {
      pill.textContent = t`Step 2 of 3 · Zero-Server Workspace`
      title.textContent = t`Attach files & pack entire folders with @`
      desc.textContent = t`Connect any local folder directly in Chrome—no terminal or background server needed. Pack codebases or write AI code blocks straight to disk.`
      const folderBtn = document.createElement('vx-button') as HTMLElement & VxButtonElement
      folderBtn.className = 'folder-cta' + (connectedFolderName ? ' connected' : '')
      folderBtn.setAttribute('variant', 'soft')
      folderBtn.setAttribute('shape', 'square')
      folderBtn.append(
        createLucideIcon(connectedFolderName ? 'check' : 'folder', 15, 'currentColor'),
        document.createTextNode(
          connectedFolderName
            ? t`Connected: ${connectedFolderName} (click to switch)`
            : t`Connect a Project Folder`
        )
      )
      folderBtn.addEventListener('click', async () => {
        animate(folderBtn, { scale: Array(0.97, 1) }, { preset: 'press' })
        const handle = await pickLocalFolder()
        if (handle) {
          connectedFolderName = handle.name
          const folderName = handle.name
          notify({ title: t`Connected folder: ${folderName}`, kind: 'success' })
          renderStep()
        }
      })
      sandbox.appendChild(folderBtn)
    } else {
      pill.textContent = t`Step 3 of 3 · Flow & Speed`
      title.textContent = t`Built for effortless keyboard flow`
      desc.textContent = t`Every action is designed to stay out of your way until the exact millisecond you need it.`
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
      sandbox.appendChild(grid)
    }
    body.append(pill, title, desc, sandbox)
    animate(body, { opacity: Array(0, 1), y: Array(6, 0) }, { preset: 'enter' })
  }
  backBtn.addEventListener('click', () => {
    if (step > 0) {
      step--
      renderStep()
    }
  })
  nextBtn.addEventListener('click', () => {
    animate(nextBtn, { scale: Array(0.95, 1) }, { preset: 'press' })
    if (step < 2) {
      step++
      renderStep()
    } else {
      finishOnboarding()
    }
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
 */
export function initOnboarding(
  notify: NotifyFn,
  opts?: { href?: string }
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
  // M2 dispose() contract: the modal is element-scoped; cancel a pending
  // open. The storage read resolves asynchronously, so the canceller is
  // unconditional and tolerates the timer not being scheduled yet.
  return () => {
    if (openTimer !== undefined) {
      window.clearTimeout(openTimer)
    }
  }
}
