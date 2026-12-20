/**
 * M35 (milestones/M35.md) — the preview + multi-attach effect runners.
 *
 * "Preview pane showing first lines, size, token estimate and secret-scan
 *  result before insert." / "Multi-select with space/shift; attach as one
 *  pack or separate files." Every attach flows through the M18 outbound
 *  gate (outbound-guard.ts) and the single Inserter; successful attaches
 *  surface as composer chips via the deps.onAttach seam.
 */
import { scanSecrets } from '@vexel/core'
import { BT1, BT3 } from '../palette-ui.ts'
import type { PaletteMachine } from './machine.ts'
import type { Inserter } from './inserter.ts'
import type { ContentSource } from './providers.ts'
import type { NotifyFn } from '../notify.ts'
import { guardOutboundDocument } from './outbound-guard.ts'

export interface AttachRunnerDeps {
  machine: PaletteMachine
  content: ContentSource
  inserter: Inserter
  notify: NotifyFn
  onAttach?: (chip: {
    kind: 'file' | 'skill' | 'pack'
    label: string
    relPath?: string
    /** M100: the workspace files behind the chip — the live version cache seeds from these. */
    files?: ReadonlyArray<{ relPath: string; content: string }>
  }) => void
}

type ReadEntry = { name: string; relPath: string; isDir: boolean }

export function createAttachRunner(deps: AttachRunnerDeps) {
  const { machine, content, inserter, notify } = deps
  const dispatch = machine.dispatch.bind(machine)

  /** Preview: read the selected file and show first lines + scan verdict. */
  function previewFile(relPath: string): void {
    const req = content.read(relPath)
    void req.result.then((res) => {
      if (!content.isCurrent(res.epoch)) return
      const read = res.result
      // The local pre-scan only FEEDS the preview; the bridge's masked
      // report still owns the attach decision at attach time (M18).
      const scan = read.ok ? scanSecrets(read.content) : { findings: [] }
      dispatch({
        type: 'previewFileLoad',
        relPath,
        content: read.ok ? read.content : '',
        findings: [...(scan.findings ?? [])],
      })
    })
  }

  /** Multi-select attach: separate files, or ONE concatenated pack. */
  async function attachFiles(
    entries: ReadEntry[],
    pack: boolean,
    charsToStrip: number
  ): Promise<void> {
    const reads = await Promise.all(
      entries.map(async (entry) => {
        const req = content.read(entry.relPath)
        const res = await req.result
        if (!content.isCurrent(res.epoch) || !res.result.ok) return null
        const guarded = await guardOutboundDocument(notify, entry.relPath, res.result.content, {
          fromBridge: res.result.fromBridge,
          report: res.result.report,
        })
        if (guarded === null) return null
        return { entry, content: guarded }
      })
    )
    const ok = reads.filter((r) => r !== null)
    if (ok.length === 0) return
    if (pack) {
      const body = ok
        .map(
          (r) =>
            '### File: ' +
            BT1 +
            r.entry.relPath +
            BT1 +
            '\n\n' +
            BT3 +
            '\n' +
            r.content +
            '\n' +
            BT3
        )
        .join('\n\n')
      const label = 'context-pack.md (' + String(ok.length) + ' files)'
      deps.onAttach?.({
        kind: 'pack',
        label,
        relPath: label,
        files: ok.map((r) => ({ relPath: r.entry.relPath, content: r.content })),
      })
      inserter.attach(body, label, charsToStrip)
      return
    }
    for (const r of ok) {
      const wrapped =
        '### File: ' + BT1 + r.entry.relPath + BT1 + '\n\n' + BT3 + '\n' + r.content + '\n' + BT3
      deps.onAttach?.({
        kind: 'file',
        label: r.entry.name,
        relPath: r.entry.relPath,
        files: [{ relPath: r.entry.relPath, content: r.content }],
      })
      inserter.attach(wrapped, r.entry.name + '.txt', charsToStrip)
    }
  }

  return { previewFile, attachFiles }
}
