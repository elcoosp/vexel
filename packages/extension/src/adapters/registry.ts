/**
 * M156/M157/M158/M159/M160 (milestones/M156.md, M157.md, M158.md, M159.md,
 * M160.md) — the multi-adapter registry.
 *
 *   M156 scope: "Adapter implementation with ResponseModel." for the
 *   gemini web app; M157 the same for chatgpt.com; M158 the same for
 *   claude.ai; M159 the same for perplexity.ai with the citation
 *   emphasis; M160 adds the four long-tail sites (copilot.microsoft.com,
 *   chat.mistral.ai, chat.deepseek.com, grok.com) and the generic
 *   heuristic fallback. The M11 loader gate ("AI-Mode-only activation")
 *   widens to the adapter host table in the same PR — feature enablement
 *   follows the ACTIVE adapter's detect() through the M6 `when` predicates
 *   (`ctx.adapter?.detect() ?? true`), so a correctly registered adapter
 *   turns paste / palette / repair / export on where the site supports
 *   them and nothing else changes.
 *
 * Design:
 * - ONE host→adapter table (`detectAdapterFromUrl`) is the canonical
 *   dispatch rule; `createAdapterForPage` constructs the adapter for the
 *   current page. boot.ts consumes the factory; the content loader keeps
 *   its own URL-gate copy of the host table (a classic script cannot
 *   import) and the loader-activation suite pins BOTH implementations
 *   against the same cases so drift fails a test.
 * - `google-ai-mode` keeps the M7 default position: an unknown host
 *   returns null (dormant — the loader never boots there), and boot.ts
 *   falls back to the google-ai-mode adapter only in the degenerate
 *   no-window environment where the gate could not have fired anyway.
 * - Host rules are exact-host matches (no substring lookalikes):
 *   `gemini.google.com` owns the whole app host, `chatgpt.com` (plus the
 *   legacy `chat.openai.com` redirect host) owns ChatGPT, `claude.ai`
 *   owns Claude, `perplexity.ai` owns Perplexity, `copilot.microsoft.com`
 *   owns Copilot, `chat.mistral.ai` owns Mistral, `chat.deepseek.com`
 *   owns DeepSeek, `grok.com` owns Grok, and AI Mode stays the
 *   `google.com` `/search` URL vocabulary (`udm=50` / `atvm=1`).
 * - M160 — the GENERIC FALLBACK dispatch: an unknown host NEVER guesses a
 *   site adapter; the generic heuristic adapter constructs only when the
 *   caller passes `originGranted: true` — the M160 site-access ledger
 *   verdict ("New origins require explicit permission"). The ledger
 *   covers EXACT hosts, so the fallback can never shadow a known host
 *   (the table is consulted first).
 * - M158/M159/M160 (milestones/M158.md, M159.md, M160.md) — the payload
 *   budget note: boot.js sat at 59.37 kB gz of the plan-pinned 60 kB M11
 *   budget ("Initial ≤ 60 kB gz", "AI-Mode only" payload) after M157 —
 *   every statically-registered adapter taxes every AI-Mode page with
 *   dead weight. The adapters therefore ride the M11 lazy-chunk pattern
 *   (the same `import()` edges the feature registry uses): their modules
 *   load on their OWN hosts only, and `createAdapterForPage` answers
 *   `SiteAdapter | Promise<SiteAdapter>` so callers `await` a uniform
 *   value (awaiting a sync adapter is free). gemini and chatgpt stay
 *   bundled from M156/M157; converting them to chunks is a follow-up if
 *   the headroom is ever needed again.
 */
import { createChatGptAdapter } from './chatgpt/index.ts'
import { createGeminiAdapter, detectGeminiFromUrl } from './gemini/index.ts'
import { createGoogleAiModeAdapter } from './google-ai-mode/index.ts'
import type { TurnStateDecisionLog } from './types.ts'
import type { AdapterId, SiteAdapter } from './types.ts'

export interface AdapterFactoryOptions {
  doc?: Document
  /** The page URL (defaults to the current location; tests inject one). */
  href?: string
  now?: () => number
  quiesceMs?: number
  logger?: TurnStateDecisionLog
  /**
   * M9 — the observer hub's network-idle accessor, consumed by the M7
   * google-ai-mode adapter's turn-state machine. The other adapters keep
   * their own machines (their rows are M156–M160) and ignore it; passing
   * it wholesale keeps boot.ts wiring one shape for every host.
   */
  networkIdle?: () => boolean
  /**
   * M160 — the site-access ledger verdict for THIS origin ("New origins
   * require explicit permission"). Only the generic fallback consults it:
   * unknown host + granted → the composer-only heuristic adapter; unknown
   * host + not granted → null (dormant, fail-closed). boot.ts wires the
   * storage-backed gate; the known-host table never consults it (the
   * injection layer owns whether the page booted at all).
   */
  originGranted?: boolean
}

