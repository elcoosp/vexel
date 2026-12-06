/**
 * @vexel/ui — M29 design tokens and theme engine.
 *
 * `palette.ts` is the single source of the semantic color roles;
 * `tokens-gen.ts` generates `tokens.css` and the docs swatch page from it
 * (bytes pinned by tests); `theme.ts` is the pure WCAG math + resolution
 * policy; `apply.ts` is the DOM controller (adoptedStyleSheets, one parse,
 * `data-vexel-theme` on the document element, live refresh without reload).
 */
export {
  THEMES,
  CONTRAST_PAIRS,
  LIGHT,
  DARK,
  HIGH_CONTRAST,
  paletteFor,
  type VexelTheme,
  type ColorPalette,
  type ContrastPair,
} from './palette.ts'
export {
  parseColor,
  relativeLuminance,
  contrastRatio,
  estimatePageLuminance,
  resolveTheme,
  type Rgb,
  type ThemePreference,
  type ResolvedTheme,
  type ResolveThemeInput,
} from './theme.ts'
export { generateTokensCss, generateTokensDoc } from './tokens-gen.ts'
export {
  initPageTheme,
  adoptVexelTheme,
  type ThemeEngine,
  type ThemeEngineDeps,
  type ThemeMediaQuery,
} from './apply.ts'
