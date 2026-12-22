/**
 * M30 (milestones/M30.md) task 1 — "Base `VxElement` with reactive props,
 * event typing and `adoptedStyleSheets`."
 *
 * `VxElement` is the shared base for every `@vexel/ui` primitive:
 *
 * - **Reactive props** — a subclass declares `static vxProps`; the base
 *   derives `observedAttributes`, coerces attribute strings to the declared
 *   type (string / number / boolean), reflects property writes back to
 *   attributes and re-renders a connected element synchronously.
 * - **Event typing** — `emit()` dispatches composed, bubbling CustomEvents;
 *   each component declares its payload interface next to the class so the
 *   `addEventListener` call sites are type-checked.
 * - **Styling** — `vxShadow()` attaches an open shadow root, adopts the
 *   shared M29 tokens stylesheet through `adoptVexelTheme` (one parse per
 *   document; a `<style>` fallback where constructable sheets are
 *   unavailable, e.g. linkedom) and installs the component stylesheet.
 *
 * Realm-agnostic by construction: only standard custom-element v1 APIs and
 * `adoptVexelTheme`'s feature detection are used, so the same classes run in
 * Chrome/Edge/Firefox and in the happy-dom / linkedom test environments.
 */
import { adoptVexelTheme } from '../apply.ts'

export type VxPropType = 'string' | 'number' | 'boolean'

export interface VxPropSpec {
  type: VxPropType
  /** Reflect property writes back to the attribute (default false for booleans). */
  reflect?: boolean
  default?: string | number | boolean
}

export type VxProps = Record<string, VxPropSpec>

export interface VxEventSpec {
  /** Documented detail payload type name (informational, drives docs). */
  detail: string
}

/** Constructor contract for subclasses that declare reactive props. */
export interface VxElementClass {
  vxProps?: VxProps
  /** Prototype upgrade: per-instance property accessors (called once per class). */
  defineVxProps(): void
}

function coerce(type: VxPropType, raw: string | null): string | number | boolean {
  if (type === 'boolean') return raw !== null
  if (type === 'number') {
    const n = raw === null ? NaN : Number(raw)
    return Number.isFinite(n) ? n : 0
  }
  return raw ?? ''
}

/**
 * The realm's HTMLElement, or a structural fallback when the module is
 * evaluated without a DOM (node-env unit suites import feature modules
 * that reach `@vexel/ui`): classes still construct, `defineVxElement`
 * skips registration (no registry), and no instance ever upgrades there.
 */
export const VxHTMLElement: typeof HTMLElement =
  typeof HTMLElement !== 'undefined'
    ? HTMLElement
    : (class VxHTMLElementFallback {
        // No DOM APIs here — only attribute/property plumbing is reachable.
      } as unknown as typeof HTMLElement)

export abstract class VxElement extends VxHTMLElement {
  static vxProps: VxProps = {}

  #initialized = false
  #propValues = new Map<string, string | number | boolean>()
  #installedCss: string | null = null

  constructor() {
    super()
    const ctor = this.constructor as unknown as { defineVxProps?: () => void }
    ctor.defineVxProps?.()
  }

  /** Install per-instance property accessors for the declared props (idempotent). */
  static defineVxProps(): void {
    const proto = this.prototype as unknown as Record<string, unknown>
    for (const name of Object.keys(this.vxProps ?? {})) {
      if (Object.prototype.hasOwnProperty.call(proto, name)) continue
      Object.defineProperty(this.prototype, name, {
        get(this: VxElement & Record<string, unknown>) {
          return this.vxValue(name)
        },
        set(this: VxElement & Record<string, unknown>, value: unknown) {
          this.vxSetValue(name, value)
        },
        configurable: true,
        enumerable: true,
      })
    }
  }

  /** Current value of a declared prop (default when never set). */
  protected vxValue(name: string): string | number | boolean {
    const spec = (this.constructor as UnknownVxClass).vxProps[name]
    const stored = this.#propValues.get(name)
    if (stored !== undefined) return stored
    if (spec && spec.default !== undefined) return spec.default
    return spec ? (spec.type === 'boolean' ? false : spec.type === 'number' ? 0 : '') : ''
  }

  /** Write a prop, reflect to the attribute when declared and refresh. */
  protected vxSetValue(name: string, value: unknown): void {
    const spec = (this.constructor as UnknownVxClass).vxProps[name]
    if (!spec) return
    let normalized: string | number | boolean
    if (spec.type === 'boolean') normalized = Boolean(value)
    else if (spec.type === 'number') {
      const n = Number(value)
      normalized = Number.isFinite(n) ? n : 0
    } else normalized = String(value ?? '')

    const prev = this.#propValues.get(name) ?? this.vxValue(name)
    this.#propValues.set(name, normalized)
    if (spec.reflect ?? spec.type === 'boolean') {
      if (spec.type === 'boolean') {
        if (normalized) this.setAttribute(name, '')
        else this.removeAttribute(name)
      } else {
        this.setAttribute(name, String(normalized))
      }
    }
    if (normalized !== prev) this.vxChanged(name, prev, normalized)
  }

