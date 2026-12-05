/**
 * M4 example — the typed settings system.
 *
 * The same schema powers the stored envelope, the `settings.set` rpc patch,
 * the options page and the enterprise `chrome.storage.managed` overlay.
 * Here it runs on an in-memory port to show the whole contract: defaults
 * derived from the replaced constants, precise validation errors, atomic
 * import with a diff preview, and live propagation to subscribers.
 *
 * Run: node examples/settings.mts
 */
import { DEFAULT_SETTINGS } from '../packages/extension/src/settings/schema.ts'
import {
  createSettingsController,
  type SettingsControllerPorts,
} from '../packages/extension/src/settings/store.ts'

function memoryPorts(initial: Record<string, unknown> = {}): SettingsControllerPorts {
  const raw = initial
  return {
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
    // Enterprise policy (chrome.storage.managed in the extension): valid
    // entries override the user's doc, invalid ones are ignored.
    managedArea: {
      async get(key: string) {
        if (key === 'vexel:settings') return { 'input.pasteThreshold': 2000 }
        return undefined
      },
      async set() {},
      async remove() {},
    },
  }
}

const controller = createSettingsController(memoryPorts())
await controller.ready()

// 1. Defaults are the constants M4 replaces (MAX_SAFE_LENGTH, 900 ms, keep-8).
console.log(
  'defaults: threshold',
  DEFAULT_SETTINGS.input.pasteThreshold,
  '· interval',
  DEFAULT_SETTINGS.repair.scanIntervalMs,
  '· keep',
  DEFAULT_SETTINGS.virtualization.keepRecentTurns
)

// 2. Live propagation: subscribers fire synchronously with the apply.
controller.subscribe((next) => {
  console.log(
    'live update -> repair.enabled =',
    next.repair.enabled,
    '· trigger mode =',
    next.input.triggerMode
  )
})
await controller.applyPatch({ repair: { enabled: false }, input: { triggerMode: 'off' } })

// 3. Managed policy: the user wrote a threshold, the policy pins 2000.
const effective = await controller.getEffective()
console.log('user threshold 12000, managed pin -> effective =', effective.input.pasteThreshold)

// 4. Import with validation + diff preview: an invalid value rejects the
//    WHOLE import with a precise error list; nothing is partially applied.
const bad = await controller.applyImport({ virtualization: { keepRecentTurns: -1 } })
console.log('invalid import:', bad.ok ? 'applied' : bad.issues)

const good = await controller.applyImport({
  input: { pasteThreshold: 50000 },
  privacy: { threadCacheOptIn: true },
})
console.log('valid import diff:', good.ok ? good.diff : 'not applied')

// 5. Export round-trips.
console.log('export:', (await controller.exportJson()).slice(0, 80) + ' …')
