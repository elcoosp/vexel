/**
 * M8 — anchor-table derivation helpers.
 *
 * The fixture corpus must reproduce the site DOM the adapter anchors on,
 * WITHOUT adding any new Google literal: every attribute name / class /
 * handle used by the corpus builders is derived from the adapter's own
 * selector table (`AI_MODE_ANCHORS`, the allowlisted source of truth). If
 * the table changes, the corpus changes with it — that coupling is the
 * drift-drill's whole point.
 */
import { AI_MODE_ANCHORS as A } from '../../extension/src/adapters/google-ai-mode/index.ts'

/** First `attr="value"` pair of a selector like `[data-xid="plate"]`. */
export function attrFromSelector(selector: string): { name: string; value: string } {
  const m = /\[([A-Za-z0-9_-]+)=["']([^"']*)["']\]/.exec(selector)
  if (!m) throw new Error('no attribute selector in: ' + selector)
  return { name: m[1], value: m[2] }
}

/** First bare class of a selector like `.CKgc1d` / `.VndcI.veK2kb`. */
export function firstClassFromSelector(selector: string): string {
  const m = /\.([A-Za-z][A-Za-z0-9_-]*)/.exec(selector)
  if (!m) throw new Error('no class in: ' + selector)
  return m[1]
}

/** First `[attr="value"]` pair of a comma-separated fallback selector list. */
export function firstAttrFromSelectorList(selectorList: string): { name: string; value: string } {
  for (const part of selectorList.split(', ')) {
    try {
      return attrFromSelector(part)
    } catch {
      continue
    }
  }
  throw new Error('no attribute selector in list: ' + selectorList)
}

export const ANCHORS = {
  turn: attrFromSelector(A.turnRoot),
  turnClass: firstClassFromSelector(A.turnRootClass),
  turnFallback: firstAttrFromSelectorList(A.turnRootFallback),
  /**
   * M187 — every `[attr="value"]` pair of the turn fallback list, in
   * order: the DOM-truth selector the chaos harness counts turn roots
   * with (primary + obfuscated fallbacks, no new site literal here).
   */
  turnFallbackAttrs: A.turnRootFallback.split(', ').flatMap((part) => {
    try {
      return [attrFromSelector(part)]
    } catch {
      return []
    }
  }),
  userPromptWrapper: firstAttrFromSelectorList(A.userPromptWrapper),
  userText: firstAttrFromSelectorList(A.userText),
  answer: attrFromSelector(A.answerBody),
  followingResponse: attrFromSelector(A.followingResponse),
  completeAttr: A.completeAttr,
  codeCardContainerAttr: A.codeCardContainerAttr,
  containerIdAttr: A.containerIdAttr,
  responseChunkAttr: A.responseChunkAttr,
  attachmentsContainer: firstAttrFromSelectorList(A.attachmentsList),
  composerPlate: attrFromSelector(A.composerPlate),
  composerPlateAltClass: firstClassFromSelector(A.composerPlateAlt),
  toolbarRowClass: firstClassFromSelector(A.toolbarRow),
  toolbarChipsClass: firstClassFromSelector(A.toolbarChips),
  lastTurnFlag: attrFromSelector(A.turnLastFlag),
  lastTurn: attrFromSelector(A.turnLast),
  rhsCol: attrFromSelector(A.rhsCol),
} as const
