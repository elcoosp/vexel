/**
 * docs-platform/site — the versioned static site builder (M175).
 *
 * M175.md scope: "Static site … with versioning and search", "Interactive
 * demos using recorded fixtures" and the "Build size checks" / "Link
 * checker" test plan. The builder is pure string assembly: it takes the
 * composed input (references, cookbook, demos, archived versions) and
 * emits the complete file map — every page, the versioned archive trees
 * and `assets/search-index.json`. Zero dependencies, deterministic bytes,
 * and the client-side search replays the exact scoring `searchIndex()`
 * pins (ADR 0058: no docs-site framework, no new supply-chain surface).
 */
import { buildSearchIndex, searchIndex, type SearchDocument, type SearchIndex } from './search.ts'
import { renderReferenceMarkdown, type ReferenceSection } from './reference.ts'

export { renderReferenceMarkdown }
export type { ReferenceSection }

/** Whole-site byte ceiling — the M175 "Build size checks" gate. */
export const SITE_BYTE_BUDGET = 2_000_000

export interface SitePage {
  path: string
  title: string
  section: string
  body: string
}

export interface ArchivedVersion {
  version: string
  pages: readonly SitePage[]
}

export interface DocsSiteInput {
  siteTitle: string
  currentVersion: string
  generatedAt: string
  references: readonly ReferenceSection[]
  archived: readonly ArchivedVersion[]
  /** Pre-rendered cookbook page body (from the recipe registry). */
  cookbookBody: string
  /** Pre-rendered demos page body (from the recorded fixture corpus). */
  demosBody: string
  /** Pre-rendered benchmarks page body (from the committed M195 twin). */
  benchmarksBody: string
  searchDocuments(): readonly SearchDocument[]
}

const esc = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** Minimal markdown-ish renderer: headings, lists, code fences, paragraphs. */
export function renderMarkdownish(source: string): string {
  const out: string[] = []
  let inCode = false
  let inList = false
  const closeList = (): void => {
    if (inList) {
      out.push('</ul>')
      inList = false
    }
  }
  for (const line of source.split('\n')) {
    if (line.startsWith('```')) {
      if (inCode) {
        out.push('</code></pre>')
        inCode = false
      } else {
        out.push('<pre><code>')
        inCode = true
      }
      continue
    }
    if (inCode) {
      out.push(esc(line))
      continue
    }
    if (line.startsWith('### ')) {
      closeList()
      out.push(`<h3 id="${esc(headingSlug(line.slice(4)))}">${esc(line.slice(4))}</h3>`)
    } else if (line.startsWith('## ')) {
      closeList()
      out.push(`<h2 id="${esc(headingSlug(line.slice(3)))}">${esc(line.slice(3))}</h2>`)
    } else if (/^\d+\. /.test(line)) {
      if (!inList) {
        out.push('<ul>')
        inList = true
      }
      out.push(`<li>${esc(line.replace(/^\d+\. /, ''))}</li>`)
    } else if (line.trim() === '') {
      closeList()
    } else {
      closeList()
      out.push(`<p>${esc(line)}</p>`)
    }
  }
  closeList()
  if (inCode) out.push('</code></pre>')
  return out.join('\n')
}

function headingSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

const NAV_LINKS: readonly { href: string; label: string }[] = [
  { href: '/index.html', label: 'Home' },
  { href: '/reference/protocol-methods.html', label: 'Protocol' },
  { href: '/reference/settings-fields.html', label: 'Settings' },
  { href: '/reference/storage-namespaces.html', label: 'Storage' },
  { href: '/cookbook/index.html', label: 'Cookbook' },
  { href: '/demos/index.html', label: 'Demos' },
  { href: '/benchmarks/index.html', label: 'Benchmarks' },
]

