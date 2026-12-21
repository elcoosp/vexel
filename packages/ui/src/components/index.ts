/**
 * @vexel/ui components (M30) — the Shadow-DOM primitive library.
 *
 * Import the family you need; `sideEffects: false` keeps tree-shaking
 * honest (unused primitives never reach the content bundle). Every
 * primitive registers itself through `defineVxElement` exactly once per
 * realm. A consumer that CREATES a primitive by tag name must also call
 * `defineVxElement(tag, Class)` in that module (or import the class as a
 * live value): a type-only import carries no registration through a
 * production bundle. Styling rides the shared M29 tokens (`--vx-*`) adopted
 * by the base class; positioning rides `position.ts`.
 */
export { VxElement, defineVxElement } from './base.ts'
export type { VxPropSpec, VxProps, VxPropType } from './base.ts'
export { PLACEMENTS, oppositePlacement, computePosition, positionFloating } from './position.ts'
export type {
  Placement,
  Side,
  Alignment,
  Rect,
  Viewport,
  ComputePositionInput,
  PositionResult,
  PositionFloatingOptions,
} from './position.ts'
export { VxButtonElement } from './button.ts'
export { VxIconButtonElement } from './button.ts'
export { VxSwitchElement } from './switch.ts'
export { VxInputElement } from './input.ts'
export { VxChipElement } from './chip.ts'
export { VxMenuElement, VxMenuItemElement } from './menu.ts'
export { VxListboxElement, VxOptionElement } from './listbox.ts'
export { VxTabsElement, VxTabElement, VxTabPanelElement } from './tabs.ts'
export { VxPopoverElement } from './popover.ts'
export { VxDialogElement } from './dialog.ts'
export { VxTooltipElement } from './tooltip.ts'
export { VxToastElement, VxToastHostElement } from './toast.ts'
export type { VxButtonVariant, VxButtonSize } from './button.ts'
export type { VxToastKind } from './toast.ts'

import './button.ts'
import './switch.ts'
import './input.ts'
import './chip.ts'
import './menu.ts'
import './listbox.ts'
import './tabs.ts'
import './popover.ts'
import './dialog.ts'
import './tooltip.ts'
import './toast.ts'
