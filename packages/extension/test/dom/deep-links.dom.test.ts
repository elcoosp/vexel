/**
 * deep-links — the M147 review card (DOM tests).
 *
 *   M147 (milestones/M147.md): "Review dialog showing exactly what will be
 *   installed." / "Abuse protections (no auto-install)."
 *
 * Acceptance criteria pinned here (quoted verbatim):
 *   - "Links never install without review." — the card renders the exact
 *     rows and routes Install ONLY through the fingerprint confirm; the
 *     memory ports record every attempt, so "nothing installed without
 *     the dialog" is observable.
 *   - "Malformed links rejected." — a refused link renders the named
 *     refusal and NO install button exists at all.
 *   - "Generated links round-trip." (generator surface) — covered in
 *     test/unit/deep-links.test.ts; here the card consumes a GENERATED
 *     link end-to-end (generate → review → install → port call).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { buildDeepLink, type ContextPackV1, type WorkflowV1 } from '@vexel/core'
import {
  closeDeepLinkCard,
  openDeepLinkReviewCard,
  type DeepLinkCardDeps,
  type DeepLinkInstallPorts,
} from '../../src/features/deep-links'

// ---------------------------------------------------------------------------
// Ambient document swapping (the card mounts into document.body)
// ---------------------------------------------------------------------------

const globals = globalThis as unknown as {
  document: Document
}
let savedDocument: Document | null = null

function useDom(): void {
  const dom = parseHTML('<!doctype html><html><body></body></html>')
  savedDocument = globals.document
  globals.document = dom.document as unknown as Document
}

function restoreDom(): void {
  if (savedDocument !== null) globals.document = savedDocument
  savedDocument = null
}

beforeEach(() => {
  useDom()
})

afterEach(() => {
  closeDeepLinkCard()
  restoreDom()
})

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const SKILL_MD = [
  '---',
  'name: shared-skill',
  'description: A skill shared through a deep link',
  '---',
  '',
  'Greet the reviewer.',
  '',
].join('\n')

const PACK: ContextPackV1 = {
  version: 1,
  id: 'shared-pack',
  name: 'Shared Pack',
  selections: ['src/a.ts'],
  includeGlobs: [],
  excludeGlobs: [],
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
}

const WORKFLOW: WorkflowV1 = {
  schema: 'vexel.workflow/v1',
  id: 'shared-flow',
  name: 'Shared Flow',
  description: 'A shared two-step walkthrough',
  entry: 'step-1',
  steps: [{ id: 'step-1', prompt: 'Read the diff.' }],
}

function b64url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url')
}

function memoryPorts(): DeepLinkInstallPorts & {
  skills: string[]
  packs: ContextPackV1[]
  workflows: WorkflowV1[]
} {
  const skills: string[] = []
  const packs: ContextPackV1[] = []
  const workflows: WorkflowV1[] = []
  return {
    skills,
    packs,
    workflows,
    saveSkill: async (raw) => {
      skills.push(raw)
      return { ok: true }
    },
    persistPack: async (pack) => {
      packs.push(pack)
      return { ok: true }
    },
    persistWorkflow: async (workflow) => {
      workflows.push(workflow)
      return { ok: true }
    },
  }
}

function cardDeps(
  link: string,
  ports = memoryPorts()
): DeepLinkCardDeps & {
  ports: typeof ports
} {
  return {
    link,
    notify: vi.fn(),
    ports,
  }
}

/** The parse is async — settle the microtasks the card rides. */
async function flush(times = 3): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

function shadowCard(): { card: HTMLElement; shadow: ShadowRoot } {
  const host = document.querySelector('vexel-deep-link')!
  const shadow = host.shadowRoot as ShadowRoot
  return { card: shadow.querySelector('.card')!, shadow }
}

async function openAndWait(deps: DeepLinkCardDeps) {
  const handle = openDeepLinkReviewCard(deps)
  await flush()
  return handle
}

// ---------------------------------------------------------------------------
// "Malformed links rejected." — the refusal card has no install path
// ---------------------------------------------------------------------------

