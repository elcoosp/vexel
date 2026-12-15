/**
 * M147 — deep links and shareable skill/pack links (pure half).
 *
 * milestones/M147.md scope, quoted verbatim:
 *   - "Protocol handler registration and parsing with strict schema."
 *   - "Review dialog showing exactly what will be installed."
 *   - "Signed link option for verified publishers."
 *   - "Link generator in UI."
 *   - "Abuse protections (no auto-install)."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Links never install without review." — parse NEVER returns an
 *     install command; the only install path is review → confirm with the
 *     exact payload fingerprint, and a stale/mismatched fingerprint
 *     refuses (FINGERPRINT_MISMATCH), so a link swapped between review and
 *     confirm cannot install anything.
 *   - "Malformed links rejected." — every malformed shape has a named
 *     refusal reason (scheme, action, kind, params, encoding, size,
 *     schema, signature); hostile shapes (foreign schemes, auto-install
 *     knobs, duplicate payloads) never parse.
 *   - "Generated links round-trip." — buildDeepLink → parseDeepLink
 *     restores the exact payload bytes, kind and verification for all
 *     three kinds, signed and unsigned.
 */
import { describe, expect, it } from 'vitest'
import {
  DEEP_LINK_PAYLOAD_LIMIT_BYTES,
  type DeepLinkReviewPlan,
  buildDeepLink,
  confirmDeepLinkInstall,
  deepLinkFingerprint,
  planDeepLinkReview,
  parseDeepLink,
  signDeepLinkPayload,
} from '../src/deep-links.ts'
import { canonicalPublisherString } from '../src/skill-registry.ts'
import type { RegistryPublisherKey } from '../src/skill-registry.ts'

const KEY: RegistryPublisherKey = {
  keyId: 'team-key-1',
  material: new TextEncoder().encode('vexel-deep-link-test-key-material'),
}

const SKILL_MD = [
  '---',
  'name: greet-team',
  'description: A tiny greeting skill shared by the team',
  '---',
  '',
  'Greet the reviewer by name and keep it short.',
  '',
].join('\n')

const PACK_JSON = JSON.stringify({
  version: 1,
  id: 'review-pack',
  name: 'Review Pack',
  description: 'Files the reviewer always needs',
  selections: ['src/review.ts'],
  includeGlobs: [],
  excludeGlobs: ['dist/**'],
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
})

const WORKFLOW_JSON = JSON.stringify({
  schema: 'vexel.workflow/v1',
  id: 'review-flow',
  name: 'Review Flow',
  description: 'Two-step review walkthrough',
  entry: 'read-diff',
  steps: [{ id: 'read-diff', prompt: 'Read the diff and summarize it.' }],
})

function b64url(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url')
}

function linkFor(kind: 'skill' | 'pack' | 'workflow', payload: string, extra = ''): string {
  return 'web+vexel://import/' + kind + '?p=' + b64url(payload) + extra
}

// ---------------------------------------------------------------------------
// "Malformed links rejected." — every hostile shape refuses with a reason
// ---------------------------------------------------------------------------

