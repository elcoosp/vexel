/**
 * docs-platform/compose — assemble the site input from the LIVE registries
 * (M175).
 *
 * `buildCoreSiteInput()` is the composition root the generator script, the
 * docs-match test and the bench all share: references render from the
 * protocol CATALOG, the settings schema fields and the storage key
 * registry; the cookbook body renders from the recipe registry; the demos
 * page lists the recorded fixture corpus; the archived versions load from
 * the committed `docs/site-archives/<version>.json` snapshots the release
 * script writes (`--archive <version>`).
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { CATALOG } from '../../../protocol/src/catalog.ts'
import { SETTINGS_FIELDS } from '../../../extension/src/settings/schema.ts'
import { STORAGE_KEYS } from '../../../extension/src/storage/namespaces.ts'
import { readBenchmarksTwin, renderBenchmarksSiteBody } from '../benchmarks/dashboard.ts'
import { cookbookToMarkdown } from './cookbook.ts'
import { COOKBOOK } from './recipes.ts'
import { renderMarkdownish, type ArchivedVersion, type DocsSiteInput } from './site.ts'
import type { ReferenceEntry, ReferenceSection } from './reference.ts'
import type { SearchDocument } from './search.ts'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..', '..', '..')
const ARCHIVE_DIR = path.join(REPO_ROOT, 'docs', 'site-archives')
const FIXTURES_DIR = path.resolve(HERE, '..', '..', 'fixtures')

/** Accurate one-liners for the storage registry (docs-match pinned). */
const STORAGE_KEY_SUMMARIES: Record<string, string> = {
  locale: 'UI locale preference (the legacy vexel:locale key, migrated by M3).',
  onboarded: 'Onboarding completion flag (the legacy vexel_onboarded_v1 key).',
  recentFiles: 'Recent @file entries: display name, relative path, is-dir flag.',
  threadCache: 'M20 encrypted thread-cache envelopes ({iv, ct}); plaintext never at rest.',
  skillIndex: 'M24 stale-while-revalidate mirror of the bridge skill metadata index.',
  searchFrecency: 'M36 fuzzy-search frecency ledger: per-path hit counts and timestamps.',
  codeToolbarPrefs: 'M53 per-language code toolbar display prefs (wrap/collapse/line numbers).',
  settingsProfiles: 'M63 named setting profiles and per-site override pointers.',
  promptHistory: 'M94 opt-in prompt history — one sealed {iv, ct} envelope via the vault.',
  aiModels: 'M105 AI model manager records: ids, labels, states, byte sizes, hashes.',
  threadLibrary: 'M108 opt-in thread library — one sealed {iv, ct} envelope via the vault.',
  snippets: 'M127 snippet library — one sealed {iv, ct} envelope via the vault.',
  embeddings: 'M106 int8-quantized embedding vectors for library threads (sealed envelope).',
  rewriteFeedback: 'M113 accept/reject feedback ledger: finding codes only, never prompt text.',
  driftPatch: 'M188 applied drift hot-patch record: revision, overrides, verify verdict.',
  bridgeToken: 'Legacy bridge pairing token (loopback HMAC fallback, M15).',
  session: 'M3 session namespace scratch state (cleared with the browsing session).',
}

function protocolReference(): ReferenceSection {
  const entries: ReferenceEntry[] = Object.entries(CATALOG).map(([id, def]) => ({
    id,
    kind: 'method',
    signature: `"${def.type}" · ≤ ${def.maxBytes} B · ${def.timeoutMs} ms · ${def.idempotent ? 'idempotent' : 'at-most-once'}`,
    summary:
      'deferHandler' in def && def.deferHandler
        ? 'Catalog-complete; the storage-backed handler lands with the versioned storage/settings milestones.'
        : 'Request and response validated by the schema DSL before any handler runs.',
  }))
  return {
    id: 'protocol-methods',
    title: 'Protocol methods',
    source: 'packages/protocol/src/catalog.ts (CATALOG)',
    entries,
  }
}

function settingsReference(): ReferenceSection {
  const entries: ReferenceEntry[] = SETTINGS_FIELDS.map((field) => ({
    id: field.path,
    kind: 'field',
    signature: `${field.kind} = ${JSON.stringify(field.default)}`,
    summary: field.description,
  }))
  return {
    id: 'settings-fields',
    title: 'Settings fields',
    source: 'packages/extension/src/settings/schema.ts (SETTINGS_FIELDS)',
    entries,
  }
}

