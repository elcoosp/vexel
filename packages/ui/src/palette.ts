/**
 * M29 (milestones/M29.md) — the semantic color palette, single source for
 * the generated `tokens.css` and the docs swatch page.
 *
 * "Define token set (color roles, spacing, radius, elevation, type scale,
 * motion durations) in `packages/ui/tokens.css` with semantic names
 * (`--vx-surface`, `--vx-on-surface`, `--vx-accent`)."
 *
 * The color roles replace PAT-08's duplicated hex literals (the legacy
 * `ui-tokens.ts` constants fed the last 19 surface styles until the M29
 * migration replaced them with these generated variables — the file is
 * deleted and its M196 deprecation record resolved). Light values are the
 * shipped Google-light shades from ui-tokens.ts so the migration is
 * mechanical; dark and high-contrast are new. Every pair in CONTRAST_PAIRS
 * is asserted against the quality bar ("≥ 4.5:1 text, ≥ 3:1 UI") by
 * test/contrast.test.ts — the CSS, the docs page and the test can never
 * disagree.
 *
 * Deliberately NOT asserted as UI pairs: `border` / `borderSubtle` /
 * `accentBorder` / `successBorder` — those are decorative separators
 * (WCAG 1.4.11 covers meaningful component boundaries, not dividers);
 * boundary states (focus, selection) use `accentBorderStrong`, which is
 * asserted. `accentTint` joins them: it paints textless highlight washes
 * (the palette-ui row highlight — no foreground is ever set on it).
 */

/** The three planned themes (M29: light, dark, high-contrast). */
export const THEMES = ['light', 'dark', 'high-contrast'] as const
export type VexelTheme = (typeof THEMES)[number]

/** Semantic color roles — the CSS custom properties are `--vx-<kebab-name>`. */
export interface ColorPalette {
  accent: string
  accentHover: string
  accentText: string
  accentSoft: string
  accentTint: string
  accentBorder: string
  accentBorderStrong: string
  surface: string
  surfaceSolid: string
  surfaceSubtle: string
  surfaceHeader: string
  surfaceHover: string
  border: string
  borderSubtle: string
  onSurface: string
  onSurfaceSecondary: string
  onSurfaceMuted: string
  onSurfaceSubtle: string
  success: string
  successSoft: string
  successBorder: string
  danger: string
  dangerSoft: string
}

export const LIGHT: ColorPalette = {
  accent: '#1a73e8',
  accentHover: '#1557b0',
  accentText: '#1967d2',
  accentSoft: '#e8f0fe',
  accentTint: '#f0f6ff',
  accentBorder: '#c6dafc',
  accentBorderStrong: '#4285f4',
  surface: '#ffffff',
  surfaceSolid: '#ffffff',
  surfaceSubtle: '#f8f9fa',
  surfaceHeader: '#fafbfc',
  surfaceHover: '#f1f3f4',
  border: '#dadce0',
  borderSubtle: '#eceff1',
  onSurface: '#1f1f1f',
  onSurfaceSecondary: '#3c4043',
  onSurfaceMuted: '#5f6368',
  onSurfaceSubtle: '#80868b',
  success: '#137333',
  successSoft: '#e6f4ea',
  successBorder: '#ceead6',
  danger: '#c5221f',
  dangerSoft: '#fce8e6',
}

export const DARK: ColorPalette = {
  accent: '#8ab4f8',
  accentHover: '#aecbfa',
  accentText: '#a8c7fa',
  accentSoft: '#1e2f47',
  accentTint: '#1c2b42',
  accentBorder: '#3c5a80',
  accentBorderStrong: '#a8c7fa',
  surface: '#202124',
  surfaceSolid: '#202124',
  surfaceSubtle: '#292a2d',
  surfaceHeader: '#202124',
  surfaceHover: '#303134',
  border: '#3c4043',
  borderSubtle: '#292a2d',
  onSurface: '#e8eaed',
  onSurfaceSecondary: '#bdc1c6',
  onSurfaceMuted: '#9aa0a6',
  onSurfaceSubtle: '#80868b',
  success: '#81c995',
  successSoft: '#1e3328',
  successBorder: '#2d4a3a',
  danger: '#f28b82',
  dangerSoft: '#3c2622',
}

