/**
 * M5 example — structured logging, the feature guard and the diagnostics
 * bundle.
 *
 * The same pure modules run in the content script: a leveled logger with a
 * redacting ring buffer, `guard` boundaries that auto-disable a crashing
 * feature after 3 faults in 60 s, and the sanitized diagnostics bundle the
 * popup lets you review before copying.
 *
 * Run: node examples/diagnostics.mts
 */
import { createLogger } from '../packages/extension/src/logging/logger.ts'
import { createFeatureGuard } from '../packages/extension/src/logging/guard.ts'
import {
  buildDiagnosticsBundle,
  serializeDiagnostics,
} from '../packages/extension/src/logging/diagnostics.ts'
import { DEFAULT_SETTINGS } from '../packages/extension/src/settings/schema.ts'

const logger = createLogger({ getLevel: () => 'debug', now: () => 1 })
const guard = createFeatureGuard({ logger, now: () => 1, maxCrashes: 3, windowMs: 60_000 })

// 1. Redaction at capture: prompts, file contents and absolute paths never
//    reach the ring — even when a crash carries them.
logger.error('pack', 'pack failed for /home/alice/secret-project/credentials.env', {
  prompt: 'PROMPT-CANARY',
  content: 'FILE-CONTENT-CANARY',
})
logger.info('palette', 'opened files menu', { files: 12 })

// 2. The guard: a feature fault is logged once per signature; the third
//    crash inside the window auto-disables the feature (quiet indicator).
const brokenInit = () => {
  throw new Error('stream exploded')
}
guard.runInit('code-repair', brokenInit)
guard.run('code-repair', () => {
  throw new Error('stream exploded')
})
guard.run('code-repair', () => {
  throw new Error('stream exploded')
})
console.log('degraded features:', guard.degraded(), '· counts:', guard.counts())
// After auto-disable the broken feature short-circuits — the page keeps
// working (palette, export and paste are separate boundaries).
console.log(
  'repair call result:',
  guard.run('code-repair', () => 'never runs')
)
console.log(
  'palette call result:',
  guard.run('palette', () => 'still fine')
)

// 3. The diagnostics bundle: what the popup shows for review before copying.
const bundle = buildDiagnosticsBundle({
  version: '0.4.0',
  userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/141.0',
  settings: { ...DEFAULT_SETTINGS, bridge: { pairingStatus: 'paired' } },
  degraded: guard.degraded(),
  crashCounts: guard.counts(),
  logs: logger.dump(200),
  now: () => 42,
})
const json = serializeDiagnostics(bundle)
console.log('bundle:', json.slice(0, 220) + ' …')
console.log(
  'canaries absent:',
  !json.includes('PROMPT-CANARY') &&
    !json.includes('FILE-CONTENT-CANARY') &&
    !json.includes('/home/alice')
)
