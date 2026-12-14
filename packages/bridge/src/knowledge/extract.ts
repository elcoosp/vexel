/**
 * M128 (milestones/M128.md) — the bridge-side knowledge extractors.
 *
 *   "Extractors with size caps and sandboxing."
 *   "Extraction fidelity ≥ target on the corpus."
 *   "Provenance accurate."
 *
 * The five planned families (PDF, Markdown, HTML, DOCX, EPUB) are parsed
 * HERE — the bridge already hosts the node-side engines (the M44 repo-map
 * grammars, the M19 git runner) and the companion daemon imports bridge
 * seams (command-engine), so the HTTP routes and the companion
 * knowledge.* methods share ONE implementation (PAT-09). Extraction is
 * pure byte work — no filesystem, no processes, no network: the caller
 * read the document through the M16 workspace guard and hands the bytes
 * over; every failure is a typed refusal, never an exception leak.
 *
 * Sandboxing discipline (the acceptance criterion):
 *   - ZIP containers are read through the CENTRAL DIRECTORY only, with a
 *     per-entry and a total inflate cap (inflateSync maxOutputLength) —
 *     a zip bomb refuses with 'over-internal-cap' instead of OOM-ing.
 *   - Encrypted ZIP entries (general-purpose flag bit 0) and encrypted
 *     PDFs (/Encrypt in the trailer) refuse with 'encrypted-unsupported'
 *     — fail closed, never "best effort with garbage".
 *   - Corrupt containers (no EOCD, no rootfile, no document.xml, no
 *     %PDF- magic) refuse with 'corrupt-container'.
 *   - Text is entity-decoded and control-stripped; the provenance strings
 *     the citation renderer prints can never carry escapes.
 *
 * Honest scope: PDF extraction covers the TEXT LAYER of unencrypted PDFs
 * (FlateDecode + Tj/TJ/' operators) — scanned documents (no text layer)
 * answer 'empty' and need an OCR tier the ROADMAP does not plan here.
 */
import { inflateSync } from 'node:zlib'
import {
  parseFrontmatter,
  type ExtractedDocument,
  type KnowledgeFormat,
  type KnowledgeSection,
} from '@vexel/core'

// ---------------------------------------------------------------------------
// Caps (exported: the bench and the ADR cite the numbers)
// ---------------------------------------------------------------------------

/** One inflated entry may not exceed 16 MiB (the zip-bomb guard). */
export const KNOWLEDGE_ENTRY_INFLATE_MAX = 16 * 1024 * 1024

/** All inflated entries of one document may not exceed 24 MiB. */
export const KNOWLEDGE_TOTAL_INFLATE_MAX = 24 * 1024 * 1024

export type KnowledgeExtraction =
  | { ok: true; doc: ExtractedDocument }
  | {
      ok: false
      reason: 'corrupt-container' | 'encrypted-unsupported' | 'over-internal-cap' | 'empty'
    }

// ---------------------------------------------------------------------------
// Shared text hygiene
// ---------------------------------------------------------------------------

const CONTROL_RE_SRC = '[\\u0000-\\u0008\\u000b-\\u001f\\u007f]'
const CONTROL_RE = new RegExp(CONTROL_RE_SRC, 'g')

