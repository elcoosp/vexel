/**
 * skill-suggest — the M91 context-aware suggestion chip near the composer.
 *
 * M91 (milestones/M91.md) scope, quoted verbatim:
 *   - "Suggestion chip near the composer; never auto-insert without
 *     consent unless a rule is marked auto."
 *   - "Explain why a skill is suggested; one-click mute."
 *
 * The pure engine is core/skill-suggest.ts; this module is the shell that
 * binds it to the live session:
 *   - the catalog rides `skills.list` (the M24 metadata wire — id, name,
 *     description; the M88 triggers/tags fields are not on the wire, so
 *     the classifier carries the matching — an honest degradation the
 *     bench's catalog-with-triggers documents as the upper bound);
 *   - the auto-rules ride the M2 read-only fs seams (`fs.browse` +
 *     `fs.read` over `.vexel/rules/*.md`, bounded by SKILL_RULES_MAX and
 *     SKILL_RULE_MAX_BYTES, parsed by the SAME core parser the fixtures
 *     pin);
 *   - the insert action rides the M87 `vexel-template-insert` seam (the
 *     skill body through parseSkillV2 — never the send button);
 *   - auto-attach fires ONLY through a rule parsed with `auto: true`, once
 *     per session per skill, and still records the consented use;
 *   - mutes and usage persist through the M3 versioned facade under
 *     `vexel:skill-suggest:v1` (inventory: ids, counters, timestamps).
 *
 * View-only module like paste-chip: every action is a callback the
 * executor provides, so the chip stays DOM-testable with stub actions.
 * The wrapper carries `data-vexel-ui="true"` and renders inside an open
 * ShadowRoot (AGENTS.md §3B). A11y (M31 bar): role="status" announcement,
 * real buttons with accessible names, Escape dismisses.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import {
  parseSkillRule,
  parseSkillV2,
  SKILL_RULE_MAX_BYTES,
  SKILL_RULES_MAX,
  suggestSkills,
  type SkillMuteRef,
  type SkillRule,
  type SkillSuggestEntry,
  type SkillSuggestion,
} from '@vexel/core'
import { rpc } from '@vexel/protocol'
import type { FeatureContext } from './host'
import { TEMPLATE_INSERT_EVENT, type TemplateInsertDetail } from './prompt-template'
import { getVexelStores, type SkillSuggestStateV1 } from '../storage/namespaces'

// ---------------------------------------------------------------------------
// The deps — the narrow ports the shell needs (the executor injects them)
// ---------------------------------------------------------------------------

export interface SkillSuggestDeps {
  /** The installed catalog (id, name, description; triggers when known). */
  catalog(): Promise<readonly SkillSuggestEntry[]>
  /** The parsed `.vexel/rules/*.md` set (bounded). */
  rules(): Promise<readonly SkillRule[]>
  /** The persisted mute ids. */
  muted(): Promise<{ readonly skills: readonly string[]; readonly rules: readonly string[] }>
  /** Record a mute (the one-click persist). */
  mute(ref: SkillMuteRef): Promise<void>
  /** Record a consented use (the ranking ledger). */
  use(skillId: string): Promise<void>
  /** Land the skill body in the composer through the M87 seam. */
  insert(skillId: string): Promise<boolean>
  notify(kind: 'info' | 'success' | 'warning', title: string): void
}

export interface SkillSuggestActions {
  insert(suggestion: SkillSuggestion): void
  mute(suggestion: SkillSuggestion): void
  dismiss(): void
}

export interface SkillSuggestChip {
  show(suggestion: SkillSuggestion, entry: SkillSuggestEntry): void
  hide(): void
}

// ---------------------------------------------------------------------------
// The chip shell — the paste-chip pattern (view-only, Shadow DOM)
// ---------------------------------------------------------------------------

const CHIP_CSS = [
  ':host{all:initial}',
  '*{box-sizing:border-box;font:13px/1.45 system-ui,sans-serif}',
  '.chip{position:fixed;right:16px;bottom:16px;z-index:2147483645;width:min(360px,calc(100vw - 32px));',
  'background:var(--vexel-surface,#1d1f24);color:inherit;color-scheme:dark light;border:1px solid #4447;',
  'border-radius:10px;padding:10px 12px;box-shadow:0 12px 40px #0007}',
  '.head{display:flex;align-items:center;gap:8px}',
  '.name{font-weight:600;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.badge{background:#0003;border-radius:999px;padding:2px 8px;font-size:11px;white-space:nowrap}',
  '.badge.auto{color:#ffd48a}',
  '.why{margin:6px 0 0;color:inherit;opacity:.78;font-size:12px}',
  '.actions{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}',
  'button{padding:5px 10px;border-radius:6px;border:1px solid #5558;background:#2b2e35;color:inherit;cursor:pointer}',
  'button:hover{filter:brightness(1.15)}',
].join('')