/** The inline search client — replays the tokenize + idf scoring of search.ts. */
const SEARCH_CLIENT_JS = `
(function () {
  var INDEX = null;
  var input = document.getElementById('site-search');
  var out = document.getElementById('search-results');
  function tokenize(text) {
    return text.toLowerCase().split(/[^a-z0-9_.:]+/).filter(function (t) { return t.length > 0 });
  }
  function render(hits) {
    if (!out) return;
    if (hits.length === 0) { out.innerHTML = ''; return; }
    out.innerHTML = '<ul>' + hits.map(function (h) {
      return '<li><a href="' + h.url + '">' + h.title + '</a> <span>score ' + h.score + '</span></li>';
    }).join('') + '</ul>';
  }
  function run() {
    if (!INDEX || !input) return;
    var tokens = tokenize(input.value).filter(function (t, i, a) { return a.indexOf(t) === i });
    if (tokens.length === 0) { render([]); return; }
    var total = Object.keys(INDEX.documents).length;
    var scores = {};
    for (var ti = 0; ti < tokens.length; ti++) {
      var postings = INDEX.index[tokens[ti]] || [];
      var idf = postings.length === 0 ? 0 : Math.log(1 + total / postings.length);
      for (var pi = 0; pi < postings.length; pi++) {
        var id = postings[pi];
        if (!scores[id]) scores[id] = { score: 0, hits: 0 };
        scores[id].score += idf;
        scores[id].hits += 1;
      }
    }
    var hits = Object.keys(scores).map(function (id) {
      var doc = INDEX.documents[id] || { title: id, url: '/' };
      return { id: id, title: doc.title, url: doc.url, score: scores[id].score };
    }).sort(function (a, b) { return b.score - a.score }).slice(0, 10);
    render(hits);
  }
  if (input) {
    input.addEventListener('input', function () {
      if (!INDEX) {
        fetch('/assets/search-index.json').then(function (r) { return r.json() }).then(function (json) {
          INDEX = json;
          run();
        });
      } else run();
    });
  }
})();
`

interface PageSpec {
  title: string
  content: string
  archived?: boolean
  version?: string
}

function layout(input: DocsSiteInput, spec: PageSpec): string {
  const archivedBanner = spec.archived
    ? `<div class="banner">archived documentation for version ${esc(spec.version ?? '')} — <a href="/index.html">back to current</a></div>`
    : ''
  const nav = NAV_LINKS.map((link) => `<a href="${link.href}">${esc(link.label)}</a>`).join('')
  return [
    '<!doctype html>',
    `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>${esc(spec.title)} — ${esc(input.siteTitle)}</title>`,
    `<style>`,
    `body{font-family:system-ui,sans-serif;margin:0;max-width:60rem;padding:0 1rem;color:#1a1a2e}`,
    `nav{display:flex;gap:1rem;padding:.75rem 0;border-bottom:1px solid #e2e2ee;flex-wrap:wrap}`,
    `nav a{color:#3b5bdb;text-decoration:none}`,
    `.banner{background:#fff3bf;border:1px solid #f59f00;padding:.5rem .75rem;margin:.75rem 0;border-radius:.25rem}`,
    `#search-results ul{list-style:none;padding:0}#search-results li{padding:.15rem 0}`,
    `pre{background:#f4f4f8;padding:.75rem;overflow-x:auto;border-radius:.25rem}`,
    `code{font-family:ui-monospace,monospace}`,
    `table{border-collapse:collapse;width:100%;font-size:.9rem}`,
    `th,td{border:1px solid #e2e2ee;padding:.3rem .5rem;text-align:left;vertical-align:top}`,
    `</style></head><body>`,
    `<header><p class="site-title">${esc(input.siteTitle)} · version ${esc(input.currentVersion)}</p>${nav}`,
    `<input id="site-search" type="search" placeholder="Search" aria-label="Search docs"><div id="search-results"></div></header>`,
    archivedBanner,
    `<main>${spec.content}</main>`,
    `<footer><p>Generated ${esc(input.generatedAt)} · local-first, zero telemetry.</p></footer>`,
    `<script>${SEARCH_CLIENT_JS}</script>`,
    `</body></html>`,
  ].join('')
}

