import { describe, expect, it } from 'vitest'

import { CATALOG, PROTOCOL_VERSION, methodByWireType } from '../src/catalog'

/**
 * M2 (milestones/M2.md) — message catalogue v1:
 *   "Define message catalogue v1: skills.list, skills.search, skills.install,
 *    skills.remove, fs.browse, fs.read, fs.write, fs.pack, git.diff,
 *    format.code, bridge.health, settings.get/set."
 */
describe('protocol/catalog — message catalogue v1', () => {
  it('defines exactly the planned methods (M17 confirm/undo, M18 allowlist, M20 encrypted cache, M21 the fs-host seam, M23 the skills trust wire, M33 the notification centre wire, M76 the command runner)', () => {
    expect(Object.keys(CATALOG).sort()).toEqual(
      [
        // M105: the on-device AI capability layer (matrix, manager, run).
        'ai.capabilities',
        'ai.modelAct',
        'ai.models',
        'ai.run',
        // M123: the conversation branch tree (the background-computed flat
        // projection over the M108 captures — never turn bodies).
        'branches.tree',
        'bridge.health',
        'cache.get',
        'cache.put',
        // M81 (milestones/M81.md): the shadow-git checkpoint timeline —
        // snapshot / list / restore (dryRun = the diff preview) / prune.
        'checkpoint.list',
        'checkpoint.prune',
        'patch.pipeline.run',
        'patch.pipeline.status',
        'checkpoint.diff',
        'review.revertHunk',
        'review.stage',
        'checkpoint.restore',
        'checkpoint.snapshot',
        // M76 (milestones/M76.md): the opt-in command runner — the config
        // registry read and the by-name run over the workspace
        // .vexel/config.toml definitions.
        'commands.list',
        'commands.run',
        // RFC-0002: the companion tool-composition surface — plan (the
        // signed manifest in, run id + step summary out), step (the next
        // actionable step or the re-emitted human gate), confirm (the gate
        // answer), abort (fail-closed + the declared undo chain) and the
        // read-only status. Rides the `mcp` capability — no new one.
        'composition.plan',
        'composition.step',
        'composition.confirm',
        'composition.abort',
        'composition.status',
        // M106: the local embedding layer (model manager status, the
        // progress-bearing re-embed, the privacy reset).
        'embeddings.clear',
        'embeddings.reembed',
        'embeddings.status',
        'format.code',
        // M128 (milestones/M128.md): the knowledge sources — the
        // library rows, the provenance attach, the fused search and the
        // ingest/remove over the workspace store.
        'knowledge.attach',
        'knowledge.index',
        'knowledge.list',
        'knowledge.remove',
        'knowledge.search',
        // M127: the snippet library (query with content, save with the
        // duplicate verdict, panel/palette mutations, the v1 bundle sync).
        'snippets.act',
        'snippets.export',
        'snippets.import',
        'snippets.query',
        'snippets.save',
        'intake.capture',
        'errorLog.record',
        'errorLog.groups',
        'errorLog.clear',
        'devtools.attach',
        'driftPatch.status',
        'driftPatch.sync',
        'driftPatch.rollback',
        // M172: the opt-in aggregate metrics channel (default off; the
        // ONE egress is syncNow and it refuses without consent).
        'metrics.status',
        'metrics.setConsent',
        'metrics.record',
        'metrics.preview',
        'metrics.syncNow',
        'metrics.purge',
        'fs.browse',
        'fs.forget',
        'fs.list',
        'fs.pack',
        'fs.packLocal',
        'fs.pick',
        'fs.read',
        'fs.readLocal',
        'fs.status',
        'fs.undo',
        'fs.write',
        'fs.writeConfirm',
        'fs.writeLocal',
        // M17 (milestones/M17.md): the FS-Access half of the safe write
        // pipeline — the same plan → confirm → undo journey the bridge
        // rides, over the fs-host document (zero-server transport).
        'fs.writeLocalConfirm',
        'fs.writeLocalUndo',
        'git.diff',
        // M84 (milestones/M84.md): the git workflow surface — branch
        // creation from the task summary and the confirmed commit (hooks
        // visible, signing passthrough). Push has NO method on purpose.
        'git.branch',
        'git.commit',
        // M117 (milestones/M117.md): the answer grounding check — one code
        // block resolved against the M71 index and the declared root
        // manifests; non-blocking annotations under the 200 ms budget.
        'grounding.check',
        // M86 (milestones/M86.md): the OS keychain surface — set/delete
        // mutate the OS store behind the `secrets` capability, list
        // returns REFERENCES ONLY (never values), test probes reachability.
        'secret.delete',
        'secret.list',
        'secret.set',
        'secret.test',
        // M94: the opt-in prompt history (capture, search, panel mutations).
        'history.act',
        'history.capture',
        'history.query',
        // M108: the opt-in local thread library (capture/query/detail,
        // mutations, import/export, clear-all). M109 adds the ranked
        // search route (BM25 + optional semantic fusion, filters).
        // M110 adds the auto-label progress route (bounded batches over
        // the pending queue, the embeddings.reembed response shape).
        'library.act',
        'library.autolabel',
        'library.capture',
        'library.clear',
        'library.export',
        'library.import',
        'library.query',
        'library.search',
        // M80 (milestones/M80.md): the redacted tail window and the
        // snapshot attach compose over log-shaped workspace files.
        'logs.attach',
        'logs.tail',
        'library.thread',
        // M100 (milestones/M100.md): the live-context wire — subscribe,
        // unsubscribe, attach and the per-thread mute ride the `workspace`
        // capability alone (registry state is metadata only).
        'live.attach',
        'live.setMuted',
        'live.subscribe',
        'live.unsubscribe',
        'notify.history',
        'notify.push',
        // M51: parser-backed repair verification (the verified-syntax badge).
        // M72: code search from the composer (bridge route + companion wire).
        'repair.verify',
        'search.code',
        'workflow.run.clear',
        'workflow.run.get',
        'workflow.run.save',
        'rewrite.feedback',
        'rewrite.suggest',
        'secrets.allow',
        'settings.get',
        'settings.set',
        'skills.get',
        'skills.install',
        'skills.list',
        'skills.ref',
        'skills.remove',
        // M89 (milestones/M89.md): the skill editor save — planSkillSave
        // gated, v2-only.
        'skills.save',
        'skills.review',
        'skills.search',
        'skills.update',
        'skills.updateCheck',
        // M69 (milestones/M69.md): the companion auto-update surface —
        // status (public read), check (the signed-manifest decision) and
        // the confirmed apply (swap + restart + automatic rollback).
        'update.apply',
        'update.check',
        'update.status',
        // M118 (milestones/M118.md): the Verify action — one code block
        // typechecked/compiled/linted in an isolated temp workspace; the
        // badge vocabulary rides the response (timeout and unavailable
        // included), the real workspace is never touched.
        'verify.block',
        // M119 (milestones/M119.md): the package sanity check — the
        // suggested dependencies against lockfiles and the opt-in
        // registries, verdicts with evidence and safer alternatives;
        // the response names the mode (offline = zero registry calls).
        'packages.check',
        // M16 (milestones/M16.md): the workspace discovery route the
        // palette/popup picker rides (registered rows, never paths).
        'workspace.list',
      ].sort()
    )
  })

  it('maps catalog names to the legacy wire types', () => {
    const expected: Record<string, string> = {
      'skills.list': 'FETCH_SKILLS',
      'skills.search': 'SEARCH_REMOTE_SKILLS',
      'skills.install': 'INSTALL_REMOTE_SKILL',
      'skills.remove': 'REMOVE_LOCAL_SKILL',
      // M89 (milestones/M89.md): the skill editor save.
      'skills.save': 'SAVE_LOCAL_SKILL',
      'skills.review': 'REVIEW_LOCAL_SKILL',
      'skills.updateCheck': 'CHECK_SKILL_UPDATE',
      'skills.update': 'UPDATE_LOCAL_SKILL',
      'fs.browse': 'BROWSE_DIR',
      'fs.read': 'FETCH_FILE_CONTENT',
      'search.code': 'SEARCH_CODE',
      'fs.write': 'WRITE_FILE',
      'fs.pack': 'PACK_FOLDER',
      'git.diff': 'FETCH_GIT_DIFF',
      'secret.set': 'SECRET_SET',
      'secret.delete': 'SECRET_DELETE',
      'secret.list': 'SECRET_LIST',
      'secret.test': 'SECRET_TEST',
      'secrets.allow': 'ALLOW_SECRET',
      'format.code': 'FORMAT_CODE',
      'bridge.health': 'VEXEL_HEALTH',
      'settings.get': 'VEXEL_SETTINGS_GET',
      'settings.set': 'VEXEL_SETTINGS_SET',
    }
    for (const [name, wire] of Object.entries(expected)) {
      expect(CATALOG[name as keyof typeof CATALOG].type).toBe(wire)
    }
    expect(methodByWireType('FETCH_SKILLS')).toBe('skills.list')
    expect(methodByWireType('NOPE')).toBeUndefined()
  })

  it('every method carries a schema, size cap, timeout and idempotency flag', () => {
    for (const [name, def] of Object.entries(CATALOG)) {
      expect({ name, hasRequest: Boolean(def.request) }).toMatchObject({ hasRequest: true })
      expect({ name, hasResponse: Boolean(def.response) }).toMatchObject({ hasResponse: true })
      expect(def.maxBytes).toBeGreaterThan(0)
      expect(def.timeoutMs).toBeGreaterThan(0)
      expect(typeof def.idempotent).toBe('boolean')
    }
  })

  it('write-shaped methods are not idempotent and carry large caps', () => {
    expect(CATALOG['fs.write'].maxBytes).toBeGreaterThan(500 * 1024)
    expect(CATALOG['format.code'].maxBytes).toBeGreaterThan(500 * 1024)
    expect(CATALOG['fs.write'].idempotent).toBe(false)
    expect(CATALOG['skills.install'].idempotent).toBe(false)
    expect(CATALOG['fs.browse'].idempotent).toBe(true)
    expect(CATALOG['skills.install'].timeoutMs).toBeGreaterThan(60000)
  })

  it('M86 — the secret.* schemas validate and never carry values on reads', () => {
    expect(
      CATALOG['secret.set'].request.validate({ ref: 'secret://github/default', value: 'x' }).ok
    ).toBe(true)
    expect(CATALOG['secret.set'].request.validate({ ref: 'not-a-ref', value: 'x' }).ok).toBe(false)
    expect(
      CATALOG['secret.delete'].request.validate({ ref: 'secret://github/default', confirm: true })
        .ok
    ).toBe(true)
    expect(CATALOG['secret.list'].request.validate({}).ok).toBe(true)
    expect(CATALOG['secret.test'].request.validate({ ref: 'secret://github/default' }).ok).toBe(
      true
    )
    // set is the only method that ever receives a value; a value smuggled
    // into any response is DROPPED by validation (references only).
    const echoed = CATALOG['secret.set'].response.validate({
      ok: true,
      ref: 'secret://github/default',
      value: 'ghp_supersecret',
    })
    expect(echoed.ok).toBe(true)
    if (echoed.ok) expect(JSON.stringify(echoed.value)).not.toContain('ghp_supersecret')
    expect(CATALOG['secret.set'].idempotent).toBe(false)
    expect(CATALOG['secret.delete'].idempotent).toBe(false)
    expect(CATALOG['secret.list'].idempotent).toBe(true)
  })

  it('PROTOCOL_VERSION starts at 1', () => {
    expect(PROTOCOL_VERSION).toBe(1)
  })

  it('sample payloads validate against the request schemas', () => {
    expect(CATALOG['fs.browse'].request.validate({ dir: 'src', query: 'app' }).ok).toBe(true)
    expect(CATALOG['fs.browse'].request.validate({ dir: 3 }).ok).toBe(false)
    expect(CATALOG['format.code'].request.validate({ code: 'x=1', lang: 'py' }).ok).toBe(true)
    expect(CATALOG['format.code'].request.validate({ lang: 'py' }).ok).toBe(false)
    expect(CATALOG['skills.install'].request.validate({ repo: 'a/b' }).ok).toBe(true)
    expect(CATALOG['fs.write'].request.validate({ relPath: 'a.ts', content: 'x' }).ok).toBe(true)
    expect(CATALOG['bridge.health'].request.validate({}).ok).toBe(true)
    expect(CATALOG['settings.get'].request.validate({ keys: ['a'] }).ok).toBe(true)
    expect(CATALOG['settings.set'].request.validate({ patch: { theme: 'dark' } }).ok).toBe(true)
  })

  it('settings methods are catalogue-complete but handler-deferred to M3/M4', () => {
    // M2 scopes the *wire* (schemas + types); storage-backed handlers land
    // with the versioned storage layer (M3) and settings system (M4).
    expect(CATALOG['settings.get'].deferHandler).toBe(true)
    expect(CATALOG['settings.set'].deferHandler).toBe(true)
    for (const [name, def] of Object.entries(CATALOG)) {
      if (name === 'settings.get' || name === 'settings.set') continue
      const deferHandler = (def as { deferHandler?: boolean }).deferHandler ?? false
      expect({ name, deferHandler }).toMatchObject({
        deferHandler: false,
      })
    }
  })

  it('M110: the autolabel route validates the progress table and the provenance fields', () => {
    // The progress response (the embeddings.reembed shape the panel
    // re-invokes until complete).
    expect(
      CATALOG['library.autolabel'].response.validate({
        ok: true,
        titled: 1,
        summarized: 2,
        tagged: 3,
        done: 3,
        total: 3,
        percent: 100,
        complete: true,
      }).ok
    ).toBe(true)
    expect(
      CATALOG['library.autolabel'].response.validate({
        ok: true,
        titled: 0,
        summarized: 0,
        tagged: 0,
        done: 1,
        total: 2,
        percent: 50,
        complete: false,
        reason: 'cancelled',
      }).ok
    ).toBe(true)
    expect(CATALOG['library.autolabel'].request.validate({ limit: 8 }).ok).toBe(true)
    expect(CATALOG['library.autolabel'].request.validate({ limit: 'eight' }).ok).toBe(false)
    // The M110 provenance vocabulary on the query thread rows — additive
    // optional fields; M108 payloads without them keep validating.
    const threadRow = {
      id: 'lib-1',
      title: 'T',
      capturedAt: 1,
      updatedAt: 1,
      tags: [],
      pinned: false,
      archived: false,
      turnCount: 0,
      sizeBytes: 0,
    }
    expect(CATALOG['library.query'].response.validate({ threads: [threadRow] }).ok).toBe(true)
    expect(
      CATALOG['library.query'].response.validate({
        threads: [
          {
            ...threadRow,
            titleProvenance: 'auto',
            summary: 'S',
            summaryProvenance: null,
            autoTags: ['a'],
            tagsProvenance: 'edited',
          },
        ],
      }).ok
    ).toBe(true)
    expect(
      CATALOG['library.query'].response.validate({
        threads: [{ ...threadRow, titleProvenance: 'forged' }],
      }).ok
    ).toBe(false)
  })

  it('M113: the rewrite routes validate the suggestion shape and the feedback verdicts', () => {
    // The suggestion response — findings/rationale slugs, the diff lines,
    // and the rewritten text the content script applies ONLY on accept.
    expect(
      CATALOG['rewrite.suggest'].response.validate({
        ok: true,
        changed: true,
        findings: ['missing-goal', 'missing-output'],
        rationale: ['missing-goal', 'missing-output'],
        rewritten: 'Goal:\nDo the thing.',
        diff: [
          { kind: 'removed', text: 'Do the thing.' },
          { kind: 'added', text: 'Goal:' },
          { kind: 'added', text: 'Do the thing.' },
        ],
      }).ok
    ).toBe(true)
    expect(
      CATALOG['rewrite.suggest'].response.validate({
        ok: true,
        changed: false,
        findings: [],
        rationale: [],
        diff: [],
      }).ok
    ).toBe(true)
    expect(CATALOG['rewrite.suggest'].request.validate({ text: 'p' }).ok).toBe(true)
    expect(CATALOG['rewrite.suggest'].request.validate({ text: '' }).ok).toBe(false)
    // The feedback verdict — finding CODES only, never prompt text. (The
    // empty-codes case is refused at the HANDLER level — the schema is a
    // plain array; the route comment pins that gate.)
    expect(
      CATALOG['rewrite.feedback'].request.validate({
        codes: ['missing-goal'],
        accepted: false,
      }).ok
    ).toBe(true)
    expect(
      CATALOG['rewrite.feedback'].request.validate({ codes: 'missing-goal', accepted: true }).ok
    ).toBe(false)
  })
})
