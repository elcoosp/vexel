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
 * M156/M157/M158/M159/M160 (milestones/M156.md, M157.md, M158.md, M159.md,
 * M160.md) — the multi-site activation gate: the M11 AI-Mode rule plus the
 * registry's adapter hosts (gemini.google.com, chatgpt.com, claude.ai,
 * perplexity.ai, copilot.microsoft.com, chat.mistral.ai, chat.deepseek.com,
 * grok.com). This is the loader's OWN copy of the host table (a classic
 * script cannot import the registry — the same documented duplication
 * contract as the AI-Mode rule above); the loader-activation suite pins
 * BOTH implementations against the same cases so drift between the loader
 * gate and `detectAdapterFromUrl` fails a test. Exact-host matches only —
 * no substring lookalikes.
 */
export function shouldBootForSite(href: string): boolean {
  try {
    if (!href) return false
    // M177 (milestones/M177.md): "Precompute static data at build time" —
    // the activation gate parses ONCE and evaluates both rules (the
    // registry host table plus the loader's own copy of the AI-Mode rule,
    // same documented duplication contract) off the already-parsed URL;
    // the document_start path never constructs a second URL.
    const url = new URL(href)
    if (url.hostname === 'gemini.google.com') return true
    if (url.hostname === 'chatgpt.com' || url.hostname === 'chat.openai.com') return true
    if (url.hostname === 'claude.ai') return true
    if (url.hostname === 'perplexity.ai') return true
    if (url.hostname === 'copilot.microsoft.com') return true
    if (url.hostname === 'chat.mistral.ai') return true
    if (url.hostname === 'chat.deepseek.com') return true
    if (url.hostname === 'grok.com') return true
    if (!url.pathname.startsWith('/search')) return false
    return url.searchParams.get('udm') === '50' || url.searchParams.get('atvm') === '1'
  } catch {
    return false
  }
}

/**
 * M160 (milestones/M160.md) — "New origins require explicit permission."
 * The granted-origin gate: a dynamically registered origin
 * (`chrome.scripting.registerContentScripts`, wired by the M160
 * site-access flow) boots only when its host carries an explicit
 * site-access grant. The hosts arrive as the flat index
 * (`vexel:site-access-hosts:v1`) the site-access flow maintains; the
 * check is an EXACT-host match (a grant for `forum.example.org` never
 * covers `cdn.forum.example.org` — the same no-substring rule as the
 * adapter host table) and malformed input never boots.
 */
export function shouldBootForGrantedOrigin(href: string, grantedHosts: readonly string[]): boolean {
  try {
    if (!href || grantedHosts.length === 0) return false
    const host = new URL(href).hostname.toLowerCase()
    if (!host) return false
    return grantedHosts.includes(host)
  } catch {
    return false
  }
}

/**
 * The granted-hosts read for the classic script: the flat index under
 * `vexel:site-access-hosts:v1` (a `string[]` the M160 site-access flow
 * maintains), validated before trusting it — shape, string hosts, cap.
 * Answers [] outside extension contexts and on any read failure
 * (fail-closed dormant; no DOM nodes, no listeners — the M11 diet
 * contract holds).
 */
function readGrantedHostsInline(): Promise<string[]> {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined') {
        resolve([])
        return
      }
      const area = chrome.storage?.local
      if (!area || typeof area.get !== 'function') {
        resolve([])
        return
      }
      area.get('vexel:site-access-hosts:v1', (bag: Record<string, unknown>) => {
        try {
          const hosts = bag?.['vexel:site-access-hosts:v1']
          if (!Array.isArray(hosts)) {
            resolve([])
            return
          }
          resolve(
            hosts.filter((h): h is string => typeof h === 'string' && h.length > 0).slice(0, 64)
          )
        } catch {
          resolve([])
        }
      })
    } catch {
      resolve([])
    }
  })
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

function importBootChunk(): void {
  import(bootUrl as string).catch((err: unknown) => {
    // The boot chunk failed (extension reload race, corrupted cache): the
    // page stays untouched — a reload re-runs the gate.
    console.warn('vexel: boot chunk failed to load', err)
  })
}

if (bootUrl !== null && shouldBootForSite(href)) {
  importBootChunk()
} else if (bootUrl !== null) {
  // M160: the granted-origin path. The known-host table missed; a
  // dynamically registered origin (the M160 site-access flow) boots only
  // with an explicit grant — the async chrome.storage read creates
  // neither DOM nodes nor listeners (the M11 diet contract), and the
  // bare-environment import-safety contract holds (no chrome → []).
  void readGrantedHostsInline().then((hosts) => {
    if (shouldBootForGrantedOrigin(href, hosts)) importBootChunk()
  })
}
