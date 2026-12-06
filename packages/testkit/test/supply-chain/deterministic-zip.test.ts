/**
 * M22 (milestones/M22.md) — the deterministic store-zip writer.
 *
 * Acceptance criterion pinned (quoted from the milestone):
 * - "Two independent builds are byte-identical."
 * Scope: "Reproducible build script (fixed timestamps, sorted zip entries)
 *  verified twice in CI."
 *
 * The store zips used to be built with the `zip` CLI, which embeds wall-clock
 * mtimes and readdir order — every run produced different bytes. The writer
 * here fixes both inputs (fixed epoch, byte-wise sorted entries, normalized
 * modes, no extra fields) so the same file tree compresses to the same bytes.
 */
import { describe, expect, it } from 'vitest'
import {
  buildDeterministicZip,
  readZipCentralDirectory,
} from '../../src/supply-chain/deterministic-zip.ts'

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

describe('M22 — buildDeterministicZip', () => {
  it('two builds of the same tree are byte-identical (AC)', () => {
    const entries = [
      { name: 'manifest.json', data: bytes('{"name":"vexel"}'), mode: 0o644 },
      { name: 'background.js', data: bytes('console.log(1)'), mode: 0o644 },
      { name: 'icons/icon-128.png', data: bytes('\x89PNG fake'), mode: 0o644 },
    ]
    const a = buildDeterministicZip(entries)
    const b = buildDeterministicZip(entries)
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
  })

  it('entry order in the input does not change the bytes (sorted entries)', () => {
    const make = (names: string[]) => names.map((n) => ({ name: n, data: bytes(n) }))
    const a = buildDeterministicZip(make(['b.js', 'a.js', 'c/deep.js']))
    const b = buildDeterministicZip(make(['c/deep.js', 'a.js', 'b.js']))
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
    const names = readZipCentralDirectory(a).map((e) => e.name)
    expect(names).toEqual(['a.js', 'b.js', 'c/deep.js'])
  })

  it('every entry carries the fixed epoch timestamp (fixed timestamps)', () => {
    const zip = buildDeterministicZip([{ name: 'manifest.json', data: bytes('{}') }])
    for (const entry of readZipCentralDirectory(zip)) {
      expect(entry.dosDate).toBe((1980 - 1980) * 512 + 1 * 32 + 1) // 1980-01-01
      expect(entry.dosTime).toBe(0)
    }
  })

  it('an explicit SOURCE_DATE_EPOCH timestamp still produces stable bytes', () => {
    const entries = [{ name: 'x.js', data: bytes('export {}') }]
    const a = buildDeterministicZip(entries, { timestamp: new Date('2027-03-04T05:06:07Z') })
    const b = buildDeterministicZip(entries, { timestamp: new Date('2027-03-04T05:06:07Z') })
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true)
    expect(readZipCentralDirectory(a)[0]?.dosDate).toBe((2027 - 1980) * 512 + 3 * 32 + 4)
  })

  it('round-trips file contents through the central directory (real CRC check)', () => {
    const zip = buildDeterministicZip([
      { name: 'manifest.json', data: bytes('{"manifest_version":3}') },
      { name: 'deep/nested/file.css', data: bytes('body { color: hotpink }') },
    ])
    const entries = readZipCentralDirectory(zip)
    expect(entries.map((e) => e.name)).toEqual(['deep/nested/file.css', 'manifest.json'])
    expect(entries[0]!.crc32).toBe(0xf505632c) // precomputed crc32('body { color: hotpink }')
  })

  it('deflate compression is real and deterministic for compressible input', () => {
    const payload = 'vexel\n'.repeat(4096)
    const zip = buildDeterministicZip([{ name: 'content.js', data: bytes(payload) }])
    const entry = readZipCentralDirectory(zip)[0]!
    expect(entry.compressedSize).toBeLessThan(entry.uncompressedSize)
    const zip2 = buildDeterministicZip([{ name: 'content.js', data: bytes(payload) }])
    expect(Buffer.from(zip).equals(Buffer.from(zip2))).toBe(true)
  })

  it('normalizes modes: the executable bit never leaks into the archive', () => {
    const zip = buildDeterministicZip([{ name: 'run.sh', data: bytes('echo hi'), mode: 0o755 }])
    expect(readZipCentralDirectory(zip)[0]!.mode & 0o111).toBe(0)
    expect(readZipCentralDirectory(zip)[0]!.mode & 0o777).toBe(0o644)
  })

  it('rejects duplicate names and empty names (fail closed)', () => {
    expect(() =>
      buildDeterministicZip([
        { name: 'a.js', data: bytes('1') },
        { name: 'a.js', data: bytes('2') },
      ])
    ).toThrow(/duplicate/i)
    expect(() => buildDeterministicZip([{ name: '', data: bytes('1') }])).toThrow()
  })
})
