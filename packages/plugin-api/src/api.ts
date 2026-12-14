/**
 * plugin-api/api — the M142 typed v1 API surface.
 *
 *   M142 (milestones/M142.md): "Typed API package @vexel/plugin-api with
 *   docs generated from types." / "Contribution points: commands,
 *   contextProviders, blockActions, panels, settings, skills."
 *
 * Everything a plugin can do goes through ONE interface
 * ({@link VexelPluginApi}) that the host injects into `activate()`.
 * Registration is host-mediated (the M141 manifest declares what MAY be
 * registered); every capability-touching call routes through the M141
 * broker — the capability map below is the contract the mock host and
 * the real host share.
 */

/** The frozen contribution vocabulary (M141 manifest `contributions` keys). */
export const PLUGIN_API_CONTRIBUTION_SURFACES = [
  'commands',
  'contextProviders',
  'blockActions',
  'panels',
  'settings',
  'skills',
] as const

export type PluginApiContributionSurface = (typeof PLUGIN_API_CONTRIBUTION_SURFACES)[number]

/** The capability each gated API surface exercises (the broker decides). */
export const PLUGIN_API_CAPABILITY_MAP = {
  'composer.insertText': 'composer.insert',
  'selection.read': 'selection.read',
  'code.readBlocks': 'code.read',
  'storage.*': 'storage.own',
  'settings.*': 'storage.own',
  notify: 'notify',
  fetch: 'network.fetch',
} as const

/** The capability a host invocation of a contribution kind requires. */
export const PLUGIN_API_INVOCATION_CAPABILITY = {
  contextProviders: 'composer.read',
  blockActions: 'code.read',
} as const

export interface PluginApiContext {
  readonly pluginId: string
  /** Aborted by the host ("Async iteration for providers with cancellation"). */
  readonly signal: AbortSignal
}

// --- commands ------------------------------------------------------------

export interface PluginCommandRegistration {
  id: string
  title?: string
  handler(ctx: PluginApiContext): Promise<unknown> | unknown
}

// --- contextProviders ----------------------------------------------------

export interface PluginContextItem {
  id: string
  title: string
  detail?: string
  /** Text inserted when the user picks the item. */
  insertText?: string
  data?: unknown
}

export interface PluginContextQuery {
  query: string
  limit: number
}

export interface PluginContextProviderRegistration {
  id: string
  title?: string
  provide(query: PluginContextQuery, ctx: PluginApiContext): AsyncIterable<PluginContextItem>
}

// --- blockActions ----------------------------------------------------------

export interface PluginBlockInfo {
  path?: string
  language?: string
  content: string
}

export interface PluginBlockActionResult {
  /** One line shown in the action's toast — "why" in words, never raw dumps. */
  summary: string
  data?: unknown
}

export interface PluginBlockActionRegistration {
  id: string
  title?: string
  handler(
    block: PluginBlockInfo,
    ctx: PluginApiContext
  ): Promise<PluginBlockActionResult> | PluginBlockActionResult
}

// --- panels ----------------------------------------------------------------

export interface PluginPanelRow {
  label: string
  value: string
  /** Routed back to the plugin as a `commands` invocation when present. */
  actionId?: string
}

export interface PluginPanelSection {
  heading: string
  rows: PluginPanelRow[]
}

export interface PluginPanelContent {
  sections: PluginPanelSection[]
}

export interface PluginPanelRegistration {
  id: string
  title: string
  render(): PluginPanelContent
}

// --- settings ---------------------------------------------------------------

export interface PluginSettingDeclaration {
  id: string
  title: string
  type: 'boolean' | 'string' | 'number'
  default?: boolean | string | number
}

// --- skills -------------------------------------------------------------------

export interface PluginSkillRegistration {
  id: string
  title?: string
  run(input: string, ctx: PluginApiContext): Promise<string> | string
}

// --- the API ------------------------------------------------------------------

export interface VexelPluginApi {
  readonly pluginId: string
  commands: { register(cmd: PluginCommandRegistration): void }
  contextProviders: { register(provider: PluginContextProviderRegistration): void }
  blockActions: { register(action: PluginBlockActionRegistration): void }
  panels: { register(panel: PluginPanelRegistration): void }
  settings: {
    declare(setting: PluginSettingDeclaration): void
    get(key: string): Promise<unknown | undefined>
    set(key: string, value: boolean | string | number): Promise<void>
  }
  skills: { register(skill: PluginSkillRegistration): void }
  /** Plugin-scoped key/value storage (capability `storage.own`, host-namespaced by plugin id). */
  storage: {
    get(key: string): Promise<unknown | undefined>
    set(key: string, value: unknown): Promise<void>
    delete(key: string): Promise<void>
    keys(): Promise<string[]>
  }
  /** Insert text into the composer (capability `composer.insert`). */
  composer: { insertText(text: string): Promise<void> }
  /** Read the current selection (capability `selection.read`). */
  selection: { read(): Promise<string> }
  /** Read the conversation's code blocks (capability `code.read`). */
  code: { readBlocks(): Promise<PluginBlockInfo[]> }
  /** Show a notification inside Vexel (capability `notify`). */
  notify(message: string): Promise<void>
  /** Capability-gated network access (capability `network.fetch`) — the ONLY network path. */
  fetch(
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string }
  ): Promise<{ status: number; body: string }>
}
