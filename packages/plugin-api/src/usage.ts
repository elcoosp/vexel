/**
 * plugin-api/usage — telemetry-free usage counters (M142 scope).
 *
 *   M142 (milestones/M142.md): "Telemetry-free usage counters for local
 *   diagnostics only."
 *
 * The ledger is device-local by construction: no transport, no queue, no
 * sink — a plain JSON-clean document the diagnostics bundle may read.
 * Keys follow the strict `surface.method` grammar (content can never ride
 * a key), counts are capped, and wipe answers the empty ledger.
 */

export const PLUGIN_USAGE_SCHEMA = 'vexel.plugin-usage/v1'

const MAX_COUNTER_KEYS = 64
const MAX_PER_COUNTER = 10_000

export interface PluginUsageLedger {
  pluginId: string
  counters: Record<string, number>
}

export function createUsageLedger(pluginId: string): PluginUsageLedger {
  return { pluginId, counters: {} }
}

const USAGE_KEY_RE = /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)*$/

/** Record one API-surface call. Unknown keys and over-cap counts are refused, never invented. */
export function recordApiUsage(ledger: PluginUsageLedger, surface: string): PluginUsageLedger {
  if (!USAGE_KEY_RE.test(surface)) return ledger
  const current = ledger.counters[surface]
  if (current !== undefined) {
    if (current >= MAX_PER_COUNTER) return ledger
    ledger.counters[surface] = current + 1
    return ledger
  }
  if (Object.keys(ledger.counters).length >= MAX_COUNTER_KEYS) return ledger
  ledger.counters[surface] = 1
  return ledger
}

/** The local diagnostics export — JSON-clean by shape (the M126/M116 discipline). */
export function exportUsageDiagnostics(ledger: PluginUsageLedger): {
  schema: typeof PLUGIN_USAGE_SCHEMA
  pluginId: string
  counters: Record<string, number>
} {
  return {
    schema: PLUGIN_USAGE_SCHEMA,
    pluginId: ledger.pluginId,
    counters: { ...ledger.counters },
  }
}

/** "Counters can be wiped." — full wipe; the ledger stays usable. */
export function wipeUsageLedger(ledger: PluginUsageLedger): PluginUsageLedger {
  ledger.counters = {}
  return ledger
}
