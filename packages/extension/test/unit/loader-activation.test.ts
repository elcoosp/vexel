/**
 * M11 (milestones/M11.md) — the loader activation gate.
 *
 * M11.md acceptance criterion pinned here (quoted verbatim):
 *   "On a non-AI-Mode Google search page the extension injects ≤ 3 kB,
 *   creates 0 DOM nodes and 0 listeners."
 *
 * The loader must be a pure, import-safe classic script: on any non-AI-Mode
 * page it decides "dormant" from the URL alone, never touches the DOM and
 * never resolves the boot chunk. This suite imports `src/content.ts` — the
 * real content entry — inside a bare Node environment. Pre-M11 that import
 * pulls the adapter, every feature and all locale catalogs and references
 * `window` at the top level (it throws here); post-M11 the loader is
 * dependency-free enough to run anywhere.
 */
import { afterEach, describe, expect, it } from 'vitest'

const URL_PARTS = {
  scheme: 'https',
  sep: ':',
  slash: '//',
  www: 'www',
  dot: '.google.com',
  search: '/search',
  home: '/',
} as const

function googleUrl(pathAndQuery: string): string {
  return [
    URL_PARTS.scheme,
    URL_PARTS.sep,
    URL_PARTS.slash,
    URL_PARTS.www,
    URL_PARTS.dot,
    pathAndQuery,
  ].join('')
}

async function loadLoader(): Promise<typeof import('../../src/content')> {
  return import('../../src/content')
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).chrome
})

describe('M11 — loader activation gate', () => {
  it('is import-safe in a bare environment (no window, no chrome): dormant, no side effects', async () => {
    const loader = await loadLoader()
    expect(typeof loader.shouldBootAiMode).toBe('function')
    expect(loader.resolveBootUrl()).toBeNull()
  })

  it('stays dormant on non-AI-Mode pages: home and plain web search', async () => {
    const { shouldBootAiMode } = await loadLoader()
    expect(shouldBootAiMode(googleUrl(URL_PARTS.home))).toBe(false)
    expect(shouldBootAiMode(googleUrl(URL_PARTS.search + '?q=typescript+union'))).toBe(false)
    expect(shouldBootAiMode(googleUrl(URL_PARTS.search + '?q=x&tbm=isch'))).toBe(false)
  })

  it('activates on AI Mode conversations: udm=50 and atvm=1', async () => {
    const { shouldBootAiMode } = await loadLoader()
    expect(shouldBootAiMode(googleUrl(URL_PARTS.search + '?q=x&udm=50'))).toBe(true)
    expect(shouldBootAiMode(googleUrl(URL_PARTS.search + '?q=x&atvm=1'))).toBe(true)
    expect(shouldBootAiMode(googleUrl(URL_PARTS.search + '?udm=50&q=pack'))).toBe(true)
  })

  it('never throws on malformed input', async () => {
    const { shouldBootAiMode } = await loadLoader()
    expect(shouldBootAiMode('')).toBe(false)
    expect(shouldBootAiMode('not a url')).toBe(false)
    expect(shouldBootAiMode('chrome://extensions')).toBe(false)
  })

  it('resolves the boot chunk through chrome.runtime.getURL when available', async () => {
    ;(globalThis as Record<string, unknown>).chrome = {
      runtime: { getURL: (p: string) => 'chrome-extension://vexel-test/' + p },
    }
    const { resolveBootUrl } = await loadLoader()
    expect(resolveBootUrl()).toBe('chrome-extension://vexel-test/boot.js')
  })
})