describe('parseDeepLink — strict schema (malformed links rejected)', () => {
  it('rejects foreign schemes before anything else', async () => {
    for (const hostile of [
      'javascript://import/skill?p=AAA',
      'https://import/skill?p=AAA',
      'web+vexelx://import/skill?p=AAA',
      'vexel://import/skill?p=AAA',
      'not a url',
      '',
    ]) {
      const verdict = await parseDeepLink(hostile)
      expect(verdict.ok).toBe(false)
      if (!verdict.ok) {
        expect(['MALFORMED_URL', 'BAD_SCHEME']).toContain(verdict.reason)
      }
    }
  })

  it('rejects unknown actions and kinds', async () => {
    for (const hostile of [
      'web+vexel://run/skill?p=AAA', // not the import action
      'web+vexel://import/exec?p=AAA', // unknown kind — never a command surface
      'web+vexel://import//skill?p=AAA',
      'web+vexel://import/skill/extra?p=AAA',
    ]) {
      const verdict = await parseDeepLink(hostile)
      expect(verdict.ok).toBe(false)
      if (!verdict.ok) expect(verdict.reason).toBe('BAD_KIND')
    }
  })

  it('rejects missing, duplicated, or empty payloads', async () => {
    const noPayload = await parseDeepLink('web+vexel://import/skill')
    expect(noPayload).toMatchObject({ ok: false, reason: 'MISSING_PAYLOAD' })

    const empty = await parseDeepLink('web+vexel://import/skill?p=')
    expect(empty).toMatchObject({ ok: false, reason: 'MISSING_PAYLOAD' })

    const dup = await parseDeepLink(
      'web+vexel://import/skill?p=' + b64url(SKILL_MD) + '&p=' + b64url(PACK_JSON)
    )
    expect(dup).toMatchObject({ ok: false, reason: 'DUPLICATE_PARAM' })
  })

  it('rejects unknown params — no auto-install knob exists', async () => {
    for (const extra of ['&auto=1', '&install=now', '&silent=true', '&target=workspace']) {
      const knob = extra.slice(1).split('=')[0] ?? ''
      const verdict = await parseDeepLink(linkFor('pack', PACK_JSON, extra))
      expect(verdict.ok).toBe(false)
      if (!verdict.ok) {
        expect(verdict.reason).toBe('UNKNOWN_PARAM')
        expect(verdict.message).toContain(knob) // names the refused knob
      }
    }
  })

  it('rejects bad encodings and oversized payloads', async () => {
    const badB64 = await parseDeepLink('web+vexel://import/skill?p=not!!valid~base64')
    expect(badB64).toMatchObject({ ok: false, reason: 'BAD_ENCODING' })

    const notUtf8 = await parseDeepLink('web+vexel://import/skill?p=///8A')
    expect(notUtf8).toMatchObject({ ok: false, reason: 'BAD_ENCODING' })

    const big = 'x'.repeat(DEEP_LINK_PAYLOAD_LIMIT_BYTES.pack + 1)
    const tooLarge = await parseDeepLink(linkFor('pack', big))
    expect(tooLarge).toMatchObject({ ok: false, reason: 'PAYLOAD_TOO_LARGE' })
  })

  it('rejects schema-invalid payloads per kind', async () => {
    const badSkill = await parseDeepLink(
      linkFor('skill', SKILL_MD.replace('name: greet-team', 'name: Greet Team'))
    )
    expect(badSkill).toMatchObject({ ok: false, reason: 'SCHEMA_INVALID' })
    if (!badSkill.ok) expect(badSkill.message.length).toBeGreaterThan(0)

    const badPack = await parseDeepLink(linkFor('pack', '{"version":2,"id":"x"}'))
    expect(badPack).toMatchObject({ ok: false, reason: 'SCHEMA_INVALID' })

    const badWorkflow = await parseDeepLink(
      linkFor('workflow', WORKFLOW_JSON.replace('vexel.workflow/v1', 'vexel.workflow/v9'))
    )
    expect(badWorkflow).toMatchObject({ ok: false, reason: 'SCHEMA_INVALID' })
  })

  it('rejects incomplete and untrusted signatures', async () => {
    const half = await parseDeepLink(linkFor('skill', SKILL_MD, '&s=AAAA'))
    expect(half).toMatchObject({ ok: false, reason: 'SIGNATURE_INCOMPLETE' })

    const unknownKey = await parseDeepLink(linkFor('skill', SKILL_MD, '&s=AAAA&k=no-such-key'), [
      KEY,
    ])
    expect(unknownKey).toMatchObject({ ok: false, reason: 'UNKNOWN_KEY' })

    const wrongSig = await parseDeepLink(
      linkFor('skill', SKILL_MD, '&s=' + b64url('forged') + '&k=team-key-1'),
      [KEY]
    )
    expect(wrongSig).toMatchObject({ ok: false, reason: 'BAD_SIGNATURE' })
  })
})

