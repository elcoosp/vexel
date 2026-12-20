/**
 * M36 (milestones/M36.md) — palette source composition.
 *
 * The effects runner needs its six epoch-cancelled sources; M36 wraps the
 * files source in the fuzzy worker seam (rank when the index is warm, fall
 * back to the authoritative walk and feed it). Split from effects.ts to
 * keep the M34 module budget honest — composition only, no behavior.
 */
import { createFuzzySearchService, type FuzzySearchService } from '../fuzzy-search.ts'
import { getShortcutCenter } from '../shortcut-center.ts'
import {
  createContentSource,
  createFilesSource,
  createGitDiffSource,
  createPackSource,
  createSkillsSource,
  createFuzzyFilesSource,
} from './providers.ts'
import { createRemoteSkillsSource } from './remote-skills-source.ts'
import { createSearchSource } from './search-source.ts'
import type { PaletteEffectsDeps } from './effects.ts'

/** M37: the palette reports openness for the keymap's context checks. */
export function syncPaletteOpen(open: boolean): void {
  getShortcutCenter().setPaletteOpen(open)
}

function createSources(): PaletteEffectsDeps['sources'] {
  return {
    skills: createSkillsSource(),
    remote: createRemoteSkillsSource(),
    files: createFilesSource(),
    content: createContentSource(),
    gitDiff: createGitDiffSource(),
    pack: createPackSource(),
    search: createSearchSource(),
  }
}

export function createFuzzySources(): {
  sources: PaletteEffectsDeps['sources']
  fuzzy: FuzzySearchService
} {
  // M36: the files source ranks through the fuzzy worker while the index
  // is warm; the authoritative walk keeps feeding the index (lazy start on
  // the first query, keep-warm 30 s).
  const fuzzy = createFuzzySearchService()
  const sources = createSources()
  sources.files = createFuzzyFilesSource(sources.files, fuzzy)
  return { sources, fuzzy }
}
