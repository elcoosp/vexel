/**
 * M8 (milestones/M8.md) — the DOM fixture sanitizer.
 *
 *   "Create `packages/testkit` with a capture CLI (`pnpm capture:dom`) that
 *    snapshots the AI Mode page (**outerHTML with text replaced by
 *    length-preserving lorem, attributes kept**) and records adapter health."
 *
 * Properties (each pinned by a test in test/sanitize.test.ts):
 * - deterministic: the same page text always produces the same bytes,
 * - length-preserving: every text node keeps its exact character count,
 * - attributes kept: attribute NAMES and non-URL values survive untouched,
 * - privacy-first: absolute http(s) URLs in link-bearing attributes are
 *   replaced by `#removed` (the committed corpus must never carry real
 *   links — enforced again by the privacy filter on the corpus itself),
 * - idempotent: sanitize(sanitize(x)) === sanitize(x).
 */
import { parseHTML } from 'linkedom'

const LOREM =
  'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua '

/** Deterministic lorem replacement of exactly `len` characters. */
export function loremOfLength(len: number): string {
  if (len <= 0) return ''
  let out = ''
  for (let i = 0; i < len; i++) {
    out += LOREM[i % LOREM.length]
  }
  return out
}

/** Scheme-bearing absolute URL (http/https) anywhere in a value. */
const ABSOLUTE_URL = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//

/** Attributes whose values may carry referencable destinations. */
const URL_ATTRS = new Set(['href', 'src', 'action', 'poster', 'data', 'srcset'])

/** True when a text node must keep its content (whitespace-only formatting). */
function isWhitespaceOnly(text: string): boolean {
  return text.length > 0 && text.trim() === ''
}

/**
 * Sanitize a captured HTML string into a committable fixture.
 *
 * Text nodes become length-preserving lorem; whitespace-only text nodes are
 * kept (they encode the page's formatting); link-bearing attributes that
 * point at absolute URLs are neutralized; every other attribute is kept as
 * captured. `<!doctype html>` is emitted once at the top.
 */
export function sanitizeHtml(html: string): string {
  const { document } = parseHTML(html)
  if (!document || !document.documentElement) {
    // Not a parseable document — degrade to text-only lorem replacement.
    return '<!doctype html>\n' + loremOfLength(html.length)
  }

  const walker = document.createTreeWalker(document.body ?? document.documentElement, 4) // SHOW_TEXT
  const textNodes: Text[] = []
  let current = walker.currentNode as Text | null
  while (current) {
    if (current.nodeType === 3) textNodes.push(current)
    current = walker.nextNode() as Text | null
  }
  for (const node of textNodes) {
    const raw = node.data ?? ''
    node.data = isWhitespaceOnly(raw) ? raw : loremOfLength(raw.length)
  }

  const hosts = [document.documentElement]
  while (hosts.length > 0) {
    const el = hosts.pop()
    if (!el) continue
    for (const attr of Array.from(el.attributes ?? [])) {
      if (!URL_ATTRS.has(attr.name)) continue
      const value = attr.value ?? ''
      if (ABSOLUTE_URL.test(value.trim())) {
        el.setAttribute(attr.name, '#removed')
      }
    }
    hosts.push(...(Array.from(el.children ?? []) as HTMLElement[]))
  }

  return '<!doctype html>\n' + (document.documentElement.outerHTML ?? '')
}
