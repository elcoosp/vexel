/**
 * M11 (milestones/M11.md) — the content entry is a ~3 kB loader.
 *
 * M11.md scope line pinned here (quoted verbatim):
 *   "Switch the content entry to a ~3 kB loader (classic script) that runs
 *   `detect()` and then `import()`s chunks from `web_accessible_resources`
 *   (MV3-compliant, no remote code)."
 *
 * Acceptance criterion (quoted verbatim):
 *   "On a non-AI-Mode Google search page the extension injects ≤ 3 kB,
 *   creates 0 DOM nodes and 0 listeners."
 *
 * Contract, enforced by test/unit/content-bundle-diet.test.ts and
 * test/unit/loader-activation.test.ts:
 * - the loader has ZERO static imports: the manifest registers it as a
 *   CLASSIC script (`"js": ["content.js"]`), and a classic script cannot
 *   execute a static `import` statement — Rollup factoring even one shared
 *   helper into a chunk would crash the loader at `document_start`. The
 *   URL gate below therefore carries its own copy of the M7 rule
 *   (`udm=50` / `atvm=1` on `/search`); the canonical predicate lives in
 *   `features/ai-mode-url.ts` and BOTH implementations are pinned by the
 *   same test cases (here and in google-ai-mode-adapter.test.ts), so drift
 *   between them fails a suite.
 * - no DOM APIs at all: a dormant page accumulates 0 nodes and 0 listeners
 *   because the loader cannot create either;
 * - on an AI Mode conversation the loader dynamically imports `boot.js`
 *   (an ESM entry emitted next to this script and exposed via
 *   `web_accessible_resources` in manifest.json — no remote code,
 *   MV3-compliant). `boot.ts` is the pre-M11 content body.
 */

/**
 * The activation gate: pure, exported for the loader bench and the
 * loader-activation tests. Same rule as the M7 adapter's
 * `detectAiModeFromUrl` and features/ai-mode-url.ts (see the duplication
 * note above), evaluated from the URL the browser already parsed — no host
 * page markup, no obfuscated classes.
 */
export function shouldBootAiMode(href: string): boolean {
  try {
    if (!href) return false
    const url = new URL(href)
    if (!url.pathname.startsWith('/search')) return false
    return url.searchParams.get('udm') === '50' || url.searchParams.get('atvm') === '1'
  } catch {
    return false
  }
}

/**
 * M156/M157/M158/M159 (milestones/M156.md, M157.md, M158.md, M159.md) —
 * the multi-site activation gate: the M11 AI-Mode rule plus the
 * registry's adapter hosts (gemini.google.com, chatgpt.com, claude.ai,
 * perplexity.ai). This is the loader's OWN copy of the host table (a
 * classic script cannot import the registry — the same documented
 * duplication contract as the AI-Mode rule above); the loader-activation
 * suite pins BOTH implementations against the same cases so drift between
 * the loader gate and `detectAdapterFromUrl` fails a test. Exact-host
 * matches only — no substring lookalikes.
 */
export function shouldBootForSite(href: string): boolean {
  try {
    if (!href) return false
    const url = new URL(href)
    if (url.hostname === 'gemini.google.com') return true
    if (url.hostname === 'chatgpt.com' || url.hostname === 'chat.openai.com') return true
    if (url.hostname === 'claude.ai') return true
    if (url.hostname === 'perplexity.ai') return true
    return shouldBootAiMode(href)
  } catch {
    return false
  }
}

/**
 * Resolve the boot chunk URL through the extension origin. Returns null in
 * non-extension contexts (tests, plain Node) — the loader then stays
 * dormant. `chrome.runtime.getURL` is the only way a classic content script
 * can build a URL the module system will resolve against the extension
 * origin (page-relative specifiers resolve against the HOST page).
 */
export function resolveBootUrl(): string | null {
  try {
    if (typeof chrome === 'undefined') return null
    const getURL = chrome.runtime?.getURL
    return typeof getURL === 'function' ? getURL('boot.js') : null
  } catch {
    return null
  }
}

const bootUrl = resolveBootUrl()
const href = typeof location !== 'undefined' ? location.href : ''

if (bootUrl !== null && shouldBootForSite(href)) {
  import(bootUrl).catch((err: unknown) => {
    // The boot chunk failed (extension reload race, corrupted cache): the
    // page stays untouched — a reload re-runs the gate.
    console.warn('vexel: boot chunk failed to load', err)
  })
}
