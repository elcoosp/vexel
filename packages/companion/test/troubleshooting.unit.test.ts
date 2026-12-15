/**
 * M103 (milestones/M103.md) — the troubleshooting decision trees linked
 * from Doctor.
 *
 * M103.md scope line pinned here (quoted verbatim):
 *   "Troubleshooting decision trees linked from Doctor."
 *
 * ROADMAP.md §5 P3 acceptance criterion pinned here (quoted verbatim):
 *   - "Each Doctor failure links to a doc page."
 *
 * Design: one tree node per DOCTOR_CHECK_IDS entry — the same stable
 * 12-check vocabulary the doctor engine answers — each node an ordered
 * decision list (symptom → check → command → expected), a stable doc
 * anchor and localized symptom titles for the top doc locales. The
 * markdown renderer emits docs/companion/troubleshooting.md; the
 * docs-match pin at the bottom fails when the committed doc drifts from
 * the engine (the M102 platform-parity discipline).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DOCTOR_CHECK_IDS } from '../src/doctor.ts'
import {
  COMPANION_DOC_TOP_LOCALES,
  TROUBLESHOOT_TREE,
  docAnchorForCheck,
  localizedCatalogComplete,
  renderTroubleshootingMarkdown,
  troubleshootNodeForCheck,
  troubleshootingLinkForFinding,
} from '../src/troubleshooting.ts'

describe('M103 troubleshooting decision trees ("Troubleshooting decision trees linked from Doctor.")', () => {
  it('carries exactly one tree node per doctor check id, in vocabulary order', () => {
    expect(TROUBLESHOOT_TREE.map((node) => node.id)).toEqual([...DOCTOR_CHECK_IDS])
  })

  it('gives every node an ordered decision list: symptom, check, command, expected', () => {
    for (const node of TROUBLESHOOT_TREE) {
      expect(node.steps.length, node.id).toBeGreaterThanOrEqual(2)
      for (const step of node.steps) {
        expect(step.symptom.en.length, `${node.id} step symptom`).toBeGreaterThan(0)
        expect(step.command.length, `${node.id} step command`).toBeGreaterThan(0)
        expect(step.expected.length, `${node.id} step expected`).toBeGreaterThan(0)
        // Every command the tree advises is a real CLI verb or an
        // install/repair verb this repo ships — the tree never invents UX.
        expect(
          step.command.startsWith('vexel-companion') ||
            step.command.startsWith('vexel-bridge') ||
            step.command.startsWith('#'),
          `${node.id}: ${step.command}`
        ).toBe(true)
      }
    }
  })

  it('answers "Each Doctor failure links to a doc page." — every non-ok finding gets a resolvable doc link', () => {
    for (const id of DOCTOR_CHECK_IDS) {
      for (const status of ['warn', 'fail'] as const) {
        const link = troubleshootingLinkForFinding({ id, status, reason: 'probe', fix: 'none' })
        expect(link, `${id} ${status}`).toMatch(/^docs\/companion\/troubleshooting\.md#/)
        const anchor = link!.slice('docs/companion/troubleshooting.md#'.length)
        expect(docAnchorForCheck(id), `${id} anchor`).toBe(anchor)
      }
    }
    // ok findings carry no doc link — the doctor links failures, not health.
    expect(
      troubleshootingLinkForFinding({
        id: 'daemon.lock',
        status: 'ok',
        reason: 'probe',
        fix: 'none',
      })
    ).toBeNull()
  })

  it('maps every tree node to a rendered heading (self-consistent anchors)', () => {
    const doc = renderTroubleshootingMarkdown('en')
    const headings = new Set(
      doc
        .split('\n')
        .filter((line) => line.startsWith('### '))
        .map((line) => line.slice('### '.length))
    )
    for (const node of TROUBLESHOOT_TREE) {
      expect(headings.has(node.title.en), node.id).toBe(true)
    }
    for (const id of DOCTOR_CHECK_IDS) {
      const anchor = docAnchorForCheck(id)
      const title = troubleshootNodeForCheck(id)!.title.en
      expect(anchor, title).toBe(
        title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
      )
    }
  })

  it('localizes the symptom titles for the top doc locales with complete catalogs', () => {
    expect(COMPANION_DOC_TOP_LOCALES).toContain('en')
    expect(COMPANION_DOC_TOP_LOCALES.length).toBeGreaterThanOrEqual(5)
    for (const locale of COMPANION_DOC_TOP_LOCALES) {
      const verdict = localizedCatalogComplete(locale)
      expect(verdict.complete, `${locale}: ${verdict.missing.join(', ')}`).toBe(true)
      const doc = renderTroubleshootingMarkdown(locale)
      expect(doc).toContain('# Companion troubleshooting')
      expect(doc).not.toContain('undefined')
    }
    // The localized docs ship as files; en is the pinned primary.
    for (const locale of COMPANION_DOC_TOP_LOCALES) {
      const file = path.resolve(
        import.meta.dirname,
        `../../../docs/companion/troubleshooting${locale === 'en' ? '' : '-' + locale}.md`
      )
      expect(fs.existsSync(file), file).toBe(true)
    }
  })

  it('pins the committed docs/companion/troubleshooting.md against the engine (docs-match-code)', () => {
    const docsPath = path.resolve(import.meta.dirname, '../../../docs/companion/troubleshooting.md')
    const docs = fs.readFileSync(docsPath, 'utf8')
    expect(docs).toBe(renderTroubleshootingMarkdown('en'))
  })
})