function el(tag: string, attrs: Record<string, string> = {}): HTMLElement {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value)
  return node
}

/**
 * Render the suggestion chip. One chip at a time: `show` replaces the
 * content, `hide` removes it, `close` is idempotent (the prompt-history
 * handle pattern).
 */
export function openSkillSuggestChip(actions: SkillSuggestActions): SkillSuggestChip {
  const host = el('vexel-skill-suggest', { 'data-vexel-ui': 'true' })
  const shadow = host.attachShadow({ mode: 'open' })
  const style = el('style')
  style.textContent = CHIP_CSS
  const chip = el('div', { class: 'chip', role: 'status', 'aria-label': t`Skill suggestion` })
  const head = el('div', { class: 'head' })
  const name = el('span', { class: 'name' })
  const badge = el('span', { class: 'badge' })
  const why = el('p', { class: 'why' })
  const actionsRow = el('div', { class: 'actions' })
  const insertBtn = el('button', { type: 'button' })
  const muteBtn = el('button', { type: 'button' })
  const dismissBtn = el('button', { type: 'button' })
  head.append(name, badge)
  actionsRow.append(insertBtn, muteBtn, dismissBtn)
  chip.append(head, why, actionsRow)
  shadow.append(style, chip)
  let visible = false
  let current: SkillSuggestion | null = null

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && visible) {
      event.stopPropagation()
      actions.dismiss()
    }
  }
  document.addEventListener('keydown', onKeydown, true)

  const teardown = (): void => {
    document.removeEventListener('keydown', onKeydown, true)
    host.remove()
    visible = false
    current = null
  }

  insertBtn.textContent = t`Insert`
  insertBtn.setAttribute('aria-label', t`Insert suggested skill`)
  insertBtn.addEventListener('click', () => {
    if (current !== null) actions.insert(current)
  })
  muteBtn.textContent = t`Mute`
  muteBtn.setAttribute('aria-label', t`Mute this suggestion`)
  muteBtn.addEventListener('click', () => {
    if (current !== null) actions.mute(current)
  })
  dismissBtn.textContent = t`Dismiss`
  dismissBtn.setAttribute('aria-label', t`Dismiss the suggestion`)
  dismissBtn.addEventListener('click', () => actions.dismiss())

  return {
    show(suggestion, entry) {
      current = suggestion
      name.textContent = entry.name
      why.textContent =
        suggestion.reasons.length > 0
          ? t`Suggested because ${suggestion.reasons.map((r) => r.detail).join('; ')}`
          : t`Suggested from the session context`
      if (suggestion.auto) {
        badge.textContent = t`Auto rule`
        badge.classList.add('auto')
      } else {
        badge.textContent = ''
        badge.classList.remove('auto')
      }
      if (!visible) {
        document.body.append(host)
        visible = true
      }
    },
    hide() {
      if (visible) teardown()
    },
  }
}

// ---------------------------------------------------------------------------
// The executor — catalog/rules/storage/insert ports over the M2 wire
// ---------------------------------------------------------------------------

/** The catalog TTL: skills.list is reconciled at most this often per chip. */
const CATALOG_TTL_MS = 30_000

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

/** The rpc-backed catalog port (the M24 metadata wire, triggers absent). */
export function rpcCatalogPort(rpcFn: typeof rpc): () => Promise<readonly SkillSuggestEntry[]> {
  let cache: { at: number; entries: readonly SkillSuggestEntry[] } | null = null
  return async () => {
    if (cache !== null && Date.now() - cache.at < CATALOG_TTL_MS) return cache.entries
    try {
      const res = await rpcFn('skills.list', {})
      if (!res.ok) return []
      const wire = res.value as { skills?: unknown }
      const skills = Array.isArray(wire.skills) ? wire.skills : []
      const entries: SkillSuggestEntry[] = []
      for (const raw of skills) {
        if (!isRecord(raw)) continue
        const id = typeof raw['id'] === 'string' ? raw['id'] : ''
        if (id === '') continue
        entries.push({
          id,
          name: typeof raw['name'] === 'string' ? raw['name'] : id,
          description: typeof raw['description'] === 'string' ? raw['description'] : '',
        })
      }
      cache = { at: Date.now(), entries }
      return entries
    } catch {
      // The bridge is unreachable — no suggestions rather than a broken chip.
      return []
    }
  }
}

