/**
 * skill-editor — the M89 editor surface (DOM tests).
 *
 * milestones/M89.md scope pinned here (quoted verbatim):
 *   "Live preview with sample inputs and token meter." ← the preview pane
 *   updates from the parsed draft; every declared input renders a sample
 *   field; the token meter shows the M42 estimate of the EXACT preview
 *   text ("Preview equals inserted text" — the M87 structural guarantee:
 *   test-run dispatches the same source and values the preview rendered).
 *   "Lint feedback inline." ← the validator's violations and warnings list
 *   under the form, updated live from the same parse the save gate uses.
 *   "Test-run inserts rendered text into the composer." ← the surface
 *   dispatches the M87 `vexel-template-insert` event with the declared
 *   inputs and collected sample values; it NEVER submits the composer —
 *   there is no send seam in this module.
 *
 * Acceptance criteria pinned here:
 *   - "Keyboard accessible editor." — every control is a real button /
 *     input / textarea with an accessible name, none is tab-negative,
 *     Escape closes the dialog and focus returns to the opener.
 *   - "Invalid skills cannot be saved without override." — Save on an
 *     invalid draft calls nothing and surfaces the validator's codes; the
 *     override affordance is an explicit second button that passes
 *     force: true.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  TEMPLATE_INSERT_EVENT,
  type TemplateInsertDetail,
} from '../../src/features/prompt-template'
import {
  SKILL_EDITOR_OPEN_EVENT,
  closeSkillEditor,
  getOpenSkillEditor,
  initSkillEditor,
  openSkillEditor,
  type SkillEditorSavePayload,
} from '../../src/features/skill-editor'

const INITIAL_RAW = [
  '---',
  'name: review-pr',
  'description: Reviews a diff with severity-ranked findings.',
  'inputs:',
  '  - id: focus',
  '    kind: text',
  '    required: true',
  '---',
  '',
  'Review {{focus}}. Report findings by severity.',
].join('\n')

let saved: SkillEditorSavePayload[] = []

function deps(): { saveSkill: (p: SkillEditorSavePayload) => Promise<{ ok: true }> } {
  return {
    saveSkill: vi.fn(async (p: SkillEditorSavePayload) => {
      saved.push(p)
      return { ok: true }
    }),
  }
}

function shadow(): ShadowRoot {
  const host = document.querySelector('vexel-skill-editor')
  expect(host, 'editor host mounted').toBeTruthy()
  expect(host!.getAttribute('data-vexel-ui')).toBe('true')
  return (host as unknown as { shadowRoot: ShadowRoot }).shadowRoot as ShadowRoot
}

function byLabel(root: ShadowRoot, label: string): HTMLElement | null {
  return (
    Array.from(root.querySelectorAll<HTMLElement>('[aria-label]')).find(
      (el) => el.getAttribute('aria-label') === label
    ) ?? null
  )
}

function type(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  document.body.innerHTML = ''
  saved = []
})

afterEach(() => {
  closeSkillEditor()
  document.body.innerHTML = ''
})

describe('M89: "Keyboard accessible editor."', () => {
  it('mounts only named, focusable controls — none tab-negative', () => {
    openSkillEditor(deps())
    const root = shadow()
    const controls = root.querySelectorAll('button, input, textarea')
    expect(controls.length).toBeGreaterThan(5)
    for (const el of controls) {
      const name =
        el.getAttribute('aria-label') ??
        (el.tagName === 'BUTTON' ? el.textContent?.trim() : el.textContent?.trim())
      expect(name, `${el.tagName} must have an accessible name`).not.toBe('')
      expect(name).not.toBeNull()
      expect(el.getAttribute('tabindex')).not.toBe('-1')
    }
    expect(root.querySelector('[role="dialog"]')).toBeTruthy()
  })

  it('Escape closes the dialog and focus returns to the opener', () => {
    const opener = document.createElement('button')
    opener.textContent = 'open'
    document.body.append(opener)
    // linkedom does not model document.activeElement, so the BUG-30
    // restore contract is pinned by simulating it: activeElement follows
    // the focus() call record, and the LAST focus() after teardown must
    // land on the opener (the saveFocus seam's whole job).
    const focusCalls: HTMLElement[] = []
    const doc = document as unknown as { activeElement: HTMLElement | null }
    const docProto = Object.getPrototypeOf(document) as PropertyDescriptorMap
    const activeDesc = Object.getOwnPropertyDescriptor(docProto, 'activeElement')
    Object.defineProperty(document, 'activeElement', {
      configurable: true,
      get: () => focusCalls.at(-1) ?? null,
    })
    const proto = (globalThis as { HTMLElement: { prototype: { focus: () => void } } }).HTMLElement
      .prototype as { focus: () => void }
    const originalFocus = proto.focus
    proto.focus = function (this: HTMLElement) {
      focusCalls.push(this)
    }
    try {
      opener.focus()
      expect(doc.activeElement).toBe(opener)
      openSkillEditor(deps())
      const root = shadow()
      const textarea = root.querySelector('textarea') as HTMLTextAreaElement
      textarea.focus()
      textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      expect(getOpenSkillEditor()).toBeNull()
      expect(document.querySelector('vexel-skill-editor')).toBeNull()
      expect(focusCalls.at(-1)).toBe(opener)
    } finally {
      proto.focus = originalFocus
      if (activeDesc) Object.defineProperty(document, 'activeElement', activeDesc)
      else delete (document as unknown as Record<string, unknown>).activeElement
    }
  })

  it('opens through the SKILL_EDITOR_OPEN_EVENT seam with the initial draft', () => {
    const dispose = initSkillEditor({
      ui: { notify: () => ({ close() {} }) },
      log: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} },
    } as never)
    try {
      document.dispatchEvent(
        new CustomEvent(SKILL_EDITOR_OPEN_EVENT, { detail: { raw: INITIAL_RAW } })
      )
      expect(getOpenSkillEditor()).not.toBeNull()
      const name = byLabel(shadow(), 'Skill name') as HTMLInputElement
      expect(name.value).toBe('review-pr')
    } finally {
      dispose()
    }
  })
})

describe('M89: "Live preview with sample inputs and token meter."', () => {
  it('renders sample fields for declared inputs and previews their values', () => {
    openSkillEditor(deps(), INITIAL_RAW)
    const root = shadow()
    const sample = byLabel(root, 'Sample value for focus') as HTMLInputElement
    expect(sample, 'declared inputs render sample fields').toBeTruthy()
    type(sample, 'the staged diff')
    const preview = byLabel(root, 'Preview')
    expect(preview?.textContent).toContain('Review the staged diff.')
    const tokens = byLabel(root, 'Token estimate')
    expect(Number(tokens?.textContent)).toBeGreaterThan(0)
  })

  it('updates the preview live as the body textarea changes', () => {
    openSkillEditor(deps(), INITIAL_RAW)
    const root = shadow()
    const sample = byLabel(root, 'Sample value for focus') as HTMLInputElement
    type(sample, 'the staged diff')
    const body = byLabel(root, 'Skill body') as HTMLTextAreaElement
    type(body, 'Now review {{focus}} carefully.')
    expect(byLabel(root, 'Preview')?.textContent).toContain('Now review the staged diff carefully.')
  })
})

describe('M89: "Lint feedback inline."', () => {
  it('lists the validator violations as the draft goes invalid', () => {
    openSkillEditor(deps(), INITIAL_RAW)
    const root = shadow()
    const description = byLabel(root, 'Description') as HTMLInputElement
    type(description, '')
    const lint = byLabel(root, 'Lint feedback')
    expect(lint?.textContent).toContain('MISSING_DESCRIPTION')
  })
})

describe('M89: "Invalid skills cannot be saved without override."', () => {
  it('Save on an invalid draft calls nothing; the override button forces', async () => {
    const d = deps()
    openSkillEditor(d, INITIAL_RAW)
    const root = shadow()
    const description = byLabel(root, 'Description') as HTMLInputElement
    type(description, '')
    const save = byLabel(root, 'Save skill') as HTMLButtonElement
    save.click()
    await vi.waitFor(() => {
      expect(saved.length).toBe(0)
      expect(byLabel(root, 'Override and save skill')).toBeTruthy()
    })
    const override = byLabel(root, 'Override and save skill') as HTMLButtonElement
    override.click()
    await vi.waitFor(() => {
      expect(saved.length).toBe(1)
      expect(saved[0]?.force).toBe(true)
      expect(saved[0]?.name).toBe('review-pr')
      expect(saved[0]?.relPath).toBe('skills/review-pr/SKILL.md')
    })
  })

  it('Save on a valid draft calls the port once without force', async () => {
    const d = deps()
    openSkillEditor(d, INITIAL_RAW)
    const root = shadow()
    const body = byLabel(root, 'Skill body') as HTMLTextAreaElement
    type(body, 'Review {{focus}}.')
    const sample = byLabel(root, 'Sample value for focus') as HTMLInputElement
    type(sample, 'the diff')
    ;(byLabel(root, 'Save skill') as HTMLButtonElement).click()
    await vi.waitFor(() => {
      expect(saved.length).toBe(1)
      expect(saved[0]?.force).toBe(false)
    })
  })
})

describe('M89: "Test-run inserts rendered text into the composer."', () => {
  it('dispatches the M87 insert event with the previewed source and values', () => {
    openSkillEditor(deps(), INITIAL_RAW)
    const root = shadow()
    const sample = byLabel(root, 'Sample value for focus') as HTMLInputElement
    type(sample, 'the staged diff')
    const events: TemplateInsertDetail[] = []
    const onInsert = (event: Event): void => {
      events.push((event as CustomEvent<TemplateInsertDetail>).detail)
    }
    document.addEventListener(TEMPLATE_INSERT_EVENT, onInsert)
    ;(byLabel(root, 'Test run (insert without sending)') as HTMLButtonElement).click()
    document.removeEventListener(TEMPLATE_INSERT_EVENT, onInsert)
    expect(events.length).toBe(1)
    expect(events[0]?.source).toContain('Review {{focus}}.')
    expect(events[0]?.values['focus']).toBe('the staged diff')
  })
})

describe('M89: the feature is registered and killable', () => {
  it('initSkillEditor opens on the shortcut seam and disposes clean', () => {
    const dispose = initSkillEditor({
      ui: { notify: () => ({ close() {} }) },
      log: { warn: () => {}, info: () => {}, error: () => {}, debug: () => {} },
    } as never)
    document.dispatchEvent(new CustomEvent(SKILL_EDITOR_OPEN_EVENT, { detail: {} }))
    expect(getOpenSkillEditor()).not.toBeNull()
    closeSkillEditor()
    dispose()
    document.dispatchEvent(new CustomEvent(SKILL_EDITOR_OPEN_EVENT, { detail: {} }))
    expect(getOpenSkillEditor()).toBeNull()
  })
})
