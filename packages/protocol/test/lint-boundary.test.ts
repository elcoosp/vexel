import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * M2 acceptance criterion (milestones/M2.md):
 *   "No chrome.runtime.sendMessage remains outside protocol/client.ts (lint test)."
 */
const REPO = path.join(import.meta.dirname, '..', '..', '..')
const EXT_SRC = path.join(REPO, 'packages', 'extension', 'src')
const PROTOCOL_SRC = path.join(REPO, 'packages', 'protocol', 'src')

function listSourceFiles(dir: string): string[] {
  const out: string[] = []
  const walk = (d: string): void => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.isFile() && ent.name.endsWith('.ts')) out.push(full)
    }
  }
  walk(dir)
  return out
}

describe('M2 wire discipline — single transport entry point', () => {
  it('only protocol/client.ts touches chrome.runtime.sendMessage', () => {
    const violations: string[] = []
    for (const file of [...listSourceFiles(EXT_SRC), ...listSourceFiles(PROTOCOL_SRC)]) {
      const src = fs.readFileSync(file, 'utf8')
      // M37 carve-out, documented: `chrome.tabs.sendMessage` is the
      // background→tab PUSH wire (chrome.commands → active tab), a distinct
      // transport from the content→background rpc entry point this guard
      // protects — it is stripped before the generic call-shape scan.
      const scanned = src
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/chrome\.tabs\.sendMessage\s*\(/g, 'tabsDelivered(')
      if (src.includes('chrome.runtime.sendMessage') || /sendMessage\s*\(/.test(scanned)) {
        const rel = path.relative(REPO, file)
        if (!rel.endsWith(path.join('protocol', 'src', 'client.ts'))) {
          violations.push(rel)
        }
      }
    }
    expect(violations).toEqual([])
  })

  it('the background switch was replaced by the typed router', () => {
    const background = fs.readFileSync(
      path.join(REPO, 'packages', 'extension', 'src', 'background.ts'),
      'utf8'
    )
    expect(background).toContain('createMessageRouter')
    expect(background).not.toContain("message.type === 'FETCH_SKILLS'")
  })
})
