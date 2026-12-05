/**
 * M9 (milestones/M9.md) — the native copy override is locale-neutral.
 *
 * M9.md scope pinned here:
 *   "Replace both `aria-label` queries in `code-repair.ts` and any other
 *    text matching."
 * M9.md acceptance criterion pinned here (quoted verbatim):
 *   - "No text-based label match remains in the repo (lint test)."
 *
 * The old override matched the clicked button's localized aria-label
 * (`copy`/`copier`) — a silent no-op in every other locale (the BUG-08
 * pattern on a different button). The `copy` event is the locale-neutral
 * seam: any clipboard write originating inside a repaired card is
 * intercepted; a collapsed selection (the card's copy control, Ctrl+C on
 * the card) is replaced with the repaired code, a real text selection
 * passes through untouched.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { scanAndRepairCodeBlocks } from '../../src/features/code-repair'

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

interface FakeClipboardData {
  payload: Map<string, string>
  setData: (type: string, value: string) => void
}

function fakeClipboardData(): FakeClipboardData {
  const payload = new Map<string, string>()
  return {
    payload,
    setData: (type: string, value: string) => payload.set(type, value),
  }
}

function dispatchCopy(target: Element, data: FakeClipboardData): Event {
  const ev = new Event('copy', { bubbles: true, cancelable: true })
  Object.defineProperty(ev, 'clipboardData', { value: data })
  target.dispatchEvent(ev)
  return ev
}

beforeEach(() => {
  document.body.innerHTML = ''
})

async function repairedCard(): Promise<HTMLElement> {
  // Heredoc + spilled sibling: the shape that produces a repair record
  // (mirrors the wave-based repair suite).
  document.body.innerHTML = `
    <div data-scope-id="turn" data-complete="true">
      <div data-subtree="aimc" data-container-id="main-col">
        <div data-hveid="CARD_COPY">
          <pre><code class="language-bash">#!/usr/bin/env bash
set -euo pipefail
cat << 'EOF' > app/src/main.rs
use std::path::Path;
fn run(base: &Path) {
    let out = Vec::new()</code></pre>
        </div>
        <div class="n6owBd awi2gc">    out.join("part")\n}</div>
      </div>
    </div>
  `
  // The bridge formatter is stubbed: it echoes the assembled code back.
  ;(globalThis as Record<string, unknown>).chrome = {
    runtime: {
      id: 'vexel-test',
      sendMessage: (_msg: unknown, cb?: (res: unknown) => void) => {
        setTimeout(() => {
          const code = document.querySelector('pre code')?.textContent || ''
          cb?.({ ok: true, data: { ok: true, formatted: code, engine: 'prettier' } })
        }, 20)
      },
    },
  }
  const card = document.querySelector('[data-hveid="CARD_COPY"]')!
  scanAndRepairCodeBlocks(document, () => {})
  await wait(120)
  return card as HTMLElement
}

describe('M9 — copy override via the copy event (no label text)', () => {
  it('a card copy control with NO aria-label still yields the repaired code', async () => {
    const card = await repairedCard()
    const data = fakeClipboardData()
    const ev = dispatchCopy(card, data)
    expect(ev.defaultPrevented).toBe(true)
    expect(data.payload.get('text/plain')).toContain('std::path')
  })

  it('a copy control whose aria-label is localized (ja) behaves identically', async () => {
    const card = await repairedCard()
    // The label is present but its TEXT must never be read: identical
    // outcome in every locale.
    const btn = document.createElement('button')
    btn.setAttribute('aria-label', 'コードをコピー')
    card.appendChild(btn)
    const data = fakeClipboardData()
    const ev = dispatchCopy(btn, data)
    expect(ev.defaultPrevented).toBe(true)
    expect(data.payload.get('text/plain')).toContain('std::path')
  })

  it('a real text selection passes through untouched', async () => {
    const card = await repairedCard()
    const data = fakeClipboardData()
    const readSelection = document.getSelection?.bind(document)
    if (!readSelection) return // environment without selection support
    const range = document.createRange()
    const pre = card.querySelector('pre')!
    range.selectNodeContents(pre)
    const selection = readSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
    try {
      const ev = dispatchCopy(card, data)
      expect(ev.defaultPrevented).toBe(false)
      expect(data.payload.size).toBe(0)
    } finally {
      selection?.removeAllRanges()
    }
  })

  it('copies outside a repaired card are untouched', async () => {
    const data = fakeClipboardData()
    document.body.innerHTML = '<div id="plain"><p>not a code card</p></div>'
    const ev = dispatchCopy(document.querySelector('#plain')!, data)
    expect(ev.defaultPrevented).toBe(false)
    expect(data.payload.size).toBe(0)
  })
})
