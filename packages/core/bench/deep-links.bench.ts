/**
 * M147 bench — the deep-link surface under the plan's shapes.
 *
 *   M147 (milestones/M147.md): "Protocol handler registration and parsing
 *   with strict schema." / "Signed link option for verified publishers." /
 *   "Abuse protections (no auto-install)."
 *
 * The plan pins no numeric budget for this milestone; the bench pins the
 * shapes honestly: the strict parse (URL → params → encoding → size →
 * schema) is µs-scale, the review plan + confirm gate are ns-scale, and
 * the HMAC verify path (the signed link option) stays well under the
 * M90 publisher-manifest verify budget it reuses. Run: `pnpm bench` (root)
 * or `node packages/core/bench/deep-links.bench.ts`.
 */
import {
  buildDeepLink,
  confirmDeepLinkInstall,
  parseDeepLink,
  planDeepLinkReview,
  signDeepLinkPayload,
  type RegistryPublisherKey,
} from '@vexel/core'

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
}

let ok = true
function check(label: string, value: number, budget: number): void {
  const bad = value > budget
  if (bad) ok = false
  console.log(
    '  ' +
      label +
      ' p95: ' +
      value.toFixed(4) +
      ' ms (budget ' +
      budget +
      ' ms)' +
      (bad ? ' — FAIL' : '')
  )
}

const KEY: RegistryPublisherKey = {
  keyId: 'bench-key',
  material: new TextEncoder().encode('vexel-deep-link-bench-key-material'),
}

const SKILL_MD = [
  '---',
  'name: bench-skill',
  'description: A mid-sized skill payload for the deep-link bench',
  '---',
  '',
  'Review the diff and summarize the findings in three bullets.',
  '',
]
  .join('\n')
  .repeat(8)

// 1. the strict parse (unsigned — the full hostile-link gauntlet runs)
const unsignedUrl =
  'web+vexel://import/skill?p=' + Buffer.from(SKILL_MD, 'utf8').toString('base64url')
const parseSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = await parseDeepLink(unsignedUrl)
  if (!verdict.ok) throw new Error('bench fixture must parse')
  parseSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('strict parse (skill, 8 repeated bodies)', p95(parseSamples), 0.5)

// 2. the signed verify path (the M15 HMAC over the canonical string)
const sig = await signDeepLinkPayload(
  'skill',
  unsignedUrl.slice(unsignedUrl.indexOf('=') + 1),
  'bench-key',
  KEY.material
)
const signedUrl = unsignedUrl + '&s=' + sig.signature + '&k=' + sig.keyId
const verifySamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const verdict = await parseDeepLink(signedUrl, [KEY])
  if (!verdict.ok || verdict.link.verification !== 'signed') {
    throw new Error('bench signed fixture must verify')
  }
  verifySamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('signed parse+verify (M15 HMAC path)', p95(verifySamples), 1)

// 3. the review plan + confirm gate (the dialog data + the install gate)
const first = await parseDeepLink(unsignedUrl)
if (!first.ok) throw new Error('unreachable')
const planSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const plan = planDeepLinkReview(first.link)
  const confirm = confirmDeepLinkInstall(plan, first.link, { fingerprint: plan.fingerprint })
  if (!confirm.ok) throw new Error('bench confirm must pass')
  planSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('review plan + confirm gate', p95(planSamples), 0.05)

// 4. the generator (validate-then-encode, the round-trip guarantee)
const buildSamples: number[] = []
for (let i = 0; i < 500; i++) {
  const t0 = process.hrtime.bigint()
  const built = await buildDeepLink({ kind: 'skill', payloadText: SKILL_MD })
  if (!built.ok) throw new Error('bench build must pass')
  buildSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
check('generator (validate + encode)', p95(buildSamples), 0.5)

if (!ok) {
  console.log('M147 deep-links bench: FAIL')
  process.exit(1)
}
console.log('M147 deep-links bench: ok')
