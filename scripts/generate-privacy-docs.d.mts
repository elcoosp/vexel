/**
 * Type surface for scripts/generate-privacy-docs.mjs — the REAL M20
 * renderer seam (the single source of truth the M20 docs-match tests
 * pin). The M190 privacy-review harness re-uses those exact functions
 * instead of mirroring them; this declaration is the only contract the
 * consumers need.
 */
export interface PrivacyInventory {
  format: string
  chromeStorage?: {
    local?: Array<Record<string, unknown>>
    session?: Array<Record<string, unknown>>
  }
  indexedDb?: Array<Record<string, unknown>>
  inMemoryOnly?: Array<Record<string, unknown>>
  egress?: Array<{ target?: string; when?: string }>
  forgetEverything?: { control?: string; wipes?: string; guarantee?: string }
}

/** Parse + minimal shape check so a malformed inventory fails loudly. */
export function loadInventory(yamlText: string): PrivacyInventory

/** The PRIVACY.md generated region (exact bytes between the markers). */
export function renderPrivacyMd(inv: PrivacyInventory): string

/** The store-listing.yml generated privacy block (exact bytes). */
export function renderStorePrivacy(inv: PrivacyInventory): string