describe('M147 refusal card (acceptance: "Malformed links rejected.")', () => {
  it('renders the named refusal for a foreign scheme and mounts no install button', async () => {
    const handle = await openAndWait(cardDeps('javascript://import/skill?p=AAA'))
    expect(handle.link).toBeNull()
    const { card } = shadowCard()
    const refuse = card.querySelector('.refuse')
    expect(refuse).not.toBeNull()
    expect(refuse?.textContent).toContain('scheme')
    const buttons = Array.from(card.querySelectorAll('button'))
    expect(buttons.some((b) => b.className === 'install')).toBe(false)
  })

  it('renders the refusal for an unknown kind with no rows block', async () => {
    const handle = await openAndWait(cardDeps('web+vexel://run/exec?p=AAA'))
    expect(handle.link).toBeNull()
    const { card } = shadowCard()
    expect(card.querySelector('.rows')).toBeNull()
    expect(card.querySelector('.refuse')).not.toBeNull()
  })
})

// ---------------------------------------------------------------------------
// "Review dialog showing exactly what will be installed."
// ---------------------------------------------------------------------------

describe('M147 review card (the exact rows + the confirm gate)', () => {
  it('renders the review rows and warnings for an unsigned skill link', async () => {
    const url = 'web+vexel://import/skill?p=' + b64url(SKILL_MD)
    const handle = await openAndWait(cardDeps(url))
    expect(handle.link?.kind).toBe('skill')
    const { card } = shadowCard()
    const rows = card.querySelector('.rows')
    expect(rows?.textContent).toContain('shared-skill')
    expect(rows?.textContent).toContain('unsigned')
    const warns = card.querySelector('.warns')
    expect(warns?.textContent).toContain('unsigned')
    const install = card.querySelector('button.install')
    expect(install).not.toBeNull()
  })

  it('a matching fingerprint install routes the skill to the save port', async () => {
    const ports = memoryPorts()
    const url = 'web+vexel://import/skill?p=' + b64url(SKILL_MD)
    const deps = cardDeps(url, ports)
    const handle = await openAndWait(deps)
    const { card } = shadowCard()
    const install = card.querySelector('button.install') as HTMLButtonElement
    install.click()
    await flush()
    expect(ports.skills).toEqual([SKILL_MD])
    expect(handle.installs).toEqual([{ route: 'skill-install', name: 'shared-skill' }])
    expect(handle.link).not.toBeNull()
    // The card closes after a successful install.
    expect(document.querySelector('vexel-deep-link')).toBeNull()
  })

  it('the pack and workflow routes land in their namespaces', async () => {
    const packPorts = memoryPorts()
    await openAndWait(
      cardDeps('web+vexel://import/pack?p=' + b64url(JSON.stringify(PACK)), packPorts)
    )
    ;(shadowCard().card.querySelector('button.install') as HTMLButtonElement).click()
    await flush()
    expect(packPorts.packs).toHaveLength(1)
    expect(packPorts.packs[0]?.id).toBe('shared-pack')

    const wfPorts = memoryPorts()
    await openAndWait(
      cardDeps('web+vexel://import/workflow?p=' + b64url(JSON.stringify(WORKFLOW)), wfPorts)
    )
    ;(shadowCard().card.querySelector('button.install') as HTMLButtonElement).click()
    await flush()
    expect(wfPorts.workflows).toHaveLength(1)
    expect(wfPorts.workflows[0]?.id).toBe('shared-flow')
  })

  it('a port failure keeps the card open and names the failure', async () => {
    const ports = memoryPorts()
    ports.saveSkill = async () => ({ ok: false, error: 'the workspace refused the save' })
    const deps = cardDeps('web+vexel://import/skill?p=' + b64url(SKILL_MD), ports)
    await openAndWait(deps)
    ;(shadowCard().card.querySelector('button.install') as HTMLButtonElement).click()
    await flush()
    expect(document.querySelector('vexel-deep-link')).not.toBeNull()
    expect(deps.notify).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'warning', title: 'the workspace refused the save' })
    )
  })

  it('the generated link round-trips through the card end-to-end', async () => {
    const built = await buildDeepLink({ kind: 'pack', payloadText: JSON.stringify(PACK) })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const ports = memoryPorts()
    await openAndWait(cardDeps(built.url, ports))
    ;(shadowCard().card.querySelector('button.install') as HTMLButtonElement).click()
    await flush()
    expect(ports.packs[0]?.id).toBe('shared-pack')
  })

  it('closing the card keeps no state behind', async () => {
    await openAndWait(cardDeps('web+vexel://import/skill?p=' + b64url(SKILL_MD)))
    closeDeepLinkCard()
    expect(document.querySelector('vexel-deep-link')).toBeNull()
  })
})
