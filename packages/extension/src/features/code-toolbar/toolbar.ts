import { t } from '@lingui/core/macro'
import '../../i18n'
import { attachCodeToolbarCore, type CodeToolbarDeps } from './toolbar-core.ts'

/**
 * M53 (milestones/M53.md) — the wired toolbar entry: the DOM core
 * (./toolbar-core.ts) rendered with the catalog strings. The repair
 * feature attaches through this module; benches and examples use the
 * core with label stubs (plain node cannot run the t macro).
 */
export function attachCodeToolbar(card: Element, deps: CodeToolbarDeps): void {
  attachCodeToolbarCore(card, {
    ...deps,
    labels: {
      actions: t`Code block actions`,
      copyRaw: t`Copy`,
      copyFence: t`Copy as Markdown`,
      copyPath: t`Copy with path`,
      wrap: t`Wrap lines`,
      collapse: t`Collapse`,
      lineNumbers: t`Line numbers`,
      saveSnippet: t`Save snippet`,
      runCell: t`Run cell`,
    },
  })
}

export type { CodeToolbarDeps } from './toolbar-core.ts'