function referencePage(section: ReferenceSection): PageSpec {
  const rows = section.entries
    .map(
      (entry) =>
        `<tr><td><code>${esc(entry.id)}</code></td><td>${esc(entry.kind)}</td><td><code>${esc(entry.signature)}</code></td><td>${esc(entry.summary)}</td></tr>`
    )
    .join('')
  const content = [
    `<h1>${esc(section.title)}</h1>`,
    `<p>Generated from <code>${esc(section.source)}</code> — the docs-match test fails when this page drifts from the registry.</p>`,
    `<table><thead><tr><th>Id</th><th>Kind</th><th>Signature</th><th>Summary</th></tr></thead><tbody>${rows}</tbody></table>`,
  ].join('')
  return { title: section.title, content }
}

/** The current-version page set — shared by the builder and the archiver. */
export function buildPageSpecs(input: DocsSiteInput): SitePage[] {
  const pages: SitePage[] = []
  const referenceLinks = input.references
    .map(
      (r) =>
        `<li><a href="/reference/${r.id}.html">${esc(r.title)}</a> (${r.entries.length} entries)</li>`
    )
    .join('')
  pages.push({
    path: 'index.html',
    title: 'Home',
    section: 'home',
    body: [
      `<h1>${esc(input.siteTitle)}</h1>`,
      `<p>The versioned documentation site for the Vexel extension and its local bridge — generated from the live registries by the M175 documentation platform.</p>`,
      `<h2>API references</h2><ul>${referenceLinks}</ul>`,
      `<h2>Guides</h2><ul><li><a href="/cookbook/index.html">Cookbook</a> — 50 recipes, every one executed in CI</li>`,
      `<li><a href="/demos/index.html">Demos</a> — interactive replays over recorded fixtures</li>`,
      `<li><a href="/benchmarks/index.html">Public benchmarks</a> — the M195 transparency dashboard from the committed CI artifacts</li></ul>`,
      input.archived.length > 0
        ? `<h2>Archived versions</h2><ul>${input.archived
            .map(
              (v) => `<li><a href="/version/${v.version}/index.html">v${esc(v.version)}</a></li>`
            )
            .join('')}</ul>`
        : '',
    ].join(''),
  })
  for (const section of input.references) {
    const page = referencePage(section)
    pages.push({
      path: `reference/${section.id}.html`,
      title: page.title,
      section: section.id,
      body: page.content,
    })
  }
  pages.push({
    path: 'cookbook/index.html',
    title: 'Cookbook',
    section: 'cookbook',
    body: input.cookbookBody,
  })
  pages.push({ path: 'demos/index.html', title: 'Demos', section: 'demos', body: input.demosBody })
  pages.push({
    path: 'benchmarks/index.html',
    title: 'Public benchmarks',
    section: 'benchmarks',
    body: input.benchmarksBody,
  })
  return pages
}

export function buildDocsSite(input: DocsSiteInput): Map<string, string> {
  const files = new Map<string, string>()
  const emit = (path: string, spec: PageSpec, archived: boolean, version?: string): void => {
    files.set(path, layout(input, { ...spec, archived, version }))
  }

  for (const page of buildPageSpecs(input)) {
    emit(page.path, { title: page.title, content: page.body }, false)
  }

  // search index (documents carry the cookbook/reference bodies)
  const index: SearchIndex = buildSearchIndex(input.searchDocuments())
  files.set('assets/search-index.json', JSON.stringify(index))

  // archived versions
  for (const version of input.archived) {
    for (const page of version.pages) {
      files.set(
        `version/${version.version}/${page.path}`,
        layout(input, {
          title: page.title,
          content: page.body,
          archived: true,
          version: version.version,
        })
      )
    }
    if (!files.has(`version/${version.version}/index.html`)) {
      files.set(
        `version/${version.version}/index.html`,
        layout(input, {
          title: `v${version.version}`,
          content: `<h1>v${esc(version.version)}</h1>`,
          archived: true,
          version: version.version,
        })
      )
    }
  }
  return files
}

/** Answer a query offline — the same scoring the inline client replays. */
export { searchIndex }
