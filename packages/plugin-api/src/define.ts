/**
 * plugin-api/define — the plugin module seal (M142).
 *
 *   M142 (milestones/M142.md): "Typed API package @vexel/plugin-api" —
 *   plugins ship one `activate(api)` entry the M141 worker bootstrap
 *   calls with the host-injected API.
 *
 * `definePlugin` is identity with a type seal: it exists so the bundle
 * entry's export shape is checkable at compile time and so tooling (the
 * M143 dev kit) can find the activation seam mechanically. It performs
 * no runtime magic and adds no wrapping — the exact function the author
 * wrote is what the host calls.
 */

import type { VexelPluginApi } from './api.ts'

export interface VexelPluginModule {
  activate(api: VexelPluginApi): void | Promise<void>
}

export interface PluginDefinition {
  activate(api: VexelPluginApi): void | Promise<void>
}

/** Seal a plugin definition. The host calls `activate` exactly once per enable. */
export function definePlugin(definition: PluginDefinition): VexelPluginModule {
  return { activate: definition.activate }
}
