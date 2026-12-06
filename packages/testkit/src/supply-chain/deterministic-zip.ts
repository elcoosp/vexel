/**
 * M22 (milestones/M22.md) — deterministic zip writer for the store archives.
 *
 * The store zips used to be built with the `zip` CLI (`zip -rq out.zip .`),
 * which embeds wall-clock mtimes and readdir order — two builds of the same
 * tree were never byte-identical. This writer pins every byte of the archive:
 *
 * - entries are sorted byte-wise by name (never readdir order),
 * - every entry carries one fixed epoch timestamp (SOURCE_DATE_EPOCH),
 * - modes are normalized to 0644 (the executable bit never leaks in),
 * - no extra fields, no data descriptors, no archive comment,
 * - deflate level 9 via node:zlib, with a size-based store fallback that is
 *   itself deterministic.
 *
 * Byte-identity holds per zlib toolchain (Node vendors its own zlib), which
 * is exactly what the M22 acceptance criterion compares: "Two independent
 * builds are byte-identical."
 */
import { deflateRawSync } from 'node:zlib'

/** Default fixed epoch: the DOS-format minimum (1980-01-01). */
export const DEFAULT_ZIP_EPOCH = '1980-01-01T00:00:00.000Z'

export interface ZipEntrySpec {
  /** Archive path, forward slashes, never empty. */
  name: string
  data: Uint8Array
  /** POSIX mode; only 0644/0755 distinction is honored, exec bit normalized away. */
  mode?: number
}

export interface DeterministicZipOptions {
  /** Fixed timestamp for every entry. Defaults to the 1980 DOS epoch. */
  timestamp?: Date
}

interface ZipEntry {
  name: string
  data: Uint8Array
  crc: number
  method: 0 | 8
  compressed: Uint8Array
  dosTime: number
  dosDate: number
  mode: number
  offset: number
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function dosDateTime(date: Date): { dosTime: number; dosDate: number } {
  // Clamp below the DOS epoch (1980) to 1980-01-01 00:00:00.
  const y = Math.max(1980, date.getUTCFullYear())
  const mo = y === 1980 ? Math.max(1, date.getUTCMonth() + 1) : date.getUTCMonth() + 1
  const d = y === 1980 && mo === 1 ? Math.max(1, date.getUTCDate()) : date.getUTCDate()
  return {
    dosTime: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    dosDate: ((y - 1980) << 9) | (mo << 5) | d,
  }
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text)
}

const U16 = (v: number): number[] => [v & 0xff, (v >> 8) & 0xff]
const U32 = (v: number): number[] => [
  v & 0xff,
  (v >>> 8) & 0xff,
  (v >>> 16) & 0xff,
  (v >>> 24) & 0xff,
]

/**
 * Build a deterministic zip archive from the given entries.
 * Throws on duplicate or empty names (fail closed — a store zip must never
 * silently overwrite an entry).
 */
