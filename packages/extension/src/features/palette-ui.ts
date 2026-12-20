import type { SkillWarning } from '@vexel/core'

export interface RefFile {
  relPath: string
  content: string
  length: number
}

export interface RefRow {
  relPath: string
  length?: number
  content?: string
}

export interface SkillItem {
  id: string
  name: string
  description: string
  // M24 (milestones/M24.md): the list wire carries metadata + lengths only;
  // content is fetched on demand via skills.get. Builtins keep their local
  // content (smartContent set) and inject without a round-trip.
  smartContent?: string
  smartLength: number
  fullContent?: string
  fullLength: number
  refCount: number
  refs?: RefFile[]
  /** Length-only reference rows from the metadata list (lazy contents). */
  refMeta?: { relPath: string; length: number }[]
  sourceRepo?: string
  installs?: string | number
  isBuiltin?: boolean
  dir?: string
  // M23 (milestones/M23.md): quarantine state from the bridge. A quarantined
  // skill carries NO injectable content (smart/fullContent empty) — only the
  // review surface below, which the review dialog renders.
  quarantined?: boolean
  warnings?: SkillWarning[]
  receipt?: { repo: string; commit: string; treeHash: string; reviewedAt?: string | null }
  reviewMainContent?: string
}

export interface RemoteSkill {
  id: string
  name: string
  repo: string
  installs?: string | number
  description?: string
  /** M90: the publisher badge — verified under a valid manifest only. */
  verification?: 'verified' | 'invalid'
}

export interface BrowseEntry {
  name: string
  relPath: string
  isDir: boolean
  /**
   * M36: fuzzy-match highlight ranges on `name` (half-open, ordered) for
   * rendering; absent when the row came from the plain bridge walk.
   */
  ranges?: Array<{ start: number; end: number }>
}

export type MenuMode = 'skills' | 'refs' | 'files'

export const BT1 = String.fromCodePoint(96)
export const BT3 = String.fromCodePoint(96, 96, 96)

export function formatChars(len: number): string {
  return len >= 1000 ? (len / 1000).toFixed(1) + 'k' : len + ' c'
}

export const DOCK_CSS = [
  ':host { all: initial; display: inline-flex; align-items: center; vertical-align: middle; margin-inline-start: 6px; color-scheme: light; }',
  // M30: the dock chrome is the vx-button primitive; the surface keeps the
  // active-state accent (part override) and the kbd-key hints.
  `vx-button.dock-btn.active::part(button) { background: var(--vx-accent-soft); border-color: var(--vx-accent-border-strong); color: var(--vx-accent-text); }`,
  '.dock-keys { display: inline-flex; align-items: center; gap: 3px; margin-inline-start: 2px; }',
  `.dock-keys kbd { font-family: var(--vx-font-mono); font-size: 10px; font-weight: 600; line-height: 1; background: var(--vx-surface-solid); border: 1px solid var(--vx-border); border-bottom-width: 1.5px; padding: 2px 4px; border-radius: 5px; color: var(--vx-on-surface-muted); transition: border-color 0.15s ease, color 0.15s ease, background-color 0.15s ease; }`,
  `vx-button.dock-btn:hover .dock-keys kbd, vx-button.dock-btn.active .dock-keys kbd { border-color: var(--vx-accent-border); color: var(--vx-accent); }`,
  `.dock-keys kbd.lit { background: var(--vx-accent); color: #ffffff !important; border-color: var(--vx-accent) !important; }`,
].join('\n')

