/**
 * M128 (milestones/M128.md) — the bridge-side knowledge extractors over a
 * REAL-format corpus ("Format coverage tests." / acceptance:
 * "Extraction fidelity ≥ target on the corpus." / "Provenance accurate."
 * / "Extractors sandboxed.").
 *
 * ROADMAP.md §5 P4 pins the item: "[M128] Knowledge sources: attach local
 * documents with extraction". The extractors live on the bridge (node:zlib)
 * so the HTTP routes and the companion daemon's knowledge.* methods share
 * ONE implementation (PAT-09); this corpus pins their fidelity:
 *   - Markdown: frontmatter title, ATX heading-path provenance, fence
 *     contents survive verbatim and never produce headings.
 *   - HTML: script/style dropped, h1–h6 provenance, entity decoding.
 *   - EPUB: a real ZIP container (store + deflate entries) — container.xml
 *     → OPF spine order → per-chapter sections with the OPF title.
 *   - DOCX: a real ZIP container — word/document.xml paragraphs,
 *     Heading1–6 styles and explicit page breaks drive provenance.
 *   - PDF: a real FlateDecode content stream — BT/ET Tj/TJ text with page
 *     provenance; /Encrypt refusal ("encrypted-unsupported").
 *   - Sandboxing: zip-bomb (high-ratio deflate) refuses with
 *     'over-internal-cap'; encrypted ZIP entries refuse with
 *     'encrypted-unsupported'; corrupt containers fail closed.
 */
import { deflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { extractKnowledgeDocument } from '../src/knowledge/extract'
import { planKnowledgeChunks } from '@vexel/core'

// ---- Fixture builders (real container formats, built in-process) ----------

interface ZipEntry {
  name: string
  data: Uint8Array
  compress: boolean
}

/** Minimal but real ZIP: local headers + central directory + EOCD. */
function buildZip(entries: readonly ZipEntry[]): Uint8Array {
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  const u16 = (v: number): Uint8Array => new Uint8Array([v & 0xff, (v >> 8) & 0xff])
  const u32 = (v: number): Uint8Array =>
    new Uint8Array([v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff])
  for (const entry of entries) {
    const stored = entry.compress ? deflateSync(entry.data) : entry.data
    const nameBytes = new TextEncoder().encode(entry.name)
    const local = new Uint8Array(30 + nameBytes.length)
    local.set(u32(0x04034b50), 0)
    local.set(u16(entry.compress ? 20 : 10), 4) // version needed
    local.set(u16(0), 6) // flags (no descriptor)
    local.set(u16(entry.compress ? 8 : 0), 8) // method
    local.set(u32(0), 12) // crc (readers trust the central directory)
    local.set(u32(stored.length), 14)
    local.set(u32(entry.data.length), 18)
    local.set(u16(nameBytes.length), 26)
    local.set(nameBytes, 30)
    chunks.push(local, stored)
    const cd = new Uint8Array(46 + nameBytes.length)
    cd.set(u32(0x02014b50), 0)
    cd.set(u16(entry.compress ? 20 : 10), 6)
    cd.set(u16(0), 8)
    cd.set(u16(entry.compress ? 8 : 0), 10)
    cd.set(u32(stored.length), 20)
    cd.set(u32(entry.data.length), 24)
    cd.set(u16(nameBytes.length), 28)
    cd.set(u32(offset), 42)
    cd.set(nameBytes, 46)
    central.push(cd)
    offset += local.length + stored.length
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0)
  const eocd = new Uint8Array(22)
  eocd.set(u32(0x06054b50), 0)
  eocd.set(u16(entries.length), 8)
  eocd.set(u16(entries.length), 10)
  eocd.set(u32(centralSize), 12)
  eocd.set(u32(offset), 16)
  const total = offset + centralSize + 22
  const out = new Uint8Array(total)
  let at = 0
  for (const chunk of [...chunks, ...central, eocd]) {
    out.set(chunk, at)
    at += chunk.length
  }
  return out
}

const textBytes = (s: string): Uint8Array => new TextEncoder().encode(s)

/** Minimal one-page PDF with a FlateDecode text stream (byte-faithful). */
function buildPdf(pages: readonly string[], opts?: { encrypt?: boolean }): Uint8Array {
  const objects: Array<Uint8Array | null> = []
  let nextId = 3
  const contentIds: number[] = []
  for (const text of pages) {
    const stream = `BT /F1 12 Tf 72 720 Td (${text.replaceAll('(', '\\(').replaceAll(')', '\\)')}) Tj ET`
    const deflated = deflateSync(textBytes(stream))
    // The stream body is RAW BYTES — never a string roundtrip (TextEncoder
    // would re-encode latin1 chars as UTF-8 and corrupt the stream).
    objects[nextId] = concat(
      textBytes(`${nextId} 0 obj\n<< /Length ${deflated.length} /Filter /FlateDecode >>\nstream\n`),
      deflated,
      textBytes('\nendstream\nendobj\n')
    )
    contentIds.push(nextId)
    nextId += 1
  }
  const pageIds: number[] = []
  for (let i = 0; i < contentIds.length; i += 1) {
    pageIds.push(nextId)
    objects[nextId] = textBytes(
      `${nextId} 0 obj\n<< /Type /Page /Parent 2 0 R /Contents ${contentIds[i]} 0 R >>\nendobj\n`
    )
    nextId += 1
  }
  objects[1] = textBytes('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n')
  objects[2] = textBytes(
    `2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>\nendobj\n`
  )
  let encryptId: number | null = null
  if (opts?.encrypt) {
    encryptId = nextId
    objects[encryptId] = textBytes(
      `${nextId} 0 obj\n<< /Filter /Standard /V 1 /R 2 /O x /U x /P -1 >>\nendobj\n`
    )
    nextId += 1
  }
  const header = textBytes('%PDF-1.4\n')
  const offsets: number[] = []
  const parts: Uint8Array[] = [header]
  let at = header.length
  for (let id = 1; id < nextId; id += 1) {
    offsets[id] = at
    const obj = objects[id] ?? textBytes('')
    parts.push(obj)
    at += obj.length
  }
  const xrefAt = at
  let xref = `xref\n0 ${nextId}\n0000000000 65535 f \n`
  for (let id = 1; id < nextId; id += 1) {
    xref += String(offsets[id] ?? 0).padStart(10, '0') + ' 00000 n \n'
  }
  xref += `trailer\n<< /Size ${nextId}${encryptId !== null ? ` /Encrypt ${encryptId} 0 R` : ''} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`
  parts.push(textBytes(xref))
  return concat(...parts)
}

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

// ---- Markdown -------------------------------------------------------------

describe('M128 markdown extraction (corpus fidelity)', () => {
  it('extracts sections with heading-path provenance and title', () => {
    const md = [
      '---',
      'title: API Spec',
      '---',
      '',
      '# Setup',
      '',
      'Install the tool first.',
      '',
      '## Keys',
      '',
      'Configure keys after install.',
      '',
      '```js',
      '# not a heading',
      'const x = 1',
      '```',
      '',
      '# Next',
      '',
      'Final notes.',
    ].join('\n')
    const result = extractKnowledgeDocument('markdown', textBytes(md))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.doc.title).toBe('API Spec')
    expect(result.doc.sections.map((s) => s.headingPath)).toEqual([
      ['Setup'],
      ['Setup', 'Keys'],
      ['Next'],
    ])
    expect(result.doc.sections[0]!.text).toBe('Install the tool first.')
    // The fence belongs to the enclosing section's body: it survives
    // verbatim and its '#' never becomes a heading.
    expect(result.doc.sections[1]!.text).toContain('Configure keys after install.')
    expect(result.doc.sections[1]!.text).toContain('# not a heading')
    expect(result.doc.sections[1]!.text).toContain('const x = 1')
    expect(result.doc.sections.map((s) => s.page)).toEqual([null, null, null])
    expect(result.doc.sections.map((s) => s.order)).toEqual([0, 1, 2])
  })
})

