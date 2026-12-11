/**
 * @vexel/testkit docs-platform — the M175 documentation platform seam.
 *
 * Versioned static site + generated API references + the 50-recipe
 * cookbook + search + localization pipeline. See ADR 0058 for the
 * zero-dependency site decision.
 */
export { buildCoreSiteInput } from './compose.ts'
export { cookbookToMarkdown, runCookbook, COOKBOOK_CATEGORIES } from './cookbook.ts'
export type {
  CookbookRecipe,
  CookbookCategory,
  CookbookReport,
  CookbookResult,
} from './cookbook.ts'
export { buildSearchIndex, searchIndex, tokenize } from './search.ts'
export type { SearchDocument, SearchHit, SearchIndex } from './search.ts'
export { renderReferenceMarkdown } from './reference.ts'
export type { ReferenceEntry, ReferenceSection } from './reference.ts'
export { buildDocsSite, buildPageSpecs, renderMarkdownish, SITE_BYTE_BUDGET } from './site.ts'
export type { ArchivedVersion, DocsSiteInput, SitePage } from './site.ts'
export { catalogCompleteness, extractMsgIds, loadSiteCatalogs } from './localize.ts'
export type { CatalogVerdict, SiteCatalog } from './localize.ts'