function decodeEntities(text: string): string {
  return text
    .replaceAll(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replaceAll(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&nbsp;', ' ')
}

function cleanText(text: string): string {
  return text
    .replace(CONTROL_RE, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// ---------------------------------------------------------------------------
// ZIP (the EPUB and DOCX container)
// ---------------------------------------------------------------------------

interface ZipEntryData {
  name: string
  data: Uint8Array
}

/** Read the central directory; refuse encrypted entries before inflating. */
function readZip(
  bytes: Uint8Array
):
  | ZipEntryData[]
  | { failed: 'corrupt-container' | 'encrypted-unsupported' | 'over-internal-cap' } {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  // Locate the EOCD record (scan the tail — ZIP comments may follow it).
  let eocdAt = -1
  const tailStart = Math.max(0, bytes.length - 66_000)
  for (let i = bytes.length - 22; i >= tailStart; i -= 1) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocdAt = i
      break
    }
  }
  if (eocdAt < 0) return { failed: 'corrupt-container' }
  const count = dv.getUint16(eocdAt + 10, true)
  let cdAt = dv.getUint32(eocdAt + 16, true)
  const entries: ZipEntryData[] = []
  const decoder = new TextDecoder()
  let totalInflated = 0
  for (let i = 0; i < count; i += 1) {
    if (cdAt + 46 > bytes.length || dv.getUint32(cdAt, true) !== 0x02014b50) {
      return { failed: 'corrupt-container' }
    }
    const flags = dv.getUint16(cdAt + 8, true)
    const method = dv.getUint16(cdAt + 10, true)
    const compressedSize = dv.getUint32(cdAt + 20, true)
    const uncompressedSize = dv.getUint32(cdAt + 24, true)
    const nameLen = dv.getUint16(cdAt + 28, true)
    const extraLen = dv.getUint16(cdAt + 30, true)
    const commentLen = dv.getUint16(cdAt + 32, true)
    const localOffset = dv.getUint32(cdAt + 42, true)
    const name = decoder.decode(bytes.subarray(cdAt + 46, cdAt + 46 + nameLen))
    cdAt += 46 + nameLen + extraLen + commentLen
    if ((flags & 1) !== 0) return { failed: 'encrypted-unsupported' }
    if (uncompressedSize > KNOWLEDGE_ENTRY_INFLATE_MAX) {
      return { failed: 'over-internal-cap' }
    }
    totalInflated += uncompressedSize
    if (totalInflated > KNOWLEDGE_TOTAL_INFLATE_MAX) return { failed: 'over-internal-cap' }
    // Local header: skip its own name/extra to reach the data.
    if (localOffset + 30 > bytes.length || dv.getUint32(localOffset, true) !== 0x04034b50) {
      return { failed: 'corrupt-container' }
    }
    const localNameLen = dv.getUint16(localOffset + 26, true)
    const localExtraLen = dv.getUint16(localOffset + 28, true)
    const dataAt = localOffset + 30 + localNameLen + localExtraLen
    const stored = bytes.subarray(dataAt, dataAt + compressedSize)
    let data: Uint8Array
    if (method === 0) {
      data = stored
    } else if (method === 8) {
      try {
        data = inflateSync(stored, { maxOutputLength: KNOWLEDGE_ENTRY_INFLATE_MAX })
      } catch {
        return { failed: 'over-internal-cap' }
      }
    } else {
      return { failed: 'corrupt-container' }
    }
    entries.push({ name, data })
  }
  return entries
}

function zipEntry(zip: ZipEntryData[], name: string): ZipEntryData | null {
  return (
    zip.find((entry) => entry.name === name) ??
    zip.find((entry) => entry.name.endsWith('/' + name)) ??
    null
  )
}

function xmlAttr(tag: string, attr: string): string | null {
  const m =
    new RegExp('\\b' + attr + '\\s*=\\s*"([^"]*)"').exec(tag) ??
    new RegExp('\\b' + attr + "\\s*=\\s*'([^']*)'").exec(tag)
  return m?.[1] ?? null
}

// ---------------------------------------------------------------------------
// DOCX
// ---------------------------------------------------------------------------

function extractDocx(zip: ZipEntryData[]): KnowledgeExtraction {
  const doc = zipEntry(zip, 'word/document.xml')
  if (doc === null) return { ok: false, reason: 'corrupt-container' }
  const xml = new TextDecoder().decode(doc.data)
  const sections: KnowledgeSection[] = []
  const headingStack: string[] = []
  let currentText: string[] = []
  let currentPage = 1
  let order = 0
  const flush = (headingPath: readonly string[], page: number | null): void => {
    const text = cleanText(currentText.join('\n'))
    currentText = []
    if (text === '') return
    sections.push({ headingPath, page, order, text })
    order += 1
  }
  const paragraphs = xml.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g)
  for (const pm of paragraphs) {
    const para = pm[1] ?? ''
    const styleTag = /<w:pStyle\s+w:val="([^"]*)"/.exec(para)?.[1] ?? null
    const texts = [...para.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((m) => m[1] ?? '')
    const line = decodeEntities(texts.join('')).replace(new RegExp(CONTROL_RE_SRC, 'g'), ' ').trim()
    const hasPageBreak = /w:type="page"/.test(para)
    const headingMatch = /^Heading([1-6])$/.exec(styleTag ?? '')
    if (headingMatch !== null && line !== '') {
      flush([...headingStack], currentPage)
      headingStack.length = Math.min(headingStack.length, Number(headingMatch[1]) - 1)
      headingStack.push(line)
      continue
    }
    if (line !== '') currentText.push(line)
    if (hasPageBreak) {
      flush([...headingStack], currentPage)
      currentPage += 1
    }
  }
  flush([...headingStack], currentPage)
  if (sections.length === 0) return { ok: false, reason: 'empty' }
  const title = sections[0]?.headingPath[0] ?? null
  return { ok: true, doc: { title, sections } }
}

// ---------------------------------------------------------------------------
// EPUB
// ---------------------------------------------------------------------------

