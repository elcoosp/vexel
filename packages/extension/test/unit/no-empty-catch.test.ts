/**
 * M5 (milestones/M5.md, PAT-04) — "0 empty `catch {}` remain (lint-enforced)"
 * and "Replace every empty `catch {}` with `log.debug` or an explicit comment
 * of intent; add a lint rule failing new empty catches."
 *
 * This repo enforces meta-lints as vitest guard tests (no-page-storage,
 * no-fr-literals, no-network-egress, storage-inventory) — so the "lint rule"
 * is this suite: a catch block must contain code or an intent comment. An
 * empty catch in any workspace source fails here, forever.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOTS = [
  path.resolve(import.meta.dirname, '../../src'),
  path.resolve(import.meta.dirname, '../../../core/src'),
  path.resolve(import.meta.dirname, '../../../protocol/src'),
  path.resolve(import.meta.dirname, '../../../bridge/src'),
]

function listSourceFiles(dir: string, acc: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) listSourceFiles(full, acc)
    else if (entry.name.endsWith('.ts')) acc.push(full)
  }
  return acc
}

/**
 * An "empty" catch is a block whose body has no statements and no comments:
 * `catch {}`, `catch {\n}`, `catch (e) {}`. A comment inside satisfies the
 * M5 rule ("an explicit comment of intent"); code obviously does.
 */
function emptyCatchOffenders(files: string[]): string[] {
  const offenders: string[] = []
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8')
    const re = /catch\s*(?:\([^)]*\))?\s*\{([^}]*)\}/g
    let match: RegExpExecArray | null
    while ((match = re.exec(text)) !== null) {
      if (match[1].trim() === '') {
        offenders.push(path.relative(path.resolve(import.meta.dirname, '../../..'), file))
        break
      }
    }
  }
  return offenders
}

describe('M5 PAT-04 — no empty catch {} anywhere in workspace source', () => {
  it('every catch block carries code or an explicit comment of intent', () => {
    const files = ROOTS.flatMap((root) => (fs.existsSync(root) ? listSourceFiles(root) : []))
    expect(files.length).toBeGreaterThan(30)
    expect(emptyCatchOffenders(files)).toEqual([])
  })
})