/** The rules port: browse `.vexel/rules` and read the markdown files. */
export function rpcRulesPort(rpcFn: typeof rpc): () => Promise<readonly SkillRule[]> {
  return async () => {
    try {
      const res = await rpcFn('fs.browse', { dir: '.vexel/rules', query: undefined })
      if (!res.ok) return []
      const wire = res.value as { entries?: unknown; missingDir?: boolean }
      if (wire.missingDir === true || !Array.isArray(wire.entries)) return []
      const files: string[] = []
      for (const raw of wire.entries) {
        if (!isRecord(raw) || raw.isDir === true) continue
        const relPath = typeof raw['relPath'] === 'string' ? raw['relPath'] : ''
        if (relPath.endsWith('.md') || relPath.endsWith('.markdown')) files.push(relPath)
        if (files.length >= SKILL_RULES_MAX) break
      }
      const rules: SkillRule[] = []
      for (const relPath of files) {
        const read = await rpcFn('fs.read', { relPath })
        if (!read.ok) continue
        const content =
          isRecord(read.value) && typeof read.value['content'] === 'string'
            ? read.value['content']
            : ''
        if (content === '' || content.length > SKILL_RULE_MAX_BYTES) continue
        const stem = relPath.slice(relPath.lastIndexOf('/') + 1).replace(/\.(markdown|md)$/, '')
        const parsed = parseSkillRule(content, stem)
        if (parsed.ok) rules.push(parsed.rule)
      }
      return rules
    } catch {
      return []
    }
  }
}

/** The rpc-backed insert port: skill content → parsed body → the M87 seam. */
export function rpcInsertPort(rpcFn: typeof rpc): (skillId: string) => Promise<boolean> {
  return async (skillId) => {
    try {
      const res = await rpcFn('skills.get', { id: skillId })
      if (!res.ok) return false
      const skill = isRecord(res.value) ? res.value['skill'] : null
      let content = ''
      if (skill !== null && isRecord(skill)) {
        if (typeof skill['fullContent'] === 'string') content = skill['fullContent']
        else if (typeof skill['smartContent'] === 'string') content = skill['smartContent']
      }
      if (content === '') return false
      const parsed = parseSkillV2(content, skillId)
      if (!parsed.ok) return false
      const detail: TemplateInsertDetail = {
        source: parsed.body,
        inputs: parsed.meta.inputs ?? [],
        values: {},
      }
      document.dispatchEvent(new CustomEvent(TEMPLATE_INSERT_EVENT, { detail }))
      return true
    } catch {
      return false
    }
  }
}

/** The storage ports over the M3 facade (`vexel:skill-suggest:v1`). */
export function storageMutedPort(): () => Promise<{
  skills: readonly string[]
  rules: readonly string[]
}> {
  return async () => {
    const res = await getVexelStores().skills.suggestState.get()
    if (!res.ok) return { skills: [], rules: [] }
    return { skills: res.value.mutes.skills, rules: res.value.mutes.rules }
  }
}

function storageStateUpdate(
  fn: (state: SkillSuggestStateV1) => SkillSuggestStateV1
): Promise<void> {
  return getVexelStores()
    .skills.suggestState.update((current) => fn(current))
    .then(() => undefined)
}

export function storageMutePort(): (ref: SkillMuteRef) => Promise<void> {
  return (ref) =>
    storageStateUpdate((state) => ({
      mutes:
        ref.kind === 'skill'
          ? {
              version: 1,
              skills: [...new Set([...state.mutes.skills, ref.id])].sort(),
              rules: state.mutes.rules,
            }
          : {
              version: 1,
              skills: state.mutes.skills,
              rules: [...new Set([...state.mutes.rules, ref.id])].sort(),
            },
      usage: state.usage,
    }))
}