  private static observedAttributesFor(): string[] {
    return Object.keys(this.vxProps ?? {})
  }

  static get observedAttributes(): string[] {
    return this.observedAttributesFor()
  }

  attributeChangedCallback(attr: string, _old: string | null, value: string | null): void {
    const spec = (this.constructor as UnknownVxClass).vxProps[attr]
    if (!spec) return
    this.#propValues.set(attr, coerce(spec.type, value) as string | number | boolean)
    this.vxChanged(attr, undefined, this.#propValues.get(attr))
  }

  connectedCallback(): void {
    if (!this.#initialized) {
      this.#initialized = true
      // Reactive-only subclasses get an (empty) themed shadow root too, so
      // `shadowRoot` is always present once connected.
      this.vxShadow('')
      this.vxRender()
    }
    this.vxConnected()
    this.vxEnsureDescendants()
  }

  /**
   * Realm repair: real browsers fire connectedCallback for EVERY custom
   * element in an inserted subtree, but linkedom (the dom test realm) only
   * fires it for the inserted root — primitive descendants would never
   * render. After our own connect, initialize any not-yet-initialized
   * VxElement descendant (idempotent in every realm).
   */
  private vxEnsureDescendants(): void {
    if (typeof (this as unknown as { querySelectorAll?: unknown }).querySelectorAll !== 'function')
      return
    for (const el of Array.from(this.querySelectorAll('*'))) {
      if (el instanceof VxElement) el.vxEnsureConnected()
    }
  }

  /** Initialize exactly like a real connect would (see vxEnsureDescendants). */
  vxEnsureConnected(): void {
    if (this.#initialized) return
    this.#initialized = true
    this.vxShadow('')
    this.vxRender()
    this.vxConnected()
    this.vxEnsureDescendants()
  }

  disconnectedCallback(): void {
    this.vxDisconnected()
  }

  /** The shadow root created by `vxShadow` (null before the first render). */
  get vxRoot(): ShadowRoot | null {
    return this.shadowRoot
  }

  /**
   * Attach the open shadow root (idempotent — the base connect already
   * creates it), adopt the shared tokens stylesheet and install the
   * component stylesheet (once per distinct css text).
   */
  protected vxShadow(css: string): ShadowRoot {
    // AGENTS.md §B: every Vexel UI wrapper carries the marker so page
    // MutationObservers, copy walkers and export stripping ignore it.
    if (!this.hasAttribute('data-vexel-ui')) this.setAttribute('data-vexel-ui', 'true')
    const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' })
    adoptVexelTheme(root)
    if (css && css !== this.#installedCss) {
      const style = (this.ownerDocument ?? document).createElement('style')
      style.textContent = css
      root.append(style)
      this.#installedCss = css
    }
    return root
  }

  /** Dispatch a composed, bubbling CustomEvent (cancelable; public API). */
  emit(type: string, detail?: unknown, init?: { bubbles?: boolean }): boolean {
    const event = new CustomEvent(type, {
      detail,
      bubbles: init?.bubbles ?? true,
      composed: true,
      cancelable: true,
    })
    return this.dispatchEvent(event)
  }

  /** Called once before the first connect completes; build the shadow DOM here. */
  protected vxRender(): void {
    // Subclasses build their shadow DOM here.
  }

  /** A declared prop changed (attribute or property write). */
  protected vxChanged(_name: string, _prev: unknown, _next: unknown): void {
    // Subclasses sync their shadow DOM here; the default is inert.
  }

  protected vxConnected(): void {
    // Subclasses bind global listeners here.
  }

  protected vxDisconnected(): void {
    // Subclasses unbind global listeners here.
  }
}

type UnknownVxClass = typeof VxElement & { vxProps: VxProps }

/** All VxElement subclasses re-expose the static prop contract for typing. */
export type VxElementCtor = typeof VxElement & { vxProps?: VxProps; new (): VxElement }

/** Register a primitive exactly once per realm (test suites re-import). */
export function defineVxElement(tag: string, ctor: CustomElementConstructor): void {
  // `customElements` is ABSENT in some realms: undeclared in a DOM-less
  // node process (the identifier itself is unbound — a bare falsy check
  // would throw ReferenceError before the guard could help), and NULL in
  // a Chrome content-script isolated world (the registry is per-world;
  // Chromium never exposes one there). The typeof check covers all three
  // states without touching an unbound identifier — a registry-less
  // realm simply skips registration.
  if (typeof customElements === 'undefined' || customElements === null) return
  if (!customElements.get(tag)) customElements.define(tag, ctor)
}
