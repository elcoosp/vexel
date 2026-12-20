/**
 * @vexel/ui — M29 design tokens and theme engine, M32 motion presets.
 *
 * `palette.ts` is the single source of the semantic color roles;
 * `tokens-gen.ts` generates `tokens.css` and the docs swatch page from it
 * (bytes pinned by tests); `theme.ts` is the pure WCAG math + resolution
 * policy; `apply.ts` is the DOM controller (adoptedStyleSheets, one parse,
 * `data-vexel-theme` on the document element, live refresh without reload);
 * `motion.ts` owns the six M32 motion presets (durations/easings emitted
 * into tokens.css, springs solved analytically).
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
  FONT_MONO,
  FONT_SANS,
  RADII,
  SHADOWS,
  type RadiusName,
  type ShadowName,
} from './primitives.ts'
export {
  MOTION_PRESETS,
  MOTION_PRESET_NAMES,
  motionPresetCssVars,
  presetDurationMs,
  springProgress,
  springSettleSeconds,
  type MotionEase,
  type MotionPreset,
  type MotionPresetName,
  type MotionSpringPreset,
  type MotionTweenPreset,
} from './motion.ts'
export {
  COMPOSITOR_SAFE_CHANNELS,
  INTERACTION_STATES,
  MOTION_DURATION_BUDGET_MS,
  MOTION_INTERACTIONS,
  auditMotionInteractions,
  motionAuditChecklist,
  reducedMotionFallback,
  type InteractionState,
  type MotionAuditViolation,
  type MotionChannel,
  type MotionChecklistRow,
  type MotionInteraction,
  type MotionViolationKind,
  type ReducedFallback,
  type ReducedFallbackKind,
} from './motion-spec.ts'
export {
  ICON_NAMES,
  ICON_SPRITE_MARKER,
  LUCIDE_SHAPES,
  auditIconSprite,
  createIcon,
  iconSprite,
  iconSymbolId,
  iconUse,
  mountIconSprite,
  type IconName,
  type IconSpriteAudit,
  type IconSpriteAuditIssue,
} from './icons.ts'
export {
  STATE_ILLUSTRATION_IDS,
  createStateIllustration,
  type StateIllustrationId,
  type StateIllustrationOptions,
} from './state-illustrations.ts'
export {
  BRAND_VOICE,
  MICROCOPY_KIND_BUDGETS,
  MICROCOPY_RULES,
  lintMicrocopy,
  type MicrocopyEntry,
  type MicrocopyKind,
  type MicrocopyRuleId,
  type MicrocopyViolation,
} from './microcopy.ts'
export {
  initPageTheme,
  adoptVexelTheme,
  initPageViewport,
  type ThemeEngine,
  type ThemeEngineDeps,
  type ThemeMediaQuery,
  type ViewportEngine,
  type ViewportEngineDeps,
} from './apply.ts'
export {
  COMPACT_MAX_WIDTH,
  REGULAR_MAX_WIDTH,
  TOUCH_TARGET_MIN_PX,
  auditTouchTargets,
  paletteTriggerAt,
  planKeyboardInset,
  planRailGesture,
  resolveViewportPlan,
  type GestureSample,
  type KeyboardViewport,
  type RailGestureDecision,
  type TouchTargetSnapshot,
  type TouchViolation,
  type ViewportInputs,
  type ViewportTier,
  type ViewportPlan,
} from './responsive.ts'
export {
  VxElement,
  defineVxElement,
  VxButtonElement,
  VxIconButtonElement,
  VxSwitchElement,
  VxInputElement,
  VxChipElement,
  VxMenuElement,
  VxMenuItemElement,
  VxListboxElement,
  VxOptionElement,
  VxTabsElement,
  VxTabElement,
  VxTabPanelElement,
  VxPopoverElement,
  VxDialogElement,
  VxTooltipElement,
  VxToastElement,
  VxToastHostElement,
  computePosition,
  positionFloating,
  oppositePlacement,
} from './components/index.ts'
export type { VxPropSpec, VxProps, Placement, Rect, PositionResult } from './components/index.ts'
export {
  announce,
  resetLiveRegionsForTests,
  POLITE_REGION_ID,
  ASSERTIVE_REGION_ID,
} from './a11y/live-region.ts'
export type { LivePriority, AnnounceOptions } from './a11y/live-region.ts'
export {
  focusablesIn,
  trapTabKey,
  saveFocus,
  restoreFocus,
  deepActiveElement,
  containsDeep,
} from './a11y/focus.ts'
export {
  THEME_DOCUMENT_SCHEMA,
  THEME_SDK_LIMITS,
  parseThemeDocument,
  resolveThemePalette,
  validateThemeContrast,
  sanitizeThemeCss,
  renderThemeOverrideCss,
  themePreview,
  applyThemeOverride,
  exportThemeDocument,
  type ThemeDocumentV1,
  type ThemeTokenOverrides,
  type ThemeParseResult,
  type ThemeParseViolation,
  type ThemeContrastCheck,
  type ThemeContrastReport,
  type CssSanitizeReason,
  type CssSanitizeResult,
  type ThemeOverrideHandle,
} from './theme-sdk.ts'
