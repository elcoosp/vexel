/**
 * M188 (milestones/M188.md) — the drift patch signing tool (maintainer-side).
 *
 *   "Schema for declarative selector tables with provenance and expiry."
 *   "Ed25519 signature verification; opt-in channel; fall back to bundled
 *    tables."
 *
 * The extension verifies against ONE pinned public key
 * (packages/extension/src/adapters/drift-patch-config.ts); this script is
 * the private-side counterpart the maintainer runs outside the repo:
 *
 *   node scripts/sign-drift-patch.ts --generate
 *     → prints a fresh keypair's public hex (pin it in drift-patch-config.ts)
 *       and the private hex (keep it OUT of the repo — env/local only).
 *
 *   node scripts/sign-drift-patch.ts --sign patch.json --key <hex> [--key-id id]
 *     → writes patch.signed.json: { patch, signature, keyId } with the
 *       signature over the canonical bytes @vexel/core verifies.
 *
 *   node scripts/sign-drift-patch.ts --verify patch.signed.json --key <hex>
 *     → exits 0 when the envelope verifies; non-zero otherwise.
 *
 * The patch JSON itself must match the DriftPatchV1 schema (the script
 * validates the shape before signing — nothing malformed ever ships).
 */
import fs from 'node:fs'
const subtle = globalThis.crypto.subtle

interface Args {
  generate?: boolean
  sign?: string
  verify?: string
  key?: string
  keyId?: string
  out?: string
}

function parseArgs(argv: readonly string[]): Args {
  const args: Args = { keyId: 'vexel-drift-ed25519' }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--generate') args.generate = true
    else if (a === '--sign') args.sign = argv[++i]
    else if (a === '--verify') args.verify = argv[++i]
    else if (a === '--key') args.key = argv[++i]
    else if (a === '--key-id') args.keyId = argv[++i]
    else if (a === '--out') args.out = argv[++i]
    else throw new Error('sign-drift-patch: unknown argument ' + String(a))
  }
  return args
}

function hexToBytes(hex: string): Uint8Array {
  if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length % 2 !== 0)
    throw new Error(
      'sign-drift-patch: --key must be hex (public: 64 chars raw; private: pkcs8 hex)'
    )
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

const DRIFT_PATCH_SHAPE = (patch: unknown): string | null => {
  if (typeof patch !== 'object' || patch === null) return 'patch not an object'
  const p = patch as Record<string, unknown>
  if (p['v'] !== 1) return 'patch.v must be 1'
  if (typeof p['adapterId'] !== 'string' || p['adapterId'].length === 0)
    return 'patch.adapterId missing'
  if (!Number.isInteger(p['revision']) || (p['revision'] as number) < 1)
    return 'patch.revision must be a positive integer'
  for (const f of ['issuedAt', 'expiresAt'] as const) {
    if (typeof p[f] !== 'string' || Number.isNaN(Date.parse(p[f] as string)))
      return 'patch.' + f + ' must be ISO'
  }
  if (!Array.isArray(p['anchors']) || p['anchors'].length === 0)
    return 'patch.anchors must be a non-empty array'
  for (const a of p['anchors'] as unknown[]) {
    if (typeof a !== 'object' || a === null) return 'anchor not an object'
    const entry = a as Record<string, unknown>
    for (const f of ['slot', 'selector', 'provenance'] as const) {
      if (typeof entry[f] !== 'string' || (entry[f] as string).length === 0)
        return 'anchor.' + f + ' missing'
    }
  }
  return null
}

/** The same canonical bytes the core verifier checks (stable field order). */
function canonicalBytes(patch: Record<string, unknown>): Uint8Array {
  const anchors = (patch['anchors'] as Record<string, unknown>[])
    .slice()
    .sort((a, b) => String(a['slot']).localeCompare(String(b['slot'])))
    .map((a) => ({ provenance: a['provenance'], selector: a['selector'], slot: a['slot'] }))
  const canonical = {
    adapterId: patch['adapterId'],
    anchors,
    expiresAt: patch['expiresAt'],
    issuedAt: patch['issuedAt'],
    revision: patch['revision'],
    v: patch['v'],
  }
  return new TextEncoder().encode(JSON.stringify(canonical))
}

async function importPrivateKey(hex: string) {
  // --generate prints the PKCS8 encoding; that is the format --sign imports.
  return await subtle.importKey(
    'pkcs8',
    hexToBytes(hex) as BufferSource,
    { name: 'Ed25519' },
    false,
    ['sign']
  )
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2))

  if (args.generate) {
    const pair = await subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])
    const pub = await subtle.exportKey('raw', pair.publicKey)
    const priv = await subtle.exportKey('pkcs8', pair.privateKey)
    console.log('public (hex, pin in packages/extension/src/adapters/drift-patch-config.ts):')
    console.log('  ' + Buffer.from(pub).toString('hex'))
    console.log('private (pkcs8 hex — keep OUT of the repo, env/local only):')
    console.log('  ' + Buffer.from(priv).toString('hex'))
    return 0
  }

  if (args.sign) {
    if (!args.key) throw new Error('sign-drift-patch: --sign needs --key <private hex>')
    const raw = JSON.parse(fs.readFileSync(args.sign, 'utf8')) as Record<string, unknown>
    const shapeError = DRIFT_PATCH_SHAPE(raw)
    if (shapeError) throw new Error('sign-drift-patch: refusing a malformed patch — ' + shapeError)
    const key = await importPrivateKey(args.key)
    const signature = await subtle.sign(
      { name: 'Ed25519' },
      key,
      canonicalBytes(raw) as BufferSource
    )
    const envelope = {
      patch: raw,
      signature: Buffer.from(signature).toString('base64'),
      keyId: args.keyId,
    }
    const outPath = args.out ?? args.sign.replace(/\.json$/, '') + '.signed.json'
    fs.writeFileSync(outPath, JSON.stringify(envelope, null, 2) + '\n')
    console.log('signed envelope written to ' + outPath + ' (keyId ' + args.keyId + ')')
    return 0
  }

  if (args.verify) {
    if (!args.key) throw new Error('sign-drift-patch: --verify needs --key <public hex>')
    const envelope = JSON.parse(fs.readFileSync(args.verify, 'utf8')) as {
      patch: Record<string, unknown>
      signature: string
      keyId: string
    }
    const shapeError = DRIFT_PATCH_SHAPE(envelope.patch)
    if (shapeError) throw new Error('sign-drift-patch: malformed patch — ' + shapeError)
    const pub = await subtle.importKey(
      'raw',
      hexToBytes(args.key) as BufferSource,
      { name: 'Ed25519' },
      false,
      ['verify']
    )
    const ok = await subtle.verify(
      { name: 'Ed25519' },
      pub,
      Buffer.from(envelope.signature, 'base64') as BufferSource,
      canonicalBytes(envelope.patch) as BufferSource
    )
    console.log(ok ? 'VERIFY OK (keyId ' + envelope.keyId + ')' : 'VERIFY FAILED')
    return ok ? 0 : 1
  }

  console.log(
    'usage: sign-drift-patch.ts --generate | --sign patch.json --key <hex> | --verify env.json --key <hex>'
  )
  return 2
}

process.exitCode = await main()