export function storageUsePort(): (skillId: string) => Promise<void> {
  return (skillId) =>
    storageStateUpdate((state) => {
      const existing = state.usage.find((u) => u.skillId === skillId)
      const usage = existing
        ? state.usage.map((u) =>
            u.skillId === skillId ? { skillId, count: u.count + 1, lastUsedAt: Date.now() } : u
          )
        : [...state.usage, { skillId, count: 1, lastUsedAt: Date.now() }]
      return { mutes: state.mutes, usage }
    })
}

/**
 * The registered feature body (registry.ts lazy-chunks this module). The
 * composer input drives the suggestion pass (idle-scheduled, capture-phase
 * listener filtered through the adapter's composer); auto rules insert
 * through the SAME consented seam a click would use. Returns the M6
 * dispose.
 */
export function initSkillSuggest(ctx: FeatureContext): () => void {
  const deps: SkillSuggestDeps = {
    catalog: rpcCatalogPort(rpc),
    rules: rpcRulesPort(rpc),
    muted: storageMutedPort(),
    mute: storageMutePort(),
    use: storageUsePort(),
    insert: rpcInsertPort(rpc),
    notify: (kind, title) => ctx.ui.notify({ kind, title }),
  }
  const chip = openSkillSuggestChip({
    insert: (s) => {
      void deps.insert(s.skillId).then((ok) => {
        if (ok) {
          void deps.use(s.skillId)
          deps.notify('success', t`Skill ${s.skillId} inserted into the composer.`)
        } else {
          deps.notify('warning', t`The skill content could not be loaded.`)
        }
        chip.hide()
      })
    },
    mute: (s) => {
      const ref: SkillMuteRef =
        s.ruleId !== undefined && s.reasons.some((r) => r.kind === 'rule')
          ? { kind: 'rule', id: s.ruleId }
          : { kind: 'skill', id: s.skillId }
      void deps.mute(ref)
      deps.notify('info', t`Muted — the suggestion will not come back.`)
      chip.hide()
    },
    dismiss: () => chip.hide(),
  })

  // One auto-attach per session per skill+rule — a rule firing on every
  // keystroke would fight the composer.
  const autoApplied = new Set<string>()
  let scheduled = false

  const composerText = (): string | null => {
    const composer = ctx.adapter?.composer()
    if (composer === undefined || composer.value === null) return null
    const node = composer.value
    if (node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement) return node.value
    return node.textContent ?? ''
  }

  const pass = (): void => {
    scheduled = false
    const text = composerText()
    if (text === null) return
    void (async () => {
      try {
        const [catalog, rules, muted, usage] = await Promise.all([
          deps.catalog(),
          deps.rules(),
          deps.muted(),
          getVexelStores()
            .skills.suggestState.get()
            .then((r) => (r.ok ? r.value.usage : [])),
        ])
        const out = suggestSkills(
          catalog,
          { text },
          {
            rules,
            muted: muted.skills,
            mutedRules: muted.rules,
            usage,
            now: Date.now(),
          }
        )
        if (out.length === 0) {
          chip.hide()
          return
        }
        // Auto rules land through the consented seam, exactly once per
        // session per skill (the plan's "unless a rule is marked auto").
        const auto = out.find((s) => s.auto)
        if (auto !== undefined && auto.ruleId !== undefined) {
          const key = auto.skillId + '@' + auto.ruleId
          if (!autoApplied.has(key)) {
            autoApplied.add(key)
            void deps.insert(auto.skillId).then((ok) => {
              if (ok) {
                void deps.use(auto.skillId)
                deps.notify('info', t`Auto rule attached ${auto.skillId}.`)
              }
            })
          }
          chip.hide()
          return
        }
        const top = out[0]
        const entry = catalog.find((e) => e.id === top.skillId)
        if (entry === undefined) {
          chip.hide()
          return
        }
        chip.show(top, entry)
      } catch {
        chip.hide()
      }
    })()
  }

  const onInput = (event: Event): void => {
    const composer = ctx.adapter?.composer()
    if (composer === undefined || composer.value === null) return
    const node = event.target
    if (!(node instanceof Node) || !composer.value.contains(node)) return
    if (scheduled) return
    scheduled = true
    ctx.scheduler(pass)
  }
  document.addEventListener('input', onInput, true)

  return () => {
    document.removeEventListener('input', onInput, true)
    chip.hide()
  }
}
