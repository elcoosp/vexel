/**
 * M185 (milestones/M185.md) — the omnibus command bar and global quick
 * actions: "Add an omnibox keyword and global shortcut to run quick
 * actions from any tab (open assistant with pack, search library)."
 *
 * The shell around the pure `@vexel/core` omnibox engine: feature-detected
 * `chrome.omnibox` wiring (the milestone's stated mitigation for browsers
 * without the API), the three actions riding REAL seams — pack via the M45
 * bridge attach route into the composer (a WRITE; the user reviews and
 * sends), library via the M184 workspace decision, workflow via the
 * runner's own WORKFLOW_START_EVENT (through the page bridge).
 *
 * PRIVACY (the M185 acceptance "No page content read without consent"):
 * the provider only ever WRITES prepared content into the page — it never
 * reads DOM, never injects scripts. The port contract has no read shape.
 */
import {
  omniboxSuggestions,
  resolveOmniboxEntry,
  type OmniboxCatalog,
  type OmniboxEntry,
  type OmniboxSuggestion,
} from '@vexel/core'

export interface OmniboxSuggestResult {
  content: string
  description: string
}

export interface OmniboxPackAttachment {
  ok: boolean
  content: string
  tokensEst: number
  name: string
  error?: string
}

export interface OmniboxEvent<TIn, TOut> {
  addListener: (listener: (input: TIn, suggest: (results: TOut) => void) => void) => void
  removeListener?: (listener: (input: TIn, suggest: (results: TOut) => void) => void) => void
}

export interface OmniboxProviderDeps {
  omnibox?: {
    setDefaultSuggestion: (suggestion: OmniboxSuggestResult) => void
    onInputChanged: OmniboxEvent<string, OmniboxSuggestResult[]>
    onInputEntered: OmniboxEvent<string, void>
  }
  openAssistantTab: () => Promise<number | null>
  openWorkspaceLibrary: () => Promise<void>
  attachPack: (packId: string) => Promise<OmniboxPackAttachment>
  sendToAssistantTab: (tabId: number, message: unknown) => Promise<void>
  describeSuggestion: (suggestion: OmniboxSuggestion) => string
  describeRoot: () => string
  notifyInsert: (title: string) => void
}

export interface OmniboxPackMessage {
  type: 'vexel-omnibox-pack'
  content: string
  tokensEst: number
  packName: string
}

export interface OmniboxWorkflowMessage {
  type: 'vexel-omnibox-workflow'
  workflowId: string
}

export interface OmniboxProvider {
  suggest: (input: string, catalog: OmniboxCatalog) => OmniboxSuggestResult[]
  enter: (input: string, catalog: OmniboxCatalog) => Promise<void>
  runDefaultPack: (catalog: OmniboxCatalog) => Promise<void>
  start: (loadCatalog: () => Promise<OmniboxCatalog>) => () => void
}

export function createOmniboxProvider(deps: OmniboxProviderDeps): OmniboxProvider {
  async function runPackEntry(entry: { kind: 'pack'; id: string }): Promise<void> {
    const attachment = await deps.attachPack(entry.id)
    if (!attachment.ok) {
      deps.notifyInsert(attachment.error ?? 'The bridge could not attach the pack')
      return
    }
    const tabId = await deps.openAssistantTab()
    if (tabId === null) {
      deps.notifyInsert('No assistant tab available for the pack')
      return
    }
    const message: OmniboxPackMessage = {
      type: 'vexel-omnibox-pack',
      content: attachment.content,
      tokensEst: attachment.tokensEst,
      packName: attachment.name,
    }
    try {
      await deps.sendToAssistantTab(tabId, message)
    } catch {
      deps.notifyInsert('The assistant tab was not ready — try the omnibox again')
      return
    }
    deps.notifyInsert('Pack inserted into the composer — review before sending')
  }

  async function runEntry(entry: OmniboxEntry): Promise<void> {
    if (entry.kind === 'pack') {
      await runPackEntry(entry)
      return
    }
    if (entry.kind === 'library') {
      // The dropdown already listed the matching thread titles; Enter opens
      // the library surface (the M184 workspace decision table).
      await deps.openWorkspaceLibrary()
      return
    }
    const tabId = await deps.openAssistantTab()
    if (tabId === null) {
      deps.notifyInsert('No assistant tab available for the workflow')
      return
    }
    const message: OmniboxWorkflowMessage = { type: 'vexel-omnibox-workflow', workflowId: entry.id }
    try {
      await deps.sendToAssistantTab(tabId, message)
    } catch {
      deps.notifyInsert('The assistant tab was not ready — try the omnibox again')
    }
  }

  const provider: OmniboxProvider = {
    suggest(input, catalog) {
      const suggestions = omniboxSuggestions(input, catalog)
      return suggestions.map((suggestion) => ({
        content: input.trim() === '' ? prefixFor(suggestion.kind) : input,
        description: deps.describeSuggestion(suggestion),
      }))
    },

    async enter(input, catalog) {
      const entry = resolveOmniboxEntry(input, catalog)
      if (entry === null) return
      await runEntry(entry)
    },

    async runDefaultPack(catalog) {
      const newest = catalog.packs.slice().sort((a, b) => b.recency - a.recency)[0]
      if (newest === undefined) {
        deps.notifyInsert('No saved context pack yet — save one from the composer')
        return
      }
      await runPackEntry({ kind: 'pack', id: newest.id })
    },

    start(loadCatalog) {
      const omnibox = deps.omnibox
      if (omnibox === undefined) return () => undefined
      omnibox.setDefaultSuggestion({ content: '', description: deps.describeRoot() })
      const onInputChanged = (
        input: string,
        suggest: (results: OmniboxSuggestResult[]) => void
      ): void => {
        loadCatalog()
          .then((catalog) => suggest(provider.suggest(input, catalog)))
          .catch(() => {})
      }
      const onInputEntered = (input: string): void => {
        loadCatalog()
          .then((catalog) => provider.enter(input, catalog))
          .catch(() => {})
      }
      omnibox.onInputChanged.addListener(onInputChanged)
      omnibox.onInputEntered.addListener(onInputEntered)
      return () => {
        omnibox.onInputChanged.removeListener?.(onInputChanged)
        omnibox.onInputEntered.removeListener?.(onInputEntered)
      }
    },
  }
  return provider
}

function prefixFor(kind: OmniboxSuggestion['kind']): string {
  if (kind === 'pack') return 'pack'
  if (kind === 'library') return 'lib'
  return 'run'
}