export function buildDeterministicZip(
  entries: readonly ZipEntrySpec[],
  options: DeterministicZipOptions = {}
): Uint8Array {
  const timestamp = options.timestamp ?? new Date(DEFAULT_ZIP_EPOCH)
  const { dosTime, dosDate } = dosDateTime(timestamp)

  const seen = new Set<string>()
  const prepared: ZipEntry[] = entries
    .slice()
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map((entry) => {
      if (!entry.name || entry.name.endsWith('/')) {
        throw new Error('deterministic-zip: entry name must be a non-empty file path')
      }
      if (seen.has(entry.name))
        throw new Error(`deterministic-zip: duplicate entry name ${entry.name}`)
      seen.add(entry.name)
      // Modes are normalized to 0644: the executable bit never leaks into a
      // shipped package (M22: "no executables" posture for store archives).
      const mode = 0o644
      const raw = deflateRawSync(entry.data, { level: 9 })
      const method: 0 | 8 = raw.length < entry.data.length ? 8 : 0
      return {
        name: entry.name,
        data: entry.data,
        crc: crc32(entry.data),
        method,
        compressed: method === 8 ? raw : entry.data,
        dosTime,
        dosDate,
        mode,
        offset: 0,
      }
    })

  const chunks: number[][] = []
  let total = 0
  const push = (bytes: number[]): void => {
    chunks.push(bytes)
    total += bytes.length
  }

  for (const entry of prepared) {
    entry.offset = total
    const nameBytes = utf8(entry.name)
    push([
      0x50,
      0x4b,
      0x03,
      0x04, // local file header signature
      ...U16(20), // version needed
      ...U16(0x0800), // flags: UTF-8 names
      ...U16(entry.method),
      ...U16(entry.dosTime),
      ...U16(entry.dosDate),
      ...U32(entry.crc),
      ...U32(entry.compressed.length),
      ...U32(entry.data.length),
      ...U16(nameBytes.length),
      ...U16(0), // no extra field
      ...nameBytes,
    ])
    push(Array.from(entry.compressed))
  }

  const cdStart = total
  for (const entry of prepared) {
    const nameBytes = utf8(entry.name)
    push([
      0x50,
      0x4b,
      0x01,
      0x02, // central directory header signature
      ...U16((3 << 8) | 20), // version made by: Unix, spec 2.0
      ...U16(20), // version needed
      ...U16(0x0800),
      ...U16(entry.method),
      ...U16(entry.dosTime),
      ...U16(entry.dosDate),
      ...U32(entry.crc),
      ...U32(entry.compressed.length),
      ...U32(entry.data.length),
      ...U16(nameBytes.length),
      ...U16(0), // extra len
      ...U16(0), // comment len
      ...U16(0), // disk number start
      ...U16(0), // internal attributes
      ...U32((entry.mode & 0xffff) << 16), // external attrs: unix mode
      ...U32(entry.offset),
      ...nameBytes,
    ])
  }
  const cdSize = total - cdStart

  push([
    0x50,
    0x4b,
    0x05,
    0x06, // EOCD signature
    ...U16(0),
    ...U16(0),
    ...U16(prepared.length),
    ...U16(prepared.length),
    ...U32(cdSize),
    ...U32(cdStart),
    ...U16(0), // comment len
  ])

  const out = new Uint8Array(total)
  let cursor = 0
  for (const chunk of chunks) {
    out.set(chunk, cursor)
    cursor += chunk.length
  }
  return out
}

export interface ZipEntryInfo {
  name: string
  crc32: number
  compressedSize: number
  uncompressedSize: number
  method: number
  dosTime: number
  dosDate: number
  mode: number
}

/**
 * Minimal central-directory reader used by the reproducibility gate and the
 * tests to assert what actually landed in the archive (sorted order, fixed
 * timestamps, no exec bit) without depending on the `unzip` binary.
 */
export function readZipCentralDirectory(zip: Uint8Array): ZipEntryInfo[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength)
  // Locate the EOCD record scanning backwards (archive comment is empty, but
  // stay robust anyway).
  let eocd = -1
  for (let i = zip.length - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('deterministic-zip: no EOCD record found')
  const entryCount = view.getUint16(eocd + 10, true)
  let cursor = view.getUint32(eocd + 16, true)
  const entries: ZipEntryInfo[] = []
  const decoder = new TextDecoder()
  for (let i = 0; i < entryCount; i++) {
    if (view.getUint32(cursor, true) !== 0x02014b50) {
      throw new Error('deterministic-zip: malformed central directory')
    }
    const method = view.getUint16(cursor + 10, true)
    const dosTime = view.getUint16(cursor + 12, true)
    const dosDate = view.getUint16(cursor + 14, true)
    const crc = view.getUint32(cursor + 16, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    const mode = view.getUint32(cursor + 38, true) >>> 16
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const name = decoder.decode(zip.subarray(cursor + 46, cursor + 46 + nameLen))
    entries.push({
      name,
      crc32: crc,
      compressedSize,
      uncompressedSize,
      method,
      dosTime,
      dosDate,
      mode,
    })
    cursor += 46 + nameLen + extraLen + commentLen
  }
  return entries
}