export const POPOVER_CSS = [
  ':host { all: initial; color-scheme: light; }',
  `.popover { position: fixed; width: 580px; max-width: calc(100vw - 24px); background: var(--vx-surface); backdrop-filter: blur(18px); border: 1px solid var(--vx-border); border-radius: var(--vx-radius-panel); box-shadow: var(--vx-shadow-popover); z-index: 2147483646; display: none; flex-direction: column; overflow: hidden; transform-origin: bottom center; will-change: transform, opacity; font-family: var(--vx-font-sans); color: var(--vx-on-surface); }`,
  '.popover.open { display: flex; }',
  `.header { display: flex; align-items: center; justify-content: space-between; padding: 9px 12px 8px 12px; border-bottom: 1px solid var(--vx-surface-hover); background: var(--vx-surface-header); gap: 8px; flex-wrap: nowrap; }`,
  `.tabs { display: inline-flex; align-items: center; flex-shrink: 0; }`,
  '.header-actions { display: inline-flex; align-items: center; gap: 5px; min-width: 0; flex-shrink: 0; }',
  // M30: header actions are vx-button/vx-icon-button primitives (size sm);
  // the surface keeps only the "done" success state.
  `vx-button.action-pill.done::part(button) { background: var(--vx-success-soft); color: var(--vx-success); border-color: var(--vx-success-border); }`,
  '.action-pill.lang-pill { min-width: 34px; }',
  `.breadcrumbs { display: none; align-items: center; flex-wrap: wrap; gap: 3px; padding: 6px 14px; border-bottom: 1px solid var(--vx-surface-hover); background: var(--vx-surface-solid); font-size: 11.5px; color: var(--vx-on-surface-muted); }`,
  '.breadcrumbs.visible { display: flex; }',
  `.crumb { cursor: pointer; padding: 2px 6px; border-radius: 6px; color: var(--vx-accent); font-weight: 500; transition: background-color 0.12s ease; }`,
  `.crumb:hover { background: var(--vx-accent-soft); }`,
  '.crumb-sep { color: #bdc1c6; }',
  `.search-row { padding: 9px 14px; border-bottom: 1px solid var(--vx-surface-hover); display: flex; align-items: center; gap: 8px; background: var(--vx-surface-solid); }`,
  `.search-icon { display: inline-flex; align-items: center; justify-content: center; color: var(--vx-on-surface-subtle); flex-shrink: 0; }`,
  // M30: the back pill is a vx-button (soft) and the clear control a named
  // vx-icon-button — visibility rides the primitives' [hidden] styling.
  `.search-row input { flex: 1; min-width: 0; background: transparent; border: none; outline: none; color: var(--vx-on-surface); font-family: inherit; font-size: 13.5px; }`,
  `.search-row input::placeholder { color: var(--vx-on-surface-subtle); }`,
  `.list { position: relative; max-height: 280px; overflow-y: auto; padding: 0 2px; display: flex; flex-direction: column; gap: 2px; scrollbar-width: thin; scrollbar-color: var(--vx-border) transparent; }`,
  '.list::-webkit-scrollbar { width: 5px; }',
  `.list::-webkit-scrollbar-thumb { background: var(--vx-border); border-radius: var(--vx-radius-pill); }`,
  `.row-highlight { position: absolute; left: 8px; right: 8px; top: 0; border-radius: var(--vx-radius-row); background: var(--vx-accent-tint); border: 1px solid #d2e3fc; pointer-events: none; will-change: transform, height; z-index: 0; opacity: 0; }`,
  `.row-highlight::before { content: ""; position: absolute; left: 4px; top: 8px; bottom: 8px; width: 3px; border-radius: var(--vx-radius-pill); background: var(--vx-accent); }`,
  // M30: rows are vx-options — the row box (padding/radius/focus) is the
  // primitive's; the surface keeps the content layout classes.
  `.item { position: relative; z-index: 1; display: flex; flex-direction: column; gap: 2px; }`,
  '.item-row { display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; }',
  `.item-title { display: inline-flex; align-items: center; gap: 8px; font-size: 13px; font-weight: 600; color: var(--vx-on-surface); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex-shrink: 1; min-width: 0; }`,
  `.item.active .item-title { color: var(--vx-accent-text); }`,
  // M36: fuzzy match highlight spans inside the row title.
  `.item-title .fuzzy-hl { color: var(--vx-accent-text); background: var(--vx-accent-soft); border-radius: 2px; }`,
  `.item-sub { font-size: 12px; color: var(--vx-on-surface-muted); line-height: 1.4; padding-inline-start: 21px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }`,
  `.badge { display: inline-flex; align-items: center; font-family: var(--vx-font-mono); font-size: 10.5px; font-weight: 500; color: var(--vx-on-surface-muted); background: rgba(60, 64, 67, 0.055); border: 1px solid rgba(60, 64, 67, 0.08); padding: 1px 7px; border-radius: 6px; white-space: nowrap; flex-shrink: 0; }`,
  `.item.active .badge { background: var(--vx-accent-soft); color: var(--vx-accent-text); }`,
  `.badge.dir { margin-inline-start: auto; font-family: inherit; font-weight: 500; color: var(--vx-accent-text); background: var(--vx-accent-soft); }`,
  `.pack-btn { margin-inline-start: auto; display: inline-flex; align-items: center; gap: 4px; font-family: var(--vx-font-mono); font-size: 10.5px; font-weight: 600; line-height: 1; color: var(--vx-accent-text); background: var(--vx-accent-soft); border: 1px solid #d2e3fc; padding: 3px 8px; border-radius: 6px; cursor: pointer; opacity: 0; transition: opacity 0.14s ease, background-color 0.14s ease, color 0.14s ease; flex-shrink: 0; appearance: none; -webkit-appearance: none; }`,
  '.item:hover .pack-btn, .item.active .pack-btn { opacity: 1; }',
  '.pack-btn:hover { background: #d2e3fc; color: #174ea6; }',
  `.install-btn { margin-inline-start: auto; display: inline-flex; align-items: center; gap: 6px; font-family: inherit; font-size: 11.5px; font-weight: 600; line-height: 1; color: #ffffff; background: var(--vx-accent); border: none; padding: 5px 11px; border-radius: 7px; cursor: pointer; flex-shrink: 0; transition: background-color 0.14s ease; }`,
  `.install-btn:hover { background: var(--vx-accent-hover); color: #ffffff; }`,
  '.install-btn svg { stroke: #ffffff; flex-shrink: 0; }',
  `.installing-btn { margin-inline-start: auto; display: inline-flex; align-items: center; gap: 6px; font-family: inherit; font-size: 11.5px; font-weight: 600; line-height: 1; color: var(--vx-accent-text); background: var(--vx-accent-soft); border: 1px solid #d2e3fc; padding: 4px 10px; border-radius: 7px; flex-shrink: 0; }`,
  '.del-btn { margin-inline-start: auto; display: inline-flex; align-items: center; justify-content: center; gap: 4px; width: 22px; height: 22px; padding: 0; border-radius: 6px; border: 1px solid transparent; background: transparent; color: #9aa0a6; font-size: 10px; font-weight: 600; line-height: 1; cursor: pointer; opacity: 0; transition: opacity 0.14s ease, background-color 0.14s ease, color 0.14s ease, border-color 0.14s ease; flex-shrink: 0; }',
  '.item:hover .del-btn, .item.active .del-btn, .del-btn.confirm, .del-btn.removing { opacity: 1; }',
  `.del-btn:hover { background: rgba(197, 34, 31, 0.08); color: var(--vx-danger); }`,
  `.del-btn.confirm { width: auto; padding: 0 7px; background: var(--vx-danger-soft); color: var(--vx-danger); border-color: rgba(197, 34, 31, 0.24); }`,
  `.del-btn.removing { width: auto; padding: 0 8px; background: var(--vx-danger-soft); color: var(--vx-danger); border-color: rgba(197, 34, 31, 0.24); cursor: default; }`,
  `.vexel-spinner.danger { width: 9px; height: 9px; border-width: 1.5px; border-color: rgba(197, 34, 31, 0.25); border-top-color: var(--vx-danger); }`,
  `.vexel-spinner { width: 11px; height: 11px; border: 1.8px solid rgba(26, 115, 232, 0.25); border-top-color: var(--vx-accent); border-radius: 50%; animation: vexelSpin 0.65s linear infinite; flex-shrink: 0; }`,
  '.empty-state { padding: 24px 16px; text-align: center; }',
  `.empty-loading { display: inline-flex; align-items: center; justify-content: center; gap: 8px; color: var(--vx-on-surface-muted); font-size: 13px; }`,
  '.section-loading { display: inline-flex; align-items: center; gap: 6px; }',
  '@keyframes vexelSpin { to { transform: rotate(360deg); } }',
  `.section-label { display: flex; align-items: center; justify-content: space-between; font-size: 10.5px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--vx-on-surface-subtle); padding: 8px 12px 2px 12px; }`,
  `.section-clear { font-size: 10px; font-weight: 500; text-transform: none; letter-spacing: 0; color: var(--vx-on-surface-subtle); background: none; border: none; padding: 1px 4px; border-radius: 4px; cursor: pointer; }`,
  `.section-clear:hover { color: var(--vx-accent); background: rgba(26, 115, 232, 0.08); }`,
  `.footer { display: flex; justify-content: space-between; align-items: center; padding: 7px 14px; border-top: 1px solid var(--vx-surface-hover); background: var(--vx-surface-header); font-size: 11px; color: var(--vx-on-surface-muted); }`,
  `.empty { padding: 24px 16px; text-align: center; color: var(--vx-on-surface-muted); font-size: 12.5px; }`,
  `.recovery-btn { margin-top: 10px; padding: 6px 14px; border-radius: 999px; border: 1px solid var(--vx-accent-border); background: var(--vx-accent-soft); color: var(--vx-accent-text); font-size: 12px; font-weight: 600; cursor: pointer; }`,
  `.recovery-btn:hover { background: #d2e3fc; }`,
  `.preview { display: none; flex-direction: column; gap: 4px; padding: 8px 14px; border-top: 1px solid var(--vx-surface-hover); background: var(--vx-surface-solid); }`,
  `.preview.visible { display: flex; }`,
  `.preview-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }`,
  `.preview-title { font-family: var(--vx-font-mono); font-size: 11px; font-weight: 600; color: var(--vx-on-surface-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }`,
  `.preview-meta { font-size: 10.5px; color: var(--vx-on-surface-subtle); flex-shrink: 0; }`,
  `.preview-lines { margin: 0; font-family: var(--vx-font-mono); font-size: 10.5px; line-height: 1.5; color: var(--vx-on-surface-muted); white-space: pre; overflow: hidden; max-height: 72px; }`,
  `.check-badge { margin-inline-start: 0; }`,
].join('\n')
