/**
 * Lazy registration of the M30 toast primitives (vx-toast + vx-toast-host).
 *
 * `@vexel/ui` declares `sideEffects: false`, so importing a primitive for its
 * custom-element registration alone is tree-shaken out of production bundles
 * (type-only imports never carry it either). notify.ts lives on the boot path
 * and the M11 boot budget has no room for the toast family, so the first
 * notification dynamically imports this module; `defineVxElement` keeps the
 * class a live value and registers the tag (idempotent).
 */
import { defineVxElement, VxToastHostElement } from '@vexel/ui'

defineVxElement('vx-toast-host', VxToastHostElement)
