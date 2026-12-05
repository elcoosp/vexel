/**
 * M4 (milestones/M4.md) bench — the settings write/read path is on the
 * live-propagation acceptance budget: "Changing a setting in the options
 * page changes behavior in an open AI Mode tab within 200 ms without
 * reload." The full apply (validate whole doc -> write -> notify) must sit
 * orders of magnitude under 200 ms; schema validation is also on the
 * settings.set rpc path.
 */
import { performance } from 'node:perf_hooks'
import { DEFAULT_SETTINGS, validateSettings, type VexelSettings } from '../src/settings/schema.ts'
import { createSettingsController, type SettingsControllerPorts } from '../src/settings/store.ts'

function percentile(sorted: number[], p: number): number {
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))
  return sorted[idx]
}

function memoryPorts() {
  const raw: Record<string, unknown> = {}
  const ports: SettingsControllerPorts = {
    area: {
      async get(key: string) {
        return raw[key]
      },
      async set(key: string, value: unknown) {
        raw[key] = value
      },
      async remove(key: string) {
        delete raw[key]
      },
      onChange() {
        return () => undefined
      },
    },
  }
  return ports
}

// 1. Whole-document validation (settings.set / import path).
const doc: VexelSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
for (let i = 0; i < 3000; i++) {
  validateSettings(doc)
}
const validationTimings: number[] = []
for (let i = 0; i < 5000; i++) {
  const t0 = performance.now()
  validateSettings(doc)
  validationTimings.push(performance.now() - t0)
}
validationTimings.sort((a, b) => a - b)
const vP95 = percentile(validationTimings, 95)

// 2. End-to-end apply latency: patch -> validated -> written -> notified.
const controller = createSettingsController(memoryPorts())
await controller.ready()
for (let i = 0; i < 500; i++) {
  await controller.applyPatch({ advanced: { debugLogging: i % 2 === 0 } })
}
const applyTimings: number[] = []
for (let i = 0; i < 1000; i++) {
  const t0 = performance.now()
  await controller.applyPatch({ privacy: { threadCacheOptIn: i % 2 === 0 } })
  applyTimings.push(performance.now() - t0)
}
applyTimings.sort((a, b) => a - b)
const aP95 = percentile(applyTimings, 95)

console.log('M4 settings bench:')
console.log('  validateSettings p95:', vP95.toFixed(4), 'ms')
console.log('  applyPatch (validate+write+notify) p95:', aP95.toFixed(4), 'ms')
const ok = vP95 <= 1 && aP95 <= 200
console.log(
  ok
    ? 'BUDGET OK: validation <= 1 ms p95, live apply <= 200 ms p95 (acceptance budget)'
    : 'BUDGET FAIL: settings path over budget'
)
process.exit(ok ? 0 : 1)
