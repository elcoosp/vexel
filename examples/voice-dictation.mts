/**
 * M131 example — the voice-dictation decision layer without a browser.
 *
 * Drives the pure tables the dictation card and the page-world relay share:
 * the engine pick with the local-only preference (LOCAL first, cloud only
 * past BOTH gates), the disclosure verdict ("Clear disclosure when audio
 * may leave the device." — M131 acceptance criterion 1), the offline
 * guard ("Local engine works offline." — acceptance criterion 2: a local
 * engine runs with the network gone, a cloud engine refuses typed), the
 * 1 s start deadline ("Latency < 1 s for short phrases." — acceptance
 * criterion 3, carried by every run verdict), the language resolution and
 * the code-vocabulary bias hints mined from the draft, and the live
 * transcript insert planner (final segments only — interim never reaches
 * the composer).
 *
 * A real deployment runs the recognizer in the page world through the
 * injected relay (packages/extension/src/voice-relay.ts) and the card in
 * the content world; this example runs the identical pure path offline —
 * exactly the shape the browser takes with no engine available.
 *
 * Run: node examples/voice-dictation.mts
 */
import {
  LOCAL_ENGINE,
  PAGE_WEBSPEECH_ENGINE,
  buildBiasHints,
  planDictationInsert,
  planDictationRun,
  resolveDictationLang,
  type DictationLangSetting,
} from '../packages/extension/src/features/voice-dictation.ts'

const DRAFT =
  'Rewrite planDictationRun so the AbortController retry keeps the existing ' +
  'typeScript types and handles EADDRINUSE for the loopback listener.'

// 1. The default posture: opt-in off — the first refusal is the honest one.
const offPlan = planDictationRun(
  {
    enabled: false,
    localOnly: true,
    cloudAllowed: false,
    engines: [LOCAL_ENGINE, PAGE_WEBSPEECH_ENGINE],
    permission: 'granted',
    online: true,
    mode: 'toggle',
  },
  { langSetting: 'auto', navigatorLanguage: 'en-US', draftText: null }
)
console.log('opt-in off          →', JSON.stringify(offPlan))

// 2. Local-first preference: the local engine wins even next to a cloud one.
const localPlan = planDictationRun(
  {
    enabled: true,
    localOnly: true,
    cloudAllowed: false,
    engines: [PAGE_WEBSPEECH_ENGINE, LOCAL_ENGINE],
    permission: 'granted',
    online: true,
    mode: 'toggle',
  },
  { langSetting: 'auto', navigatorLanguage: 'en-US', draftText: DRAFT }
)
if (localPlan.kind !== 'run') throw new Error('local engine should run')
console.log(
  'local preferred     →',
  localPlan.engine.id,
  '| disclosure:',
  localPlan.disclosureRequired
)
console.log('lang (auto en-US)   →', localPlan.lang)
console.log('bias hints          →', localPlan.hints.join(', '))
console.log('start deadline (ms) →', localPlan.startDeadlineMs)

// 3. The two-layer cloud gate: localOnly off still needs the explicit allow.
const gated = planDictationRun(
  {
    enabled: true,
    localOnly: false,
    cloudAllowed: false,
    engines: [PAGE_WEBSPEECH_ENGINE],
    permission: 'granted',
    online: true,
    mode: 'toggle',
  },
  { langSetting: 'auto', navigatorLanguage: 'en-US', draftText: null }
)
console.log('cloud gate closed   →', JSON.stringify(gated))

// 4. Cloud allowed: it runs, and the verdict CARRIES the disclosure (AC 1).
const cloudPlan = planDictationRun(
  {
    enabled: true,
    localOnly: false,
    cloudAllowed: true,
    engines: [PAGE_WEBSPEECH_ENGINE],
    permission: 'granted',
    online: true,
    mode: 'push-to-talk',
  },
  { langSetting: 'auto', navigatorLanguage: 'en-US', draftText: null }
)
if (cloudPlan.kind !== 'run') throw new Error('allowed cloud engine should run')
console.log(
  'cloud allowed       →',
  cloudPlan.engine.id,
  '| disclosure:',
  cloudPlan.disclosureRequired,
  '| mode:',
  cloudPlan.mode
)

// 5. Offline: the cloud engine refuses typed, a local one runs (AC 2).
const offlineCloud = planDictationRun(
  {
    enabled: true,
    localOnly: false,
    cloudAllowed: true,
    engines: [PAGE_WEBSPEECH_ENGINE],
    permission: 'granted',
    online: false,
    mode: 'toggle',
  },
  { langSetting: 'auto', navigatorLanguage: 'en-US', draftText: null }
)
console.log('offline + cloud     →', JSON.stringify(offlineCloud))
const offlineLocal = planDictationRun(
  {
    enabled: true,
    localOnly: true,
    cloudAllowed: false,
    engines: [LOCAL_ENGINE],
    permission: 'granted',
    online: false,
    mode: 'toggle',
  },
  { langSetting: 'auto', navigatorLanguage: 'en-US', draftText: null }
)
if (offlineLocal.kind !== 'run') throw new Error('local engine should run offline')
console.log('offline + local     → runs (', offlineLocal.engine.id, ')')

// 6. Language selection: auto follows the navigator; explicit maps onto BCP47.
for (const [setting, nav] of [
  ['auto', 'zh-TW'],
  ['auto', 'pt'],
  ['auto', null],
  ['de', 'fr-FR'],
  ['ja', 'en-US'],
] as Array<[DictationLangSetting, string | null]>) {
  console.log(`lang ${setting}/${nav ?? '∅'}     →`, resolveDictationLang(setting, nav))
}

// 7. Live transcript insertion: final segments only, single-space joins.
let composer: string | null = 'Draft start. '
console.log(
  'insert 1            →',
  JSON.stringify(
    planDictationInsert({ composerText: composer, finalText: '  partial hello ' }).text
  )
)
composer = planDictationInsert({ composerText: composer, finalText: 'partial hello' }).text
console.log(
  'insert 2            →',
  JSON.stringify(planDictationInsert({ composerText: composer, finalText: 'world again' }).text)
)
console.log('draft hints (bias)  →', buildBiasHints(DRAFT).slice(0, 4).join(', '))