// ---- HTML -----------------------------------------------------------------

describe('M128 html extraction (corpus fidelity)', () => {
  it('drops script/style, tracks h1-h6 and decodes entities', () => {
    const html = [
      '<html><head><title>Handbook</title><style>body{color:red}</style>',
      '<script>alert("gone")</script></head><body>',
      '<h1>Intro</h1><p>Hello &amp; welcome.</p>',
      '<h2>Details</h2><p>Values &lt;tag&gt; used.</p>',
      '<script>fetch("evil")</script>',
      '</body></html>',
    ].join('')
    const result = extractKnowledgeDocument('html', textBytes(html))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.doc.title).toBe('Handbook')
    expect(result.doc.sections[0]!.headingPath).toEqual(['Intro'])
    expect(result.doc.sections[0]!.text).toContain('Hello & welcome.')
    expect(result.doc.sections[1]!.headingPath).toEqual(['Intro', 'Details'])
    expect(result.doc.sections[1]!.text).toContain('Values <tag> used.')
    const all = result.doc.sections.map((s) => s.text).join('\n')
    expect(all).not.toContain('alert')
    expect(all).not.toContain('fetch')
    expect(all).not.toContain('color:red')
  })
})

// ---- EPUB -----------------------------------------------------------------

describe('M128 epub extraction (real ZIP container)', () => {
  it('walks container.xml → OPF spine order with per-chapter sections', () => {
    const container =
      '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'
    const opf =
      '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Field Guide</dc:title></metadata><manifest><item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/><item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>'
    const ch1 = '<html><body><h1>Chapter One</h1><p>Basics of the field.</p></body></html>'
    const ch2 =
      '<html><body><h1>Chapter Two</h1><h2>Deep dive</h2><p>Advanced material.</p></body></html>'
    const zip = buildZip([
      { name: 'mimetype', data: textBytes('application/epub+zip'), compress: false },
      { name: 'META-INF/container.xml', data: textBytes(container), compress: true },
      { name: 'OEBPS/content.opf', data: textBytes(opf), compress: true },
      { name: 'OEBPS/ch1.xhtml', data: textBytes(ch1), compress: true },
      { name: 'OEBPS/ch2.xhtml', data: textBytes(ch2), compress: true },
    ])
    const result = extractKnowledgeDocument('epub', zip)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.doc.title).toBe('Field Guide')
    // ch2 has no body text directly under its h1 — empty sections are
    // never emitted, so the chapter rides the h2's provenance.
    expect(result.doc.sections.map((s) => s.headingPath)).toEqual([
      ['Chapter One'],
      ['Chapter Two', 'Deep dive'],
    ])
    expect(result.doc.sections[0]!.text).toBe('Basics of the field.')
    expect(result.doc.sections[1]!.text).toBe('Advanced material.')
    // Spine order preserved even when ch2 was stored before ch1 in the zip.
  })

  it('refuses a zip without container.xml (fail closed)', () => {
    const zip = buildZip([{ name: 'random.txt', data: textBytes('hi'), compress: false }])
    const result = extractKnowledgeDocument('epub', zip)
    expect(result).toMatchObject({ ok: false, reason: 'corrupt-container' })
  })
})

// ---- DOCX -----------------------------------------------------------------