export const HIGH_CONTRAST: ColorPalette = {
  accent: '#0b57d0',
  accentHover: '#0842a0',
  accentText: '#0842a0',
  accentSoft: '#dce7fb',
  accentTint: '#e3edfc',
  accentBorder: '#444746',
  accentBorderStrong: '#444746',
  surface: '#ffffff',
  surfaceSolid: '#ffffff',
  surfaceSubtle: '#f2f2f2',
  surfaceHeader: '#ffffff',
  surfaceHover: '#f2f2f2',
  border: '#444746',
  borderSubtle: '#444746',
  onSurface: '#000000',
  onSurfaceSecondary: '#1f1f1f',
  onSurfaceMuted: '#3c4043',
  onSurfaceSubtle: '#3c4043',
  success: '#005b33',
  successSoft: '#e8f0ea',
  successBorder: '#005b33',
  danger: '#a50e0e',
  dangerSoft: '#fbeae9',
}

/** A contrast obligation: `foreground` painted on `background` needs `min`. */
export interface ContrastPair {
  foreground: keyof ColorPalette
  background: keyof ColorPalette
  min: number
  /** Text roles need 4.5:1 (WCAG 1.4.3); UI roles need 3:1 (WCAG 1.4.11). */
  kind: 'text' | 'ui'
}

const TEXT = 4.5
const UI = 3

const textPairs: ContrastPair[] = [
  { foreground: 'onSurface', background: 'surface', min: TEXT, kind: 'text' },
  { foreground: 'onSurface', background: 'surfaceSubtle', min: TEXT, kind: 'text' },
  { foreground: 'onSurface', background: 'surfaceHover', min: TEXT, kind: 'text' },
  { foreground: 'onSurface', background: 'surfaceHeader', min: TEXT, kind: 'text' },
  { foreground: 'onSurface', background: 'accentSoft', min: TEXT, kind: 'text' },
  { foreground: 'onSurfaceSecondary', background: 'surface', min: TEXT, kind: 'text' },
  { foreground: 'onSurfaceSecondary', background: 'surfaceSubtle', min: TEXT, kind: 'text' },
  { foreground: 'onSurfaceSecondary', background: 'surfaceHover', min: TEXT, kind: 'text' },
  { foreground: 'onSurfaceMuted', background: 'surface', min: TEXT, kind: 'text' },
  { foreground: 'onSurfaceMuted', background: 'surfaceSubtle', min: TEXT, kind: 'text' },
  { foreground: 'onSurfaceMuted', background: 'surfaceHover', min: TEXT, kind: 'text' },
  { foreground: 'accentText', background: 'surface', min: TEXT, kind: 'text' },
  { foreground: 'accentText', background: 'accentSoft', min: TEXT, kind: 'text' },
  { foreground: 'accent', background: 'surface', min: TEXT, kind: 'text' },
  { foreground: 'success', background: 'surface', min: TEXT, kind: 'text' },
  { foreground: 'success', background: 'successSoft', min: TEXT, kind: 'text' },
  { foreground: 'danger', background: 'surface', min: TEXT, kind: 'text' },
  { foreground: 'danger', background: 'dangerSoft', min: TEXT, kind: 'text' },
]

const uiPairs: ContrastPair[] = [
  { foreground: 'accent', background: 'surface', min: UI, kind: 'ui' },
  { foreground: 'accent', background: 'surfaceSubtle', min: UI, kind: 'ui' },
  { foreground: 'accentBorderStrong', background: 'surface', min: UI, kind: 'ui' },
  { foreground: 'success', background: 'surface', min: UI, kind: 'ui' },
  { foreground: 'danger', background: 'surface', min: UI, kind: 'ui' },
  { foreground: 'onSurfaceSubtle', background: 'surface', min: UI, kind: 'ui' },
]

/** Every contrast obligation the tokens CSS produces, asserted in tests. */
export const CONTRAST_PAIRS: readonly ContrastPair[] = [...textPairs, ...uiPairs]

/** The palette for one theme (no branching at call sites). */
export function paletteFor(theme: VexelTheme): ColorPalette {
  switch (theme) {
    case 'light':
      return LIGHT
    case 'dark':
      return DARK
    case 'high-contrast':
      return HIGH_CONTRAST
  }
}