/**
 * M158/M159/M160 — a factory may construct synchronously (the bundled
 * M156/M157 adapters and the M7 default) or load its module on demand (the
 * M11 lazy-chunk adapters); `await` normalizes both for the callers.
 */
type AdapterFactory = (opts?: AdapterFactoryOptions) => SiteAdapter | Promise<SiteAdapter>

/**
 * The registry: one entry per bootstrapped adapter (M156 gemini, M157
 * chatgpt, M158 claude, M159 perplexity, M160 copilot/mistral/deepseek/
 * grok + the generic fallback, and the M7 google-ai-mode default). claude,
 * perplexity and every M160 adapter resolve through `import()` so their
 * modules ride the M11 lazy-chunk pattern (see the budget note above).
 */
const REGISTRY: Readonly<Record<AdapterId, AdapterFactory>> = {
  gemini: (opts) => createGeminiAdapter(opts),
  chatgpt: (opts) => createChatGptAdapter(opts),
  claude: async (opts) => {
    const { createClaudeAdapter } = await import('./claude/index.ts')
    return createClaudeAdapter(opts)
  },
  perplexity: async (opts) => {
    const { createPerplexityAdapter } = await import('./perplexity/index.ts')
    return createPerplexityAdapter(opts)
  },
  copilot: async (opts) => {
    const { createCopilotAdapter } = await import('./copilot/index.ts')
    return createCopilotAdapter(opts)
  },
  mistral: async (opts) => {
    const { createMistralAdapter } = await import('./mistral/index.ts')
    return createMistralAdapter(opts)
  },
  deepseek: async (opts) => {
    const { createDeepseekAdapter } = await import('./deepseek/index.ts')
    return createDeepseekAdapter(opts)
  },
  grok: async (opts) => {
    const { createGrokAdapter } = await import('./grok/index.ts')
    return createGrokAdapter(opts)
  },
  generic: async (opts) => {
    const { createGenericAdapter } = await import('./generic/index.ts')
    return createGenericAdapter(opts)
  },
  'google-ai-mode': (opts) => createGoogleAiModeAdapter(opts),
}

/** The host→adapter dispatch rule (canonical; the loader mirrors it). */
export function detectAdapterFromUrl(href?: string): AdapterId | null {
  try {
    const raw = href ?? (typeof window !== 'undefined' ? (window.location?.href ?? '') : '')
    if (!raw) return null
    const url = new URL(raw)
    if (detectGeminiFromUrl(url.href)) return 'gemini'
    if (url.hostname === 'chatgpt.com' || url.hostname === 'chat.openai.com') return 'chatgpt'
    if (url.hostname === 'claude.ai') return 'claude'
    if (url.hostname === 'perplexity.ai') return 'perplexity'
    if (url.hostname === 'copilot.microsoft.com') return 'copilot'
    if (url.hostname === 'chat.mistral.ai') return 'mistral'
    if (url.hostname === 'chat.deepseek.com') return 'deepseek'
    if (url.hostname === 'grok.com') return 'grok'
    if (
      (url.hostname === 'www.google.com' || url.hostname.endsWith('.google.com')) &&
      url.pathname.startsWith('/search') &&
      (url.searchParams.get('udm') === '50' || url.searchParams.get('atvm') === '1')
    ) {
      return 'google-ai-mode'
    }
    return null
  } catch {
    return null
  }
}

/**
 * Construct the adapter for the given page (`opts.href` wins, otherwise
 * the current location). Returns null for pages outside the host table —
 * callers stay dormant there instead of guessing a site adapter — EXCEPT
 * the M160 granted-origin path: `originGranted: true` dispatches the
 * generic heuristic adapter (composer-only, "paste and palette only") for
 * an explicitly granted origin. The lazy-chunk adapters resolve through a
 * promise; `await` the result (awaiting a sync adapter is free).
 */
export function createAdapterForPage(
  opts?: AdapterFactoryOptions
): Promise<SiteAdapter> | SiteAdapter | null {
  const id = detectAdapterFromUrl(
    opts?.href ?? (typeof window !== 'undefined' ? (window.location?.href ?? '') : '')
  )
  if (id) return REGISTRY[id](opts)
  // M160: the generic fallback dispatches ONLY on an explicit grant —
  // an ungranted unknown host stays dormant (fail-closed).
  if (opts?.originGranted === true) return REGISTRY.generic(opts)
  return null
}