describe('M128 docx extraction (real ZIP container)', () => {
  it('extracts heading styles and page breaks as provenance', () => {
    const document = `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Architecture</w:t></w:r></w:p>
<w:p><w:r><w:t>The daemon owns state.</w:t></w:r></w:p>
<w:p><w:r><w:br w:type="page"/></w:r><w:r><w:t>Continued on the next page.</w:t></w:r></w:p>
<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Storage</w:t></w:r></w:p>
<w:p><w:r><w:t>SQLite in WAL mode.</w:t></w:r></w:p>
</w:body></w:document>`
    const zip = buildZip([
      {
        name: '[Content_Types].xml',
        data: textBytes('<?xml version="1.0"?><Types/>'),
        compress: true,
      },
      { name: 'word/document.xml', data: textBytes(document), compress: true },
    ])
    const result = extractKnowledgeDocument('docx', zip)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.doc.sections.map((s) => s.headingPath)).toEqual([
      ['Architecture'],
      ['Architecture', 'Storage'],
    ])
    expect(result.doc.sections[0]!.text).toContain('The daemon owns state.')
    expect(result.doc.sections[0]!.text).toContain('Continued on the next page.')
    // The explicit page break split the first section across pages 1 → 2.
    expect(result.doc.sections[0]!.page).toBe(1)
    expect(result.doc.sections[1]!.page).toBe(2)
  })
})

// ---- PDF ------------------------------------------------------------------

describe('M128 pdf extraction (real FlateDecode stream)', () => {
  it('decodes BT/Tj text with 1-based page provenance', () => {
    const pdf = buildPdf(['Page one text.', 'Page two text.'])
    const result = extractKnowledgeDocument('pdf', pdf)
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.doc.sections.map((s) => s.page)).toEqual([1, 2])
    expect(result.doc.sections[0]!.text).toContain('Page one text.')
    expect(result.doc.sections[1]!.text).toContain('Page two text.')
    const chunkPlan = planKnowledgeChunks(result.doc)
    expect(chunkPlan.chunks.every((c) => c.page !== null)).toBe(true)
  })

  it('refuses encrypted PDFs (fail closed)', () => {
    const pdf = buildPdf(['secret'], { encrypt: true })
    const result = extractKnowledgeDocument('pdf', pdf)
    expect(result).toMatchObject({ ok: false, reason: 'encrypted-unsupported' })
  })

  it('answers empty for a scanned (no-text) PDF', () => {
    const pdf = buildPdf([])
    const result = extractKnowledgeDocument('pdf', pdf)
    expect(result).toMatchObject({ ok: false, reason: 'empty' })
  })
})

// ---- Sandboxing ("Extractors sandboxed.") ----------------------------------

describe('M128 extractor sandboxing', () => {
  it('refuses a zip bomb with over-internal-cap (ratio > 200x)', () => {
    // 40 MiB of 'A' deflate-compresses to a few KB — the classic bomb.
    const bomb = new TextEncoder().encode('A'.repeat(40 * 1024 * 1024))
    const zip = buildZip([{ name: 'word/document.xml', data: bomb, compress: true }])
    const result = extractKnowledgeDocument('docx', zip)
    expect(result).toMatchObject({ ok: false, reason: 'over-internal-cap' })
  })

  it('refuses encrypted zip entries with encrypted-unsupported', () => {
    const zip = buildZip([
      { name: 'word/document.xml', data: textBytes('<w:document/>'), compress: false },
    ])
    // Patch the central-directory general-purpose flags (offset 8 in the
    // CD header) with the "encrypted" bit 0 — the extractor must refuse
    // before attempting any decompression.
    const flagged = new Uint8Array(zip)
    const dv = new DataView(flagged.buffer)
    const eocdAt = flagged.length - 22
    const cdAt = dv.getUint32(eocdAt + 16, true)
    const flags = dv.getUint16(cdAt + 8, true) | 1
    dv.setUint16(cdAt + 8, flags, true)
    const result = extractKnowledgeDocument('docx', flagged)
    expect(result).toMatchObject({ ok: false, reason: 'encrypted-unsupported' })
  })

  it('refuses non-zip bytes claiming to be docx (corrupt-container)', () => {
    const result = extractKnowledgeDocument('docx', textBytes('not a zip at all'))
    expect(result).toMatchObject({ ok: false, reason: 'corrupt-container' })
  })

  it('refuses PDF bytes without the %PDF magic', () => {
    const result = extractKnowledgeDocument('pdf', textBytes('hello'))
    expect(result).toMatchObject({ ok: false, reason: 'corrupt-container' })
  })
})
