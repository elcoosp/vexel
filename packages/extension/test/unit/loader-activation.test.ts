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

// ---------------------------------------------------------------------------
// M156/M157 (milestones/M156.md, M157.md) — the multi-site activation gate.
//
// The loader carries its OWN copy of the registry's host table (a classic
// script cannot import — the documented duplication contract). These cases
// pin `shouldBootForSite` against the SAME URL vocabulary the registry's
// `detectAdapterFromUrl` answers, so gate/registry drift fails a test.
// The AI-Mode cases are re-run through the new gate (the M11 verdict is
// unchanged on every pre-M156 page), the gemini/chatgpt cases are the
// M156/M157 additions, and non-adapter Google hosts stay dormant (the M11
// acceptance criterion holds: a plain search page still injects nothing).
// ---------------------------------------------------------------------------

describe('M156/M157 — the multi-site activation gate', () => {
  it('keeps every M11 verdict on Google search pages', async () => {
    const { shouldBootForSite } = await loadLoader()
    expect(shouldBootForSite(googleUrl(URL_PARTS.home))).toBe(false)
    expect(shouldBootForSite(googleUrl(URL_PARTS.search + '?q=typescript+union'))).toBe(false)
    expect(shouldBootForSite(googleUrl(URL_PARTS.search + '?q=x&udm=50'))).toBe(true)
    expect(shouldBootForSite(googleUrl(URL_PARTS.search + '?q=x&atvm=1'))).toBe(true)
  })

  it('activates on gemini.google.com (any app path), exact host only', async () => {
    const { shouldBootForSite } = await loadLoader()
    expect(shouldBootForSite('https://gemini.google.com/app')).toBe(true)
    expect(shouldBootForSite('https://gemini.google.com/u/1/app')).toBe(true)
    expect(shouldBootForSite('https://business.gemini.example.com/app')).toBe(false)
    expect(shouldBootForSite('https://example.com/')).toBe(false)
  })

  it('activates on chatgpt.com and the legacy chat.openai.com redirect host', async () => {
    const { shouldBootForSite } = await loadLoader()
    expect(shouldBootForSite('https://chatgpt.com/')).toBe(true)
    expect(shouldBootForSite('https://chatgpt.com/c/abc123')).toBe(true)
    expect(shouldBootForSite('https://chat.openai.com/')).toBe(true)
  })

  it('activates on claude.ai (any chat path), exact host only (M158)', async () => {
    const { shouldBootForSite } = await loadLoader()
    expect(shouldBootForSite('https://claude.ai/')).toBe(true)
    expect(shouldBootForSite('https://claude.ai/chat/abc123')).toBe(true)
    expect(shouldBootForSite('https://claude.example.com/chat')).toBe(false)
    expect(shouldBootForSite('https://example.com/')).toBe(false)
  })

  it('activates on perplexity.ai (any app path), exact host only (M159)', async () => {
    const { shouldBootForSite } = await loadLoader()
    expect(shouldBootForSite('https://perplexity.ai/')).toBe(true)
    expect(shouldBootForSite('https://perplexity.ai/search?q=vite')).toBe(true)
    expect(shouldBootForSite('https://perplexity.example.com/search')).toBe(false)
    expect(shouldBootForSite('https://example.com/')).toBe(false)
  })

  // M160 (milestones/M160.md) — "Adapters for 4 additional sites": the
  // named long-tail hosts join the loader's copy of the registry table,
  // exact-host matches only (the same drift contract as M156/M157).
  it('activates on the M160 long-tail hosts, exact host only', async () => {
    const { shouldBootForSite } = await loadLoader()
    expect(shouldBootForSite('https://copilot.microsoft.com/')).toBe(true)
    expect(shouldBootForSite('https://copilot.microsoft.com/chats/abc')).toBe(true)
    expect(shouldBootForSite('https://chat.mistral.ai/chat')).toBe(true)
    expect(shouldBootForSite('https://chat.deepseek.com/a/chat/s/abc')).toBe(true)
    expect(shouldBootForSite('https://grok.com/chat/abc')).toBe(true)
    // Lookalikes stay dormant (no substring host matching).
    expect(shouldBootForSite('https://not-copilot.microsoft.com/')).toBe(false)
    expect(shouldBootForSite('https://mistral.ai/')).toBe(false)
    expect(shouldBootForSite('https://deepseek.com/')).toBe(false)
    expect(shouldBootForSite('https://x.com/grok')).toBe(false)
  })

  // M160 (milestones/M160.md) — "New origins require explicit permission."
  // The granted-origin gate: a dynamically registered origin boots only
  // when its host carries a site-access grant (the loader reads the ledger
  // from chrome.storage; the pure gate here pins the decision table).
  it('boots a granted origin through the M160 site-access gate, and only granted ones', async () => {
    const { shouldBootForGrantedOrigin } = await loadLoader()
    expect(
      shouldBootForGrantedOrigin('https://forum.example.org/thread', ['forum.example.org'])
    ).toBe(true)
    expect(
      shouldBootForGrantedOrigin('https://forum.example.org/thread', ['other.example.net'])
    ).toBe(false)
    expect(shouldBootForGrantedOrigin('https://forum.example.org/thread', [])).toBe(false)
    // Subdomain lookalikes of a granted host stay unbooted (exact match).
    expect(
      shouldBootForGrantedOrigin('https://cdn.forum.example.org/thread', ['forum.example.org'])
    ).toBe(false)
    // Malformed input never boots.
    expect(shouldBootForGrantedOrigin('', ['forum.example.org'])).toBe(false)
    expect(shouldBootForGrantedOrigin('not a url', ['forum.example.org'])).toBe(false)
  })

  it('never throws on malformed input', async () => {
    const { shouldBootForSite } = await loadLoader()
    expect(shouldBootForSite('')).toBe(false)
    expect(shouldBootForSite('not a url')).toBe(false)
    expect(shouldBootForSite('chrome://extensions')).toBe(false)
  })
})
