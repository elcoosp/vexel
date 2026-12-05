/**
 * M6 (milestones/M6.md) — the Vexel feature registry.
 *
 *   "Model every capability (paste, palette, repair, save, virtualization,
 *   export, preview) as a registered feature with `init(ctx)`/`dispose()`,
 *   dependency declarations and a local kill switch, replacing the ad-hoc
 *   boot sequence in `content.ts`."
 *
 * This array is the ONLY place that knows which capabilities Vexel runs on a
 * page; `content.ts` builds the FeatureContext and boots the host over it,
 * so content.ts contains no feature-specific logic (M6 acceptance
 * criterion 3). Every entry converts an existing init:
 * - `recents` promotes the hidden `initRecentFilesCache()` call (previously
 *   fired inside both palette and code-save) to a registered capability the
 *   other two declare as a dependency — the M6 risk mitigation "coupling
 *   surfaced as declared deps".
 * - `repair` and `virtualization` keep their pre-existing dedicated switches
 *   (`repair.enabled`, `virtualization.enabled`) as the kill-switch path —
 *   one source of truth, no duplicated boolean.
 * - `preview` was previously booted as a hidden call inside dom-booster;
 *   promoting it makes its kill switch and its dispose (leak harness)
 *   explicit.
 */
import type { FeatureContext, FeatureDefinition } from './host.ts'
import { initPasteInterception } from './file-upload.ts'
import { initCommandPalette } from './palette.ts'
import { initCodeRepair } from './code-repair.ts'
import { initCodeSave } from './code-save.ts'
import { initDomBooster } from './dom-booster.ts'
import { initThreadTools } from './thread-tools.ts'
import { initInstantThreadCache } from './instant-preview.ts'
import { initOnboarding } from './onboarding.ts'
import { initRecentFilesCache } from './palette-files.ts'

/**
 * M7 (milestones/M7.md): "Add AI-Mode detection (`udm=50`, `atvm`, structural
 * probe) used by feature `when` predicates; non-AI-Mode Google pages stay
 * untouched." The page-modifying capabilities gate on the adapter's detect();
 * paste/virtualization/recents stay generic (they are inert without a
 * composer, turns or site anchors).
 */
const aiModeOnly = (ctx: FeatureContext): boolean => ctx.adapter?.detect() ?? true

export const VEXEL_FEATURES: readonly FeatureDefinition[] = [
  {
    id: 'recents',
    init: () => {
      void initRecentFilesCache()
    },
  },
  {
    id: 'paste',
    init: (ctx) => initPasteInterception(ctx.ui.showToast),
  },
  {
    id: 'virtualization',
    killSwitchPath: 'virtualization.enabled',
    init: () => initDomBooster(),
  },
  {
    when: aiModeOnly,
    id: 'palette',
    deps: ['recents'],
    init: (ctx) => initCommandPalette(ctx.ui.showToast),
  },
  {
    when: aiModeOnly,
    id: 'export',
    init: () => initThreadTools() ?? undefined,
  },
  {
    when: aiModeOnly,
    id: 'repair',
    killSwitchPath: 'repair.enabled',
    init: (ctx) => initCodeRepair(ctx.ui.showToast),
  },
  {
    when: aiModeOnly,
    id: 'code-save',
    deps: ['recents'],
    init: (ctx) => initCodeSave(ctx.ui.showToast),
  },
  {
    when: aiModeOnly,
    id: 'preview',
    init: () => initInstantThreadCache(),
  },
  {
    when: aiModeOnly,
    id: 'onboarding',
    init: (ctx) => initOnboarding(ctx.ui.showToast) ?? undefined,
  },
]