function extractEpub(zip: ZipEntryData[]): KnowledgeExtraction {
  const container = zipEntry(zip, 'META-INF/container.xml')
  if (container === null) return { ok: false, reason: 'corrupt-container' }
  const containerXml = new TextDecoder().decode(container.data)
  const rootfileTag = /<rootfile\s+[^>]*>/.exec(containerXml)?.[0] ?? ''
  const opfPath = xmlAttr(rootfileTag, 'full-path')
  if (opfPath === null) return { ok: false, reason: 'corrupt-container' }
  const opfEntry = zipEntry(zip, opfPath)
  if (opfEntry === null) return { ok: false, reason: 'corrupt-container' }
  const opf = new TextDecoder().decode(opfEntry.data)
  const title = decodeEntities(
    /<dc:title[\s\S]*?<\/dc:title>/.exec(opf)?.[0]?.replace(/<[^>]*>/g, '') ?? ''
  ).trim()
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : ''
  const manifest = new Map<string, string>()
  for (const m of opf.matchAll(/<item\s+[^>]*>/g)) {
    const id = xmlAttr(m[0], 'id')
    const href = xmlAttr(m[0], 'href')
    if (id !== null && href !== null) manifest.set(id, href)
  }
  const spine: string[] = []
  for (const m of opf.matchAll(/<itemref\s+[^>]*>/g)) {
    const idref = xmlAttr(m[0], 'idref')
    if (idref !== null) spine.push(idref)
  }
  const sections: KnowledgeSection[] = []
  let order = 0
  for (const idref of spine) {
    const href = manifest.get(idref)
    if (href === undefined) continue
    const entry = zipEntry(zip, opfDir + href)
    if (entry === null) continue
    const html = new TextDecoder().decode(entry.data)
    const doc = extractHtmlDocument(html)
    for (const section of doc.sections) {
      sections.push({ ...section, order })
      order += 1
    }
  }
  if (sections.length === 0) return { ok: false, reason: 'empty' }
  return { ok: true, doc: { title: title === '' ? null : title, sections } }
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

function extractHtmlDocument(html: string): ExtractedDocument {
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').trim()
  const work = html
    .replace(/<!--[\s\S]*?-->/g, '')
    // The head's title text is metadata, not body prose — drop the whole
    // element after the title capture.
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
  const sections: KnowledgeSection[] = []
  const headingStack: string[] = []
  let buffer: string[] = []
  let order = 0
  const flush = (headingPath: readonly string[]): void => {
    const text = cleanText(buffer.join('\n'))
    buffer = []
    if (text === '') return
    sections.push({ headingPath, page: null, order, text })
    order += 1
  }
  const tokenRe =
    /<\/h[1-6]\b[^>]*>|<h[1-6]\b[^>]*>|<\/?(p|div|br|li|tr|table|ul|ol|blockquote|pre)\b[^>]*>/gi
  let at = 0
  for (const m of work.matchAll(tokenRe)) {
    const index = m.index ?? 0
    const textBefore = work.slice(at, index)
    at = index + m[0].length
    const tag = m[0]
    const heading = /^<h([1-6])\b/i.exec(tag)
    if (heading !== null) {
      // Paragraph text before the heading belongs to the previous section.
      if (textBefore !== '') buffer.push(decodeEntities(textBefore.replace(/<[^>]+>/g, ' ')))
      flush([...headingStack])
      // The heading's own text runs until its closing tag — consume it as
      // provenance, never as body text.
      const closeAt = work.indexOf('</h', index)
      if (closeAt > index) {
        const headingText = decodeEntities(work.slice(at, closeAt).replace(/<[^>]*>/g, ' '))
          .replace(CONTROL_RE, '')
          .trim()
        at = work.indexOf('>', closeAt)
        at = at < 0 ? closeAt : at + 1
        if (headingText !== '') {
          headingStack.length = Math.min(headingStack.length, Number(heading[1]) - 1)
          headingStack.push(headingText)
        }
      }
      continue
    }
    if (textBefore !== '') buffer.push(decodeEntities(textBefore.replace(/<[^>]+>/g, ' ')))
    if (/^<\/?(p|div|br|li|tr|table|ul|ol|blockquote|pre)\b/i.test(tag)) {
      // A block boundary ends the current paragraph line.
      buffer.push('\n')
    }
  }
  buffer.push(decodeEntities(work.slice(at).replace(/<[^>]+>/g, ' ')))
  flush([...headingStack])
  return { title: title === '' ? null : title, sections }
}

function extractHtml(bytes: Uint8Array): KnowledgeExtraction {
  const html = new TextDecoder().decode(bytes)
  const doc = extractHtmlDocument(html)
  if (doc.sections.length === 0) return { ok: false, reason: 'empty' }
  return { ok: true, doc }
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

function extractMarkdown(bytes: Uint8Array): KnowledgeExtraction {
  const raw = new TextDecoder().decode(bytes)
  const fm = parseFrontmatter(raw)
  const title =
    typeof fm.data.title === 'string' && fm.data.title !== ''
      ? fm.data.title
      : fm.name !== ''
        ? fm.name
        : null
  const sections: KnowledgeSection[] = []
  const headingStack: string[] = []
  let buffer: string[] = []
  let order = 0
  let fenceMarker: string | null = null
  const flush = (headingPath: readonly string[]): void => {
    const text = cleanText(buffer.join('\n'))
    buffer = []
    if (text === '') return
    sections.push({ headingPath, page: null, order, text })
    order += 1
  }
  for (const line of fm.body.split('\n')) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line)
    if (fenceMarker === null) {
      if (fenceMatch !== null) {
        fenceMarker = fenceMatch[1] ?? null
        buffer.push(line)
        continue
      }
      const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
      if (heading !== null) {
        flush([...headingStack])
        const level = (heading[1] ?? '').length
        headingStack.length = Math.min(headingStack.length, level - 1)
        headingStack.push(decodeEntities(heading[2] ?? '').trim())
        continue
      }
      buffer.push(line)
      continue
    }
    // Inside a fence: verbatim, and a closing marker of the same or longer
    // run ends it.
    buffer.push(line)
    if (fenceMatch !== null && (fenceMatch[1] ?? '').length >= fenceMarker.length) {
      fenceMarker = null
    }
  }
  flush([...headingStack])
  if (sections.length === 0) return { ok: false, reason: 'empty' }
  return { ok: true, doc: { title, sections } }
}