function storageReference(): ReferenceSection {
  const entries: ReferenceEntry[] = Object.entries(STORAGE_KEYS).map(([name, key]) => ({
    id: key,
    kind: 'namespace',
    signature: `chrome.storage key "${key}"`,
    summary: STORAGE_KEY_SUMMARIES[name] ?? 'Storage key managed by the versioned storage facade.',
  }))
  return {
    id: 'storage-namespaces',
    title: 'Storage namespaces',
    source: 'packages/extension/src/storage/namespaces.ts (STORAGE_KEYS)',
    entries,
  }
}

function loadArchivedVersions(): ArchivedVersion[] {
  const versions: ArchivedVersion[] = []
  let listing: string[] = []
  try {
    listing = fs.readdirSync(ARCHIVE_DIR)
  } catch {
    return versions
  }
  for (const file of listing.filter((f) => f.endsWith('.json')).sort()) {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(path.join(ARCHIVE_DIR, file), 'utf8')
      ) as ArchivedVersion
      if (typeof parsed.version === 'string' && Array.isArray(parsed.pages)) versions.push(parsed)
    } catch {
      // a corrupted snapshot is skipped — the site still builds current-only
    }
  }
  return versions
}

function demosBody(): string {
  let fixtures: string[] = []
  try {
    fixtures = fs
      .readdirSync(FIXTURES_DIR)
      .filter((f) => f.endsWith('.html'))
      .sort()
  } catch {
    fixtures = []
  }
  const cards = fixtures
    .map((fixture) => {
      const name = fixture.replace(/\.html$/, '')
      return [
        `<div class="demo-card" data-demo-fixture="${name}">`,
        `<h3>${name}</h3>`,
        `<p>Recorded AI-Mode fixture from the M8 corpus, replayed by the gallery player over the real adapter.</p>`,
        `<p>Run <code>pnpm gallery:build</code>, serve <code>packages/testkit/dist-gallery</code> with the fixture server, and replay this fixture.</p>`,
        `<p><a href="/demos/index.html#replay">replay</a></p>`,
        `</div>`,
      ].join('')
    })
    .join('\n')
  return [
    `<h1>Interactive demos</h1>`,
    `<p>Every demo replays a recorded fixture through the real adapter — no live site, no network. The player ships in the testkit gallery.</p>`,
    cards,
  ].join('')
}

export function buildCoreSiteInput(now: string = '2026-12-10T00:00:00.000Z'): DocsSiteInput {
  const references = [protocolReference(), settingsReference(), storageReference()]
  const cookbookBody = renderMarkdownish(cookbookToMarkdown(COOKBOOK))
  const demos = demosBody()
  // M195: the benchmarks page renders the committed machine-readable twin
  // (docs/benchmarks.json); when the dashboard has not been generated yet
  // the page says so honestly instead of faking a body.
  const benchmarksBody = renderBenchmarksSiteBody(readBenchmarksTwin(REPO_ROOT))
  return {
    siteTitle: 'Vexel documentation',
    currentVersion: '0.3.0',
    generatedAt: now,
    references,
    archived: loadArchivedVersions(),
    cookbookBody,
    demosBody: demos,
    benchmarksBody,
    searchDocuments(): SearchDocument[] {
      const documents: SearchDocument[] = []
      documents.push({
        id: 'index',
        title: 'Vexel documentation',
        section: 'home',
        body: 'versioned documentation site api references cookbook demos search',
        url: '/index.html',
      })
      for (const section of references) {
        for (const entry of section.entries) {
          documents.push({
            id: `${section.id}:${entry.id}`,
            title: `${entry.id} — ${section.title}`,
            section: section.id,
            body: `${entry.kind} ${entry.signature} ${entry.summary}`,
            url: `/reference/${section.id}.html`,
          })
        }
      }
      documents.push({
        id: 'cookbook',
        title: 'Cookbook — 50 recipes',
        section: 'cookbook',
        body: COOKBOOK.map((recipe) => `${recipe.title} ${recipe.summary}`).join(' '),
        url: '/cookbook/index.html',
      })
      documents.push({
        id: 'demos',
        title: 'Interactive demos',
        section: 'demos',
        body: 'recorded fixture replay gallery player adapters',
        url: '/demos/index.html',
      })
      documents.push({
        id: 'benchmarks',
        title: 'Public benchmarks',
        section: 'benchmarks',
        body: 'benchmarks transparency dashboard repair accuracy eval trends perf budgets corpora',
        url: '/benchmarks/index.html',
      })
      return documents
    },
  }
}
