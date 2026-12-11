/**
 * Shared M66 test fixtures — hermetic workspaces, git repos, skills roots
 * and in-memory companion transports. Every fixture lives in a mkdtemp dir
 * so no test ever touches the real `$HOME`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { FrameDecoder, encodeFrame, type CompanionTransport } from '@vexel/protocol'
import type { WorkspaceRecord } from '@vexel/core'

export function tempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

/** A workspace with a couple of readable files and one denied extension. */
export function makeWorkspace(prefix = 'vexel-companion-ws-'): {
  root: string
  record: WorkspaceRecord
} {
  const root = tempDir(prefix)
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'index.ts'), 'export const answer = 42\n')
  fs.writeFileSync(path.join(root, 'README.md'), '# fixture workspace\n')
  fs.writeFileSync(path.join(root, 'binary.exe'), 'not code\n')
  return {
    root,
    record: { id: 'ws-test', name: 'fixture', path: root },
  }
}

/** Init a real git repo with one commit and one uncommitted change. */
export function makeGitWorkspace(): { root: string; record: WorkspaceRecord } {
  const root = tempDir('vexel-companion-git-')
  fs.writeFileSync(path.join(root, 'a.txt'), 'committed line\n')
  const run = (args: string[]): void => {
    execFileSync('git', args, { cwd: root, stdio: 'ignore' })
  }
  run(['init', '-q'])
  run(['add', 'a.txt'])
  run(['commit', '-q', '-m', 'initial'])
  // Modify the tracked file so the worktree diff and the git.context
  // change counts carry real content (untracked files ride the notes).
  fs.writeFileSync(path.join(root, 'a.txt'), 'committed line\nmodified line\n')
  return { root, record: { id: 'ws-git', name: 'gitfixture', path: root } }
}

/** A skills root with one valid SKILL.md fixture. */
export function makeSkillsDir(): string {
  const dir = tempDir('vexel-companion-skills-')
  const skill = path.join(dir, 'fixture-skill')
  fs.mkdirSync(skill, { recursive: true })
  fs.writeFileSync(
    path.join(skill, 'SKILL.md'),
    '---\nname: fixture-skill\ndescription: A test skill\n---\n\nBody of the fixture skill.\n'
  )
  return dir
}

/**
 * In-memory frame transport pair (same wiring as the M65 example):
 * frames pushed to one side are delivered to the peer on a microtask.
 */
export function wiredPair(): [CompanionTransport, CompanionTransport] {
  const aListeners = new Set<(bytes: Uint8Array) => void>()
  const bListeners = new Set<(bytes: Uint8Array) => void>()
  const closes = new Set<() => void>()
  const make = (
    own: Set<(bytes: Uint8Array) => void>,
    peer: Set<(bytes: Uint8Array) => void>
  ): CompanionTransport => ({
    send(bytes) {
      const copy = new Uint8Array(bytes)
      queueMicrotask(() => {
        for (const fn of Array.from(peer)) fn(copy)
      })
    },
    onData(cb) {
      own.add(cb)
      return () => own.delete(cb)
    },
    onClose(cb) {
      closes.add(cb)
      return () => closes.delete(cb)
    },
    close() {
      // Deliver queued frames before the close event (a real socket flushes
      // buffered writes before emitting close; the microtask mirrors that).
      queueMicrotask(() => {
        for (const fn of Array.from(closes)) fn()
      })
    },
  })
  return [make(aListeners, bListeners), make(bListeners, aListeners)]
}

/** Collect the raw frames one side emits (for host-side unit assertions). */
export function frameRecorder(): {
  transport: CompanionTransport
  payloads: unknown[]
  push: (value: unknown) => void
  close: () => void
  isClosed: () => boolean
} {
  const listeners = new Set<(bytes: Uint8Array) => void>()
  const closeListeners = new Set<() => void>()
  const payloads: unknown[] = []
  const decoder = new FrameDecoder()
  let closed = false
  const transport: CompanionTransport = {
    send(bytes) {
      for (const payload of decoder.push(bytes)) {
        payloads.push(JSON.parse(new TextDecoder().decode(payload)) as unknown)
      }
    },
    onData(cb) {
      listeners.add(cb)
      return () => listeners.delete(cb)
    },
    onClose(cb) {
      closeListeners.add(cb)
      return () => closeListeners.delete(cb)
    },
    close() {
      closed = true
      for (const fn of Array.from(closeListeners)) fn()
    },
  }
  return {
    transport,
    payloads,
    push(value: unknown) {
      const bytes = encodeFrame(new TextEncoder().encode(JSON.stringify(value)))
      for (const fn of Array.from(listeners)) fn(bytes)
    },
    close() {
      transport.close()
    },
    isClosed: () => closed,
  }
}
