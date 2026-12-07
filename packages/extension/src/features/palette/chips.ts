/**
 * M35 (milestones/M35.md) — the attached-context chip ledger.
 *
 * "Inline chips in composer showing attached context with remove button
 *  (composer-safe)." Pure module keyed by the composer element (WeakMap —
 * PRIV-02: nothing leaves the extension origin); the bar renders OUTSIDE
 * the editable region (palette/chips-view.ts) because Google's composer
 * fights inline DOM (M35 risk note).
 */
export type ChipKind = 'file' | 'skill' | 'pack'

export interface ChipInput {
  kind: ChipKind
  label: string
  relPath?: string
}

export interface PaletteChip extends ChipInput {
  id: string
}

const CHIP_CAP = 20

export interface ChipLedger {
  add(composer: HTMLElement, input: ChipInput): PaletteChip
  remove(composer: HTMLElement, id: string): boolean
  list(composer: HTMLElement): PaletteChip[]
  clear(composer: HTMLElement): void
}

export function createChipLedger(): ChipLedger {
  const byComposer = new WeakMap<HTMLElement, PaletteChip[]>()
  let seq = 0
  return {
    add(composer: HTMLElement, input: ChipInput): PaletteChip {
      const list = byComposer.get(composer) ?? []
      if (input.relPath) {
        const existing = list.find((c) => c.relPath === input.relPath)
        if (existing) return existing
      }
      const chip: PaletteChip = { ...input, id: 'chip-' + String(++seq) }
      byComposer.set(composer, [...list, chip].slice(-CHIP_CAP))
      return chip
    },
    remove(composer: HTMLElement, id: string): boolean {
      const list = byComposer.get(composer) ?? []
      const next = list.filter((c) => c.id !== id)
      if (next.length === list.length) return false
      byComposer.set(composer, next)
      return true
    },
    list(composer: HTMLElement): PaletteChip[] {
      return [...(byComposer.get(composer) ?? [])]
    },
    clear(composer: HTMLElement): void {
      byComposer.delete(composer)
    },
  }
}