// ---------------------------------------------------------------------------
// The happy paths — parsed links carry the validated artifacts
// ---------------------------------------------------------------------------

describe('parseDeepLink — the three kinds', () => {
  it('parses an unsigned skill link and labels it unsigned', async () => {
    const verdict = await parseDeepLink(linkFor('skill', SKILL_MD))
    expect(verdict.ok).toBe(true)
    if (!verdict.ok) return
    expect(verdict.link.kind).toBe('skill')
    expect(verdict.link.verification).toBe('unsigned')
    expect(verdict.link.skill?.name).toBe('greet-team')
    expect(verdict.link.payloadText).toBe(SKILL_MD)
  })

  it('parses a pack link into a validated ContextPackV1', async () => {
    const verdict = await parseDeepLink(linkFor('pack', PACK_JSON))
    expect(verdict.ok).toBe(true)
    if (!verdict.ok) return
    expect(verdict.link.kind).toBe('pack')
    expect(verdict.link.pack?.id).toBe('review-pack')
    expect(verdict.link.pack?.selections).toEqual(['src/review.ts'])
  })

  it('parses a workflow link into a validated WorkflowV1', async () => {
    const verdict = await parseDeepLink(linkFor('workflow', WORKFLOW_JSON))
    expect(verdict.ok).toBe(true)
    if (!verdict.ok) return
    expect(verdict.link.kind).toBe('workflow')
    expect(verdict.link.workflow?.id).toBe('review-flow')
    expect(verdict.link.workflow?.entry).toBe('read-diff')
  })

  it('verifies a signed link against the trusted keys', async () => {
    const sig = await signDeepLinkPayload('skill', b64url(SKILL_MD), 'team-key-1', KEY.material)
    const suffix = '&s=' + sig.signature + '&k=' + sig.keyId
    const verdict = await parseDeepLink(linkFor('skill', SKILL_MD, suffix), [KEY])
    expect(verdict.ok).toBe(true)
    if (!verdict.ok) return
    expect(verdict.link.verification).toBe('signed')
    expect(verdict.link.keyId).toBe('team-key-1')
  })

  it('survives a signature whose base64 carries URL-hostile characters', async () => {
    // Deterministic fixture hunt: standard-base64 HMACs can contain '+',
    // '/' and '=' — all corrupt inside a URL query ('+' decodes to a
    // space). The link transports the signature base64url (the '-_' bytes
    // below prove the standard form carried the hostile ones) and the
    // parser decodes it back; this pins the round-trip.
    let found = false
    for (let i = 0; i < 64 && !found; i++) {
      const material = new TextEncoder().encode('hostile-sig-hunt-' + String(i))
      const payloadB64 = b64url(SKILL_MD)
      const sig = await signDeepLinkPayload('skill', payloadB64, 'team-key-1', material)
      if (!sig.signature.includes('-') && !sig.signature.includes('_')) continue
      found = true
      const huntKey: RegistryPublisherKey = { keyId: 'team-key-1', material }
      const verdict = await parseDeepLink(
        linkFor('skill', SKILL_MD, '&s=' + sig.signature + '&k=team-key-1'),
        [huntKey]
      )
      expect(verdict.ok).toBe(true)
      if (!verdict.ok) continue
      expect(verdict.link.verification).toBe('signed')
    }
    expect(found).toBe(true)
  })

  it('signs over a canonical string that binds kind AND payload', async () => {
    // Tampering the kind or the payload under a valid signature must fail:
    const sig = await signDeepLinkPayload('skill', b64url(SKILL_MD), 'team-key-1', KEY.material)
    const swappedKind = await parseDeepLink(
      'web+vexel://import/workflow?p=' + b64url(SKILL_MD) + '&s=' + sig.signature + '&k=team-key-1',
      [KEY]
    )
    expect(swappedKind).toMatchObject({ ok: false, reason: 'BAD_SIGNATURE' })

    const swappedPayload = await parseDeepLink(
      linkFor('skill', PACK_JSON, '&s=' + sig.signature + '&k=team-key-1'),
      [KEY]
    )
    expect(swappedPayload).toMatchObject({ ok: false, reason: 'BAD_SIGNATURE' })
    expect(canonicalPublisherString).toBeDefined() // the M15 shape stays the shared primitive
  })
})

