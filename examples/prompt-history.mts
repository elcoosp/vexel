/**
 * M94 example — the prompt-history semantics without a browser.
 *
 * Drives the pure decision tables the extension's store, background
 * handlers and panel share: capture with the created/bumped/versioned
 * decision table, retention with the favorites-first cap, the ranked
 * search over a 10k-entry corpus (the "Search < 50 ms over 10k prompts"
 * acceptance, measured), a between-versions diff, a fork, and the
 * convert-to-skill output validated by the M38 verifier seam.
 *
 * Run: node examples/prompt-history.mts
 */
import {
  PROMPT_HISTORY_MAX_ENTRIES,
  applyRetention,
  diffPromptVersions,
  planCapture,
  planFork,
  planSkillFromPrompt,
  searchHistory,
} from '../packages/extension/src/features/prompt-history.ts'
import { createSkillVerifier } from '../packages/extension/src/features/sandbox-skill.ts'

const T0 = 1_700_000_000_000
const DAY = 24 * 60 * 60 * 1000

// 1. Capture: a fresh send creates, a repeat bumps, an edited re-run versions.
const first = planCapture([], { text: 'Explain the observer hub dirty roots', now: T0 })
const id = first.entries[0]!.id
console.log('capture 1:', first.capture.kind, first.entries[0]!.versions.length, 'version(s)')

const repeat = planCapture(first.entries, {
  text: '  Explain   the observer hub dirty roots  ',
  now: T0 + 1000,
})
console.log(
  'capture 2 (same text):',
  repeat.capture.kind,
  '→ useCount',
  repeat.entries[0]!.useCount
)

const edited = planCapture(repeat.entries, {
  text: 'Explain the observer hub dirty roots AND the lanes',
  now: T0 + 2000,
  reRunOfId: id,
})
console.log(
  'capture 3 (edited re-run):',
  edited.capture.kind,
  '→ versions',
  edited.entries[0]!.versions.length
)

// 2. Retention: stale non-favorites drop, favorites survive, the cap holds.
const stale = planCapture([], { text: 'Old prompt from weeks ago', now: T0 + 3000 })
const old = stale.entries.map((e) => ({ ...e, favorite: true, lastUsedAt: T0 - 40 * DAY }))
const kept = applyRetention([...edited.entries, ...old], T0 + 4000, {
  retentionDays: 30,
  maxEntries: PROMPT_HISTORY_MAX_ENTRIES,
})
console.log(
  'retention kept ids:',
  kept.map((e) => (e.id === id ? 'main(fresh)' : 'stale(favorite)'))
)

// 3. Diff between the two versions of the edited re-run.
const diff = diffPromptVersions(
  edited.entries[0]!.versions[0]!.text,
  edited.entries[0]!.versions[1]!.text
)
console.log('diff lines:', diff.map((l) => l.kind + ': ' + l.text).join(' | '))

// 4. Fork from the first version.
const fork = planFork(edited.entries, id, 0, T0 + 5000)
console.log(
  'fork id:',
  fork.forkId,
  'text:',
  fork.entries.find((e) => e.id === fork.forkId)?.versions[0]?.text
)

// 5. Search over a 10k corpus (the acceptance budget).
const corpus = Array.from({ length: 10_000 }, (_, i) => ({
  id: 'p' + i,
  versions: [
    { text: 'Prompt ' + i + ' about testing the ' + (i % 7) + 'th subsystem', at: T0 + i },
  ],
  attachments: [],
  favorite: i % 100 === 0,
  useCount: (i % 5) + 1,
  createdAt: T0 + i,
  lastUsedAt: T0 + i,
}))
const t0 = performance.now()
const hits = searchHistory(corpus, 'testing the 3th subsystem', 'all', 50, T0 + 20_000)
const ms = performance.now() - t0
console.log('search 10k:', hits.length, 'hits in', ms.toFixed(2), 'ms (budget 50 ms)')

// 6. Convert-to-skill: a valid skill whose name passes the M38 verifier seam.
const skill = planSkillFromPrompt(edited.entries[0]!)
const verifier = createSkillVerifier([skill.name])
console.log(
  'skill:',
  JSON.stringify({ id: skill.id, name: skill.name, description: skill.description }),
  '| verifier(/' + skill.name + '):',
  JSON.stringify(verifier('/' + skill.name))
)