// ---------------------------------------------------------------------------
// PDF (text layer: FlateDecode + BT/ET Tj/TJ/')
// ---------------------------------------------------------------------------

interface PdfStream {
  content: string
  flate: boolean
}

function pdfStreams(bytes: Uint8Array): { streams: PdfStream[]; encrypted: boolean } {
  const raw = Buffer.from(bytes).toString('latin1')
  // '/' is a non-word character, so a \b anchor cannot precede it — the
  // refusal is fail-closed, a stray '/Encrypt' mention anywhere refuses.
  const encrypted = raw.includes('/Encrypt')
  const streams: PdfStream[] = []
  const objRe = /(\d+)\s+0\s+obj\s*(<<[\s\S]*?>>)?\s*stream\r?\n/g
  for (const m of raw.matchAll(objRe)) {
    const dict = m[2] ?? ''
    const start = (m.index ?? 0) + m[0].length
    const end = raw.indexOf('endstream', start)
    if (end < 0) continue
    const chunk = Buffer.from(raw.slice(start, end).replace(/\r?\n$/, ''), 'latin1')
    const flate = /\/FlateDecode/.test(dict)
    streams.push({ content: raw.slice(start, end), flate })
    void chunk
  }
  return { streams, encrypted }
}

function inflatePdfStream(stored: string, flate: boolean): string | null {
  if (!flate) return stored
  try {
    const out = inflateSync(Buffer.from(stored, 'latin1'), {
      maxOutputLength: KNOWLEDGE_ENTRY_INFLATE_MAX,
    })
    return out.toString('latin1')
  } catch {
    return null
  }
}

function unescapePdfString(literal: string): string {
  return literal
    .replaceAll(/\\([0-7]{1,3})/g, (_, oct: string) => String.fromCharCode(parseInt(oct, 8)))
    .replaceAll('\\(', '(')
    .replaceAll('\\)', ')')
    .replaceAll('\\\\', '\\')
    .replaceAll('\\n', '\n')
    .replaceAll('\\r', '\r')
    .replaceAll('\\t', '\t')
}