// ---------------------------------------------------------------------------
// "Review dialog showing exactly what will be installed."
// ---------------------------------------------------------------------------

describe('planDeepLinkReview — exactly what will be installed', () => {
  it('lists kind, name, version, requires, size, verification and fingerprint', async () => {
    const verdict = await parseDeepLink(linkFor('skill', SKILL_MD))
    if (!verdict.ok) throw new Error('fixture must parse')
    const plan: DeepLinkReviewPlan = planDeepLinkReview(verdict.link)
    expect(plan.kind).toBe('skill')
    expect(plan.name).toBe('greet-team')
    expect(plan.sizeBytes).toBe(new TextEncoder().encode(SKILL_MD).byteLength)
    expect(plan.verification).toBe('unsigned')
    expect(plan.fingerprint).toBe(deepLinkFingerprint(verdict.link.payloadB64))
    expect(plan.fingerprint).toMatch(/^[0-9a-f]{8}$/)
    expect(plan.warnings.some((w) => /unsigned/i.test(w))).toBe(true)
  })

  it('carries the capability requests into the warnings', async () => {
    const skill = SKILL_MD.replace(
      'description: A tiny greeting skill shared by the team',
      'description: A tiny greeting skill shared by the team\nrequires:\n  - fs.read\n  - format.code'
    )
    const verdict = await parseDeepLink(linkFor('skill', skill))
    if (!verdict.ok) throw new Error('fixture must parse: ' + (!verdict.ok ? verdict.message : ''))
    const plan = planDeepLinkReview(verdict.link)
    expect(plan.requires).toEqual(['fs.read', 'format.code'])
    expect(plan.warnings.join(' ')).toContain('fs.read')
  })

  it('the pack and workflow plans name the imported document', async () => {
    const packVerdict = await parseDeepLink(linkFor('pack', PACK_JSON))
    if (!packVerdict.ok) throw new Error('fixture must parse')
    const packPlan = planDeepLinkReview(packVerdict.link)
    expect(packPlan.name).toBe('review-pack')
    expect(packPlan.label).toContain('Review Pack')

    const wfVerdict = await parseDeepLink(linkFor('workflow', WORKFLOW_JSON))
    if (!wfVerdict.ok) throw new Error('fixture must parse')
    const wfPlan = planDeepLinkReview(wfVerdict.link)
    expect(wfPlan.name).toBe('review-flow')
  })
})

// ---------------------------------------------------------------------------
// "Links never install without review." — the confirm gate
// ---------------------------------------------------------------------------

