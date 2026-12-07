/**
 * M18 (milestones/M18.md) — the findings dialog before attach.
 *
 * Plan scope pinned here, quoted from milestones/M18.md:
 *   "UI: findings list in a dialog before attach, one-click redact
 *    (`<REDACTED:aws-key>`), 'never for this file'."
 *
 * The dialog renders the MASKED findings the bridge report carries (the
 * raw secret never reaches the UI) and resolves to attach / redact /
 * allow-attach / cancel. The paste path keeps the M0 contract: warn-mode
 * findings surface as a toast while the attachment still succeeds, so the
 * paste is never lost (BUG-05d).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { SecretFinding } from '@vexel/core'
import { showSecretsDialog } from '../../src/features/secrets-dialog'
import { interceptLargePaste } from '../../src/features/file-upload'
import { decideOutboundScan } from '../../src/features/secrets-scan'

const FINDINGS: readonly SecretFinding[] = [
  { ruleId: 'aws-access-key-id', line: 3, col: 19, preview: 'AKIA••••••••••••••C2', length: 20 },
]

class MockDT {
  items = {
    files: [] as File[],
    add(f: File) {
      this.files.push(f)
    },
  }
  get files() {
    return this.items.files as unknown as FileList
  }
}
class MockDE extends Event {
  dataTransfer: unknown
  constructor(t: string, i?: { dataTransfer?: unknown }) {
    super(t, i)
    this.dataTransfer = i?.dataTransfer
  }
}

function buttons(shadow: ShadowRoot): HTMLButtonElement[] {
  return Array.from(shadow.querySelectorAll('button'))
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('M18 — secrets dialog', () => {
  it('lists the masked findings with rule id, line/col and preview (no raw secret)', () => {
    let resolved: { action: string } | null = null
    const done = showSecretsDialog({
      relPath: 'src/deploy.ts',
      findings: FINDINGS,
      onAllowlist: async () => true,
    }).then((choice) => {
      resolved = choice
    })
    const host = document.querySelector('[data-vexel-ui="true"]') as HTMLElement
    expect(host).not.toBeNull()
    const shadow = host.shadowRoot as ShadowRoot
    const text = Array.from(shadow.querySelectorAll('p, li, span'))
      .map((el) => el.textContent ?? '')
      .join('\n')
    expect(text).toContain('src/deploy.ts')
    expect(text).toContain('aws-access-key-id')
    expect(text).toContain('AKIA••••••••••••••C2')
    // The raw secret never rides on the dialog.
    expect(text).not.toContain(['QZXD', '4PLNK7ZJBOC2'].join(''))
    expect(resolved).toBeNull()
    void done
  })

  it('one-click redact resolves with action=redact and closes the dialog', async () => {
    const pending = showSecretsDialog({
      relPath: 'src/deploy.ts',
      findings: FINDINGS,
      onAllowlist: async () => true,
    })
    const host = document.querySelector('[data-vexel-ui="true"]') as HTMLElement
    const redactBtn = buttons(host.shadowRoot as ShadowRoot).find(
      (b) => b.textContent === 'Attach redacted'
    )
    expect(redactBtn).toBeDefined()
    redactBtn?.click()
    const choice = await pending
    expect(choice.action).toBe('redact')
    expect(document.querySelector('[data-vexel-ui="true"]')).toBeNull()
  })

  it("'Attach anyway' resolves with action=attach", async () => {
    const pending = showSecretsDialog({
      relPath: 'src/deploy.ts',
      findings: FINDINGS,
      onAllowlist: async () => true,
    })
    const host = document.querySelector('[data-vexel-ui="true"]') as HTMLElement
    const attachBtn = buttons(host.shadowRoot as ShadowRoot).find(
      (b) => b.textContent === 'Attach anyway'
    )
    attachBtn?.click()
    expect((await pending).action).toBe('attach')
  })

  it("'Never for this file' persists the allowlist entry and resolves allow-attach", async () => {
    const allowedRules: string[][] = []
    const pending = showSecretsDialog({
      relPath: 'src/deploy.ts',
      findings: FINDINGS,
      onAllowlist: async (rules) => {
        allowedRules.push(rules)
        return true
      },
    })
    const host = document.querySelector('[data-vexel-ui="true"]') as HTMLElement
    const allowBtn = buttons(host.shadowRoot as ShadowRoot).find(
      (b) => b.textContent === 'Never for this file'
    )
    allowBtn?.click()
    expect((await pending).action).toBe('allow-attach')
    expect(allowedRules).toEqual([['aws-access-key-id']])
  })

  it('a failed allowlist write keeps the dialog open for the other actions', async () => {
    const pending = showSecretsDialog({
      relPath: 'src/deploy.ts',
      findings: FINDINGS,
      onAllowlist: async () => false,
    })
    const host = document.querySelector('[data-vexel-ui="true"]') as HTMLElement
    const allowBtn = buttons(host.shadowRoot as ShadowRoot).find(
      (b) => b.textContent === 'Never for this file'
    )
    allowBtn?.click()
    await new Promise((r) => setTimeout(r, 0))
    expect(document.querySelector('[data-vexel-ui="true"]')).not.toBeNull()
    const cancelBtn = buttons(host.shadowRoot as ShadowRoot).find((b) => b.textContent === 'Cancel')
    expect(cancelBtn).toBeDefined()
    // Cancel exists via Esc too; click a cancel path if present.
    cancelBtn?.click()
    expect((await pending).action).toBe('cancel')
  })
})

describe('M18 — paste path keeps the never-lose-a-paste contract', () => {
  beforeEach(() => {
    ;(globalThis as Record<string, unknown>).DataTransfer = MockDT
    ;(globalThis as Record<string, unknown>).DragEvent = MockDE
  })

  it('warn mode (default) attaches a secret-bearing paste and surfaces findings', async () => {
    const toasts: Array<{ message: string; kind?: string }> = []
    document.body.innerHTML =
      '<form id="composer"><textarea id="prompt"></textarea><input type="file" id="form-input" /></form>'
    const target = document.getElementById('prompt') as HTMLTextAreaElement
    const result = await interceptLargePaste(
      target,
      ['AWS_ACCE', ['SS_KEY_I', 'D=AKIAQZXD4PLNK7ZJBOC2\\\\nplain note'].join('')].join(''),
      (input) => toasts.push({ message: input.title, kind: input.kind })
    )
    expect(result).toBe('attached')
    expect(toasts.some((t) => t.message.includes('aws-access-key-id'))).toBe(true)
  })

  it('the block decision (decideOutboundScan) is the one the caller checks before preventDefault', () => {
    // In block mode nothing is attached and the paste flows through —
    // pinned at the decision level (the DOM paste listener only proceeds
    // when decideOutboundScan says so, via interceptLargePaste).
    const out = decideOutboundScan(
      ['AWS_ACCE', ['SS_KEY_I', 'D=AKIAQZXD4PLNK7ZJBOC2'].join('')].join(''),
      'block'
    )
    expect(out.proceed).toBe(false)
    expect(out.content).toBe('')
  })
})
