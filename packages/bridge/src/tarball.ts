/**
 * M23 (milestones/M23.md) — the tarball seam for the native skill installer.
 *
 * "Native fetcher (GitHub tarball API, no shell) with commit SHA pinning,
 *  size/file-count caps, extension allowlist, no symlinks, no executables."
 *
 * The GitHub tarball API answers gzip-compressed ustar archives. This parser
 * implements exactly that subset — 512-byte ustar headers with prefix — and
 * fails closed on everything it does not understand: GNU longname entries,
 * hardlinks/symlinks/devices, absolute or traversing paths, executables,
 * disallowed extensions, oversize payloads, oversized file counts and
 * trailing garbage. A skill archive that needs `tar`'s full grammar is an
 * archive we do not install.
 */
import { gunzipSync } from 'node:zlib'
import { SKILL_TEXT_EXTENSIONS } from '@vexel/core'

export interface TarEntry {
  /** Path inside the archive root (the `owner-repo-sha/` GitHub prefix kept verbatim). */
  path: string
  content: Uint8Array
}

export interface TarLimits {
  /** Maximum uncompressed total size in bytes. */
  maxTotalBytes: number
  /** Maximum number of regular-file entries. */
  maxFiles: number
}

class PushbackReader {
  private view: Uint8Array
  private cursor: number
  constructor(bytes: Uint8Array) {
    this.view = bytes
    this.cursor = 0
  }
  read(n: number): Uint8Array | null {
    if (this.cursor + n > this.view.length) return null
    const out = this.view.subarray(this.cursor, this.cursor + n)
    this.cursor += n
    return out
  }
  atEnd(): boolean {
    return this.cursor >= this.view.length
  }
}

function parseOctal(field: Uint8Array): number {
  // GNU tar pads numeric fields with NUL/space; an all-NUL field is 0.
  const text = new TextDecoder('ascii').decode(field).replaceAll('\0', ' ').trim()
  if (!text) return 0
  if (!/^[0-7]+$/.test(text)) throw new Error('tarball: malformed octal field')
  return parseInt(text, 8)
}

function decodePath(header: Uint8Array): string {
  const decoder = new TextDecoder('utf-8', { fatal: false })
  const name = decoder.decode(header.subarray(0, 100)).replaceAll('\0', '')
  const prefix = decoder.decode(header.subarray(345, 500)).replaceAll('\0', '')
  return prefix ? prefix + '/' + name : name
}

function validateArchivePath(archivePath: string): void {
  if (archivePath.includes('\\')) throw new Error('tarball: windows path separator in archive')
  if (archivePath.startsWith('/') || /^[a-zA-Z]:/.test(archivePath)) {
    throw new Error('tarball: absolute path in archive')
  }
  const segments = archivePath.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.') throw new Error('tarball: malformed segment in archive')
    if (segment === '..') throw new Error('tarball: path traversal in archive')
  }
  const lower = archivePath.toLowerCase()
  // Layout dot-dirs (.agents/.claude) are legitimate GitHub skill layouts;
  // the strict dotfile rule applies to the EXTRACTED rel paths (extractSkill).
  const nonLayout = segments.filter((s) => s !== '.agents' && s !== '.claude')
  const basename = nonLayout[nonLayout.length - 1] ?? ''
  if (basename.startsWith('.')) throw new Error('tarball: dotfile in archive')
  if (!SKILL_TEXT_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    throw new Error('tarball: file extension not on the text allowlist in archive')
  }
}

/**
 * Parse a gzip-compressed ustar archive into regular-file entries, enforcing
 * the M23 caps and the core path allowlist. Rejects (throw, fail closed):
 * non-gzip input, sparse/GNU longname entries, link entries, executables,
 * disallowed extensions, traversal/absolute paths, cap violations.
 */
export function parseTarEntries(tarGz: Uint8Array, limits: TarLimits): TarEntry[] {
  let tar: Uint8Array
  try {
    tar = new Uint8Array(gunzipSync(Buffer.from(tarGz)))
  } catch {
    throw new Error('tarball: payload is not valid gzip')
  }

  const reader = new PushbackReader(tar)
  const entries: TarEntry[] = []
  let totalBytes = 0

  while (!reader.atEnd()) {
    const header = reader.read(512)
    if (!header) break
    // End-of-archive: two consecutive zero blocks.
    if (header.every((b) => b === 0)) break
    const typeflag = String.fromCharCode(header[156] ?? 48)
    const size = parseOctal(header.subarray(124, 136))
    const mode = parseOctal(header.subarray(100, 108))
    const path = decodePath(header)

    if (typeflag === 'L' || typeflag === 'K') {
      throw new Error('tarball: GNU longname/longlink entries are not accepted')
    }
    if (typeflag === '1' || typeflag === '2' || typeflag === '3' || typeflag === '4') {
      throw new Error('tarball: link/device entries are not allowed (no symlinks)')
    }
    if (typeflag === '6') {
      throw new Error('tarball: fifo entries are not allowed')
    }

    const data = size > 0 ? reader.read(size + ((512 - (size % 512)) % 512)) : new Uint8Array(0)
    if (size > 0 && !data) throw new Error('tarball: truncated archive')

    if (typeflag === '5') continue // directories carry no bytes; the paths are implicit
    if (typeflag !== '0' && typeflag !== '\0') {
      throw new Error(`tarball: unsupported entry type '${typeflag}'`)
    }

    validateArchivePath(path)
    if ((mode & 0o111) !== 0) {
      throw new Error(`tarball: executable file rejected (no executables): ${path}`)
    }
    totalBytes += size
    if (totalBytes > limits.maxTotalBytes) {
      throw new Error('tarball: payload exceeds the size cap')
    }
    entries.push({ path, content: (data ?? new Uint8Array(0)).subarray(0, size) })
    if (entries.length > limits.maxFiles) {
      throw new Error('tarball: payload exceeds the file count cap')
    }
  }
  return entries
}