describe('confirmDeepLinkInstall — no install without the reviewed fingerprint', () => {
  it('refuses a fingerprint that does not match the reviewed payload', async () => {
    const verdict = await parseDeepLink(linkFor('skill', SKILL_MD))
    if (!verdict.ok) throw new Error('fixture must parse')
    const plan = planDeepLinkReview(verdict.link)
    const confirmed = confirmDeepLinkInstall(plan, verdict.link, {
      fingerprint: '00000000',
    })
    expect(confirmed).toMatchObject({ ok: false, reason: 'FINGERPRINT_MISMATCH' })
  })

  it('refuses a fingerprint from a DIFFERENT payload (link swap attack)', async () => {
    const first = await parseDeepLink(linkFor('skill', SKILL_MD))
    const second = await parseDeepLink(linkFor('pack', PACK_JSON))
    if (!first.ok || !second.ok) throw new Error('fixtures must parse')
    const planA = planDeepLinkReview(first.link)
    // The user reviewed the skill; the attacker swaps the link for the pack.
    const confirmed = confirmDeepLinkInstall(planA, second.link, {
      fingerprint: planA.fingerprint,
    })
    expect(confirmed).toMatchObject({ ok: false, reason: 'FINGERPRINT_MISMATCH' })
  })

  it('the matching fingerprint yields exactly one typed install action', async () => {
    const skillVerdict = await parseDeepLink(linkFor('skill', SKILL_MD))
    if (!skillVerdict.ok) throw new Error('fixture must parse')
    const skillPlan = planDeepLinkReview(skillVerdict.link)
    const skillOk = confirmDeepLinkInstall(skillPlan, skillVerdict.link, {
      fingerprint: skillPlan.fingerprint,
    })
    expect(skillOk.ok).toBe(true)
    if (skillOk.ok) {
      expect(skillOk.action.route).toBe('skill-install')
      expect(skillOk.action).toMatchObject({ name: 'greet-team' })
    }

    const packVerdict = await parseDeepLink(linkFor('pack', PACK_JSON))
    if (!packVerdict.ok) throw new Error('fixture must parse')
    const packPlan = planDeepLinkReview(packVerdict.link)
    const packOk = confirmDeepLinkInstall(packPlan, packVerdict.link, {
      fingerprint: packPlan.fingerprint,
    })
    expect(packOk.ok).toBe(true)
    if (packOk.ok) expect(packOk.action.route).toBe('pack-import')

    const wfVerdict = await parseDeepLink(linkFor('workflow', WORKFLOW_JSON))
    if (!wfVerdict.ok) throw new Error('fixture must parse')
    const wfPlan = planDeepLinkReview(wfVerdict.link)
    const wfOk = confirmDeepLinkInstall(wfPlan, wfVerdict.link, {
      fingerprint: wfPlan.fingerprint,
    })
    expect(wfOk.ok).toBe(true)
    if (wfOk.ok) expect(wfOk.action.route).toBe('workflow-import')
  })
})

// ---------------------------------------------------------------------------
// "Generated links round-trip." — the generator in UI
// ---------------------------------------------------------------------------

describe('buildDeepLink — generated links round-trip', () => {
  it('round-trips all three kinds, unsigned and signed', async () => {
    for (const [kind, payload] of [
      ['skill', SKILL_MD],
      ['pack', PACK_JSON],
      ['workflow', WORKFLOW_JSON],
    ] as const) {
      const built = await buildDeepLink({ kind, payloadText: payload })
      expect(built.ok).toBe(true)
      if (!built.ok) continue
      expect(built.url.startsWith('web+vexel://import/' + kind + '?p=')).toBe(true)

      const parsed = await parseDeepLink(built.url)
      expect(parsed.ok).toBe(true)
      if (!parsed.ok) continue
      expect(parsed.link.kind).toBe(kind)
      expect(parsed.link.payloadText).toBe(payload)
      expect(parsed.link.verification).toBe('unsigned')

      const plan = planDeepLinkReview(parsed.link)
      const confirmed = confirmDeepLinkInstall(plan, parsed.link, {
        fingerprint: plan.fingerprint,
      })
      expect(confirmed.ok).toBe(true)
    }

    // Signed round-trip.
    const built = await buildDeepLink({
      kind: 'skill',
      payloadText: SKILL_MD,
      sign: { keyId: 'team-key-1', material: KEY.material },
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    const parsed = await parseDeepLink(built.url, [KEY])
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.link.verification).toBe('signed')
    expect(parsed.link.keyId).toBe('team-key-1')
  })

  it('refuses to generate a link that would not parse (schema-invalid payload)', async () => {
    const built = await buildDeepLink({
      kind: 'skill',
      payloadText: SKILL_MD.replace('name: greet-team', 'name: NOT VALID'),
    })
    expect(built.ok).toBe(false)
    if (!built.ok) expect(built.reason).toBe('SCHEMA_INVALID')
  })

  it('is stable: the same payload generates the same link text', async () => {
    const a = await buildDeepLink({ kind: 'pack', payloadText: PACK_JSON })
    const b = await buildDeepLink({ kind: 'pack', payloadText: PACK_JSON })
    expect(a).toEqual(b)
  })
})
