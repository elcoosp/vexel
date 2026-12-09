# ADR 0050 — Voice dictation: a transport-seam engine abstraction, the local-first two-layer cloud gate, the page-world relay (M131)

- Status: accepted (M131, milestones/M131.md)
- Deciders: elcoosp agent execution per ROADMAP §4.1
- Date: 2029 Q3 (M131 window); recorded in the repo at the M131 milestone PR

## Context

M131 asks the repository to "Offer opt-in dictation using Web Speech or on-device Whisper-class models with push-to-talk and punctuation." Three decisions shape it: where the recognizer can physically run (Chrome exposes `SpeechRecognition` ONLY in the page main world — an isolated-world content script cannot construct it), how the privacy posture makes "It must be strictly opt-in because some browser speech engines send audio to the cloud, which contradicts the local-first principle unless disclosed" enforceable rather than documentary, and how the on-device Whisper-class tier the plan names can arrive later without moving the surface.

## Decisions

1. **The engine is a TRANSPORT seam; the bundled on-device tier is a registered slot, not a dependency decision.** `DictationTransport` (start/stop/abort + typed events) is the only engine contract the panel consumes, and `LOCAL_ENGINE` is a registered `DictationEngineInfo` with no implementation behind it — the same discipline as ADR 0049's WASM tier and the M105/M106 neural tiers (ROADMAP §11.7 reserves the model-choice decisions for a maintainer). The pick table prefers a local engine whenever one registers, so the future tier lands as ONE record plus a transport: no surface change, no policy change. Nothing downloads, nothing is fabricated: a browser with no engines degrades to the typed `no-engine` refusal.

2. **The production engine is the browser's Web Speech recognizer reached through an injected page-world relay, not a new permission surface.** The extension already ships `scripting` + `activeTab` and web-accessible extension-origin bundles (boot.js since M11). `voice-relay.ts` is a standalone MAIN-world script (bundled, no remote code, no page data read) that constructs the recognizer, restarts it on silence under a bounded 10-restart guard (the M50 RescanBudget discipline), and speaks ONLY through two CustomEvent names the pure layer owns; both directions cross fail-closed parsers (`parseDictationRelay`, `parseDictationCommand`) so a hostile page event can inject nothing but validated transcript text. The mic prompt is the browser's own, attributed where the user is dictating; a denial lands as the typed `permission-denied` state. No manifest permission is added; `voice-relay.js` joins the existing web-accessible set.

3. **The local-first posture is a TWO-LAYER gate, and the disclosure is rendered from the verdict.** `voice.localOnly` (default ON) refuses every cloud engine; moving past it still requires `voice.cloudAllowed` (default OFF) whose schema description IS the disclosure text ("audio may LEAVE THE DEVICE"). A cloud engine that passes both gates runs with `disclosureRequired: true` on the verdict and the card renders the warning line from `dictationDisclosure(kind)` — the UI never guesses. The offline guard is fail-closed the same way: a cloud engine with `navigator.onLine === false` refuses typed (`offline-cloud-engine`) while a local engine runs, which is exactly how "Local engine works offline." is demonstrable before a local engine ships. The opt-in itself (`voice.enabled`, default OFF) is the M6 kill switch, per the M94/M108/M113 SEC-14 precedent.

4. **The composer receives final segments ONLY, through the M113 insert seam.** Interim transcripts live in the card (visual feedback); `planDictationInsert` normalizes one final segment (control characters stripped, whitespace collapsed, bounded at 4 000 chars) and joins it with a single space via `writeComposerDraft` — the same composer seam the rewrite card uses, so dictation can never fight the site's own composer handling. Code-vocabulary biasing is a hint LIST (`buildBiasHints` mines camelCase/PascalCase/snake/dotted identifiers from the draft) passed through the seam; engines that cannot bias ignore it, nothing is fabricated client-side. Punctuation stays the engine's own output — the pure layer never invents punctuation the recognizer did not produce.

## Measured evidence (Linux, Node 24, `node packages/extension/bench/voice-dictation.bench.ts`)

| Measurement | Result | Budget |
|---|---|---|
| planDictationRun (run path, includes lang + hints) | 0.027 ms p95 | ≤ 0.05 ms |
| planDictationRun (refusal paths) | 0.0004 ms p95 | ≤ 0.02 ms |
| resolveDictationLang (5-locale matrix) | 0.002 ms p95 | ≤ 0.05 ms |
| buildBiasHints (600-char draft) | 0.010 ms p95 | ≤ 0.5 ms |
| planDictationInsert (50-segment composer rebuild) | 0.220 ms p95 | ≤ 0.5 ms |
| parseDictationRelay (6 payloads, fail-closed included) | 0.001 ms p95 | ≤ 0.1 ms |
| start deadline carried by every verdict | 1000 ms | the acceptance's 1 s |

## Consequences

- Rollback is the `voice.enabled` opt-in (the feature disposes the shortcut live and never injects the relay) plus reverting the registry entry; the relay script is inert unless commanded and touches nothing but its two event names.
- Dictation in Chrome today is honestly labeled a cloud capability: until a maintainer registers a bundled on-device transport, the default posture REFUSES to run — the feature is invisible until two explicit settings move. That is the cost of "local-first unless disclosed", and the tier that removes the cost has a reserved seat.
- The relay restart guard bounds a failing engine at 10 restarts before a typed `network` error; a stuck recognizer can never loop unbounded.
- The M132 read-aloud shares NONE of the recognition path but reuses the same disclosure discipline (its `speechSynthesis` voices carry a `localService` flag the voice pick table honors) — decided there, not here.