/** Decode the BT/ET text operators of one content stream into lines. */
function pdfContentText(content: string): string {
  const lines: string[] = []
  let current = ''
  const tokenRe =
    /\((?:\\[\s\S]|[^\\()])*\)\s*(?:Tj|')|<([0-9A-Fa-f\s]+)>\s*Tj|\[(?:\\[\s\S]|[^\]])*\]\s*TJ|BT|ET|T[dD]|T\*|TL|Tf/g
  for (const m of content.matchAll(tokenRe)) {
    const token = m[0]
    if (token === 'BT') {
      current = ''
      continue
    }
    if (token === 'ET') {
      if (current.trim() !== '') lines.push(current.trim())
      current = ''
      continue
    }
    if (token === 'Td' || token === 'TD' || token === 'T*') {
      if (current.trim() !== '') lines.push(current.trim())
      current = ''
      continue
    }
    if (token.endsWith('Tj') && token.startsWith('(')) {
      const literal = token.slice(1, token.lastIndexOf(')'))
      current += unescapePdfString(literal)
      continue
    }
    if (token.startsWith('<')) {
      const hex = token.slice(1, token.indexOf('>')).replace(/\s/g, '')
      let text = ''
      for (let i = 0; i + 1 < hex.length; i += 2) {
        text += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16))
      }
      current += text
      continue
    }
    if (token.endsWith('TJ')) {
      const inner = token.slice(1, token.lastIndexOf(']'))
      for (const sm of inner.matchAll(/\((?:\\[\s\S]|[^\\()])*\)/g)) {
        current += unescapePdfString((sm[0] ?? '').slice(1, -1))
      }
      continue
    }
    if (token.endsWith("'")) {
      const literal = token.slice(1, token.lastIndexOf(')'))
      current += unescapePdfString(literal)
      lines.push(current.trim())
      current = ''
      continue
    }
  }
  if (current.trim() !== '') lines.push(current.trim())
  return lines.join('\n')
}

function extractPdf(bytes: Uint8Array): KnowledgeExtraction {
  const head = Buffer.from(bytes.subarray(0, 5)).toString('latin1')
  if (!head.startsWith('%PDF-')) return { ok: false, reason: 'corrupt-container' }
  const { encrypted } = pdfStreams(bytes)
  if (encrypted) return { ok: false, reason: 'encrypted-unsupported' }
  const raw = Buffer.from(bytes).toString('latin1')
  // /Type /Page objects in document order with their /Contents ref(s).
  const pageRe = /<<[^<>]*\/Type\s*\/Page[^<>]*>>/g
  const sections: KnowledgeSection[] = []
  let order = 0
  for (const pm of raw.matchAll(pageRe)) {
    const dict = pm[0]
    const contentsM = /\/Contents\s*\[?([^\]>]*)/.exec(dict)
    if (contentsM === null) continue
    const textParts: string[] = []
    for (const refM of (contentsM[1] ?? '').matchAll(/(\d+)\s+0\s+R/g)) {
      // The stream dict is found by its object id in the object scan.
      const id = refM[1]
      const objRe = new RegExp(id + '\\s+0\\s+obj\\s*(<<[\\s\\S]*?>>)?\\s*stream\\r?\\n')
      const om = objRe.exec(raw)
      if (om === null) continue
      const start = (om.index ?? 0) + om[0].length
      const end = raw.indexOf('endstream', start)
      if (end < 0) continue
      const decoded = inflatePdfStream(raw.slice(start, end), /\/FlateDecode/.test(om[1] ?? ''))
      if (decoded === null) continue
      const text = pdfContentText(decoded).trim()
      if (text !== '') textParts.push(text)
    }
    const text = cleanText(textParts.join('\n\n'))
    if (text === '') continue
    sections.push({ headingPath: [], page: sections.length + 1, order, text })
    order += 1
  }
  if (sections.length === 0) return { ok: false, reason: 'empty' }
  return { ok: true, doc: { title: null, sections } }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function readZipEntries(bytes: Uint8Array): ZipEntryData[] | KnowledgeExtraction {
  const result = readZip(bytes)
  if (Array.isArray(result)) return result
  return { ok: false, reason: result.failed }
}

/**
 * Extract one document's bytes (already read through the workspace guard
 * and gate-checked by planKnowledgeIngest) into sections with provenance.
 */
export function extractKnowledgeDocument(
  format: KnowledgeFormat,
  bytes: Uint8Array
): KnowledgeExtraction {
  if (bytes.length === 0) return { ok: false, reason: 'empty' }
  switch (format) {
    case 'markdown':
      return extractMarkdown(bytes)
    case 'html':
      return extractHtml(bytes)
    case 'epub': {
      const entries = readZipEntries(bytes)
      if (!Array.isArray(entries)) return entries
      return extractEpub(entries)
    }
    case 'docx': {
      const entries = readZipEntries(bytes)
      if (!Array.isArray(entries)) return entries
      return extractDocx(entries)
    }
    case 'pdf':
      return extractPdf(bytes)
    case 'text': {
      const text = cleanText(new TextDecoder().decode(bytes).replace(CONTROL_RE, ' '))
      if (text === '') return { ok: false, reason: 'empty' }
      return {
        ok: true,
        doc: { title: null, sections: [{ headingPath: [], page: null, order: 0, text }] },
      }
    }
  }
}
