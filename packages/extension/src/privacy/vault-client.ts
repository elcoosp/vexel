/**
 * privacy/vault-client — the background-side client for the offscreen vault
 * document (M20). Background cannot reach IndexedDB (service worker), so
 * every encrypt/decrypt round-trips through the vault document via the
 * internal channel (`sendInternal` — the transport seam stays
 * protocol/client.ts, per the M2 wire-discipline lint test).
 *
 * Failure semantics: the cache is OPT-IN and its payload is a convenience —
 * when the vault document cannot run (Firefox has no chrome.offscreen; the
 * API can be unavailable), the ops answer null and the cache degrades to
 * no-op. There is deliberately NO plaintext fallback: privacy at rest beats
 * cache continuity (ADR 0013).
 */
import { sendInternal } from '@vexel/protocol'
import type { VaultEnvelope } from './vault'

interface OffscreenLike {
  hasDocument?: () => Promise<boolean>
  createDocument?: (params: {
    url: string
    reasons: string[]
    justification: string
  }) => Promise<void>
  closeDocument?: () => Promise<void>
}

interface ChromeLike {
  offscreen?: OffscreenLike
  runtime?: { getURL?: (path: string) => string }
}

function chromeApi(): ChromeLike | undefined {
  return (globalThis as unknown as { chrome?: ChromeLike }).chrome
}

/** Create the offscreen vault document once (idempotent, best-effort). */
async function ensureVaultDocument(): Promise<boolean> {
  const offscreen = chromeApi()?.offscreen
  if (!offscreen?.createDocument || !offscreen.hasDocument) return false
  try {
    if (await offscreen.hasDocument()) return true
    const url = chromeApi()?.runtime?.getURL?.('vault.html') ?? 'vault.html'
    await offscreen.createDocument({
      url,
      reasons: ['BLOBS'],
      justification:
        'M20 privacy vault: AES-GCM encrypt/decrypt of the opt-in answer cache with a non-extractable key held in extension IndexedDB.',
    })
    return true
  } catch {
    return false
  }
}

/** Close the vault document (Forget-everything: drop the in-memory key). */
export async function closeVaultDocument(): Promise<void> {
  const offscreen = chromeApi()?.offscreen
  if (!offscreen?.closeDocument || !offscreen.hasDocument) return
  try {
    if (await offscreen.hasDocument()) await offscreen.closeDocument()
  } catch {
    // Best-effort: a failed close leaves the key usable, not leaked.
  }
}

/** Encrypt a snapshot payload; null when the vault document is unusable. */
export async function vaultEncrypt(plaintext: string): Promise<VaultEnvelope | null> {
  if (!(await ensureVaultDocument())) return null
  const reply = await sendInternal('vault', 'encrypt', { plaintext }, 5000)
  if (!reply.ok) return null
  const enc = reply.value as VaultEnvelope | undefined
  if (!enc || typeof enc.iv !== 'string' || typeof enc.ct !== 'string') return null
  return enc
}

/** Decrypt an envelope; null when the vault document is unusable. */
export async function vaultDecrypt(envelope: VaultEnvelope): Promise<string | null> {
  if (!(await ensureVaultDocument())) return null
  const reply = await sendInternal('vault', 'decrypt', { envelope }, 5000)
  if (!reply.ok) return null
  return typeof reply.value === 'string' ? reply.value : null
}
