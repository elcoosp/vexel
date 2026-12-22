/**
 * protocol/catalog — message catalogue v1 and the wire-type mapping.
 *
 * M2 (milestones/M2.md): "Define message catalogue v1: skills.list,
 * skills.search, skills.install, skills.remove, fs.browse, fs.read, fs.write,
 * fs.pack, git.diff, format.code, bridge.health, settings.get/set."
 *
 * Wire compatibility: every message keeps its legacy `type` key (the string
 * the old background switch dispatched on) plus a `vsn` protocol-version
 * field, so an updated background worker can still talk to a not-yet-reloaded
 * content script during extension updates (capabilities handshake via
 * `bridge.health`).
 *
 * Scope note: `settings.get/set` are catalogue-complete (schemas + types) but
 * their storage-backed handlers are deferred to the versioned storage layer
 * (M3) and the settings system (M4); the router answers them with INTERNAL
 * until those milestones register handlers.
 */

import { s } from './schema.ts'
import type { Schema } from './schema.ts'

export const PROTOCOL_VERSION = 1

const SkillWarningSchema = s.object({
  rule: s.string(),
  severity: s.union(s.literal('info'), s.literal('warn'), s.literal('critical')),
  path: s.string(),
  line: s.number(),
  excerpt: s.string(),
  message: s.string(),
})

const SkillReceiptSchema = s.object({
  repo: s.string(),
  commit: s.string(),
  treeHash: s.string(),
  reviewedAt: s.optional(s.union(s.string(), s.literal(null))),
})

/**
 * M33 (milestones/M33.md): the notification kind vocabulary. Nested unions
 * (the DSL's variadic cap is four branches) still widen to the same
 * five-literal set for both the validator and the inferred wire type.
 */
const NotifyKindSchema = s.union(
  s.union(s.literal('info'), s.literal('success'), s.literal('warning')),
  s.literal('error'),
  s.literal('progress')
)

/**
 * M24 (milestones/M24.md): the list payload is metadata + lengths only —
 * "List endpoint returns metadata + lengths; content and references
 * fetched on demand". Reference files ride as {relPath, length} pairs
 * with no content (PERF-06: the old payload tripled).
 */
const SkillMetaSchema = s.object({
  id: s.string(),
  name: s.string(),
  description: s.optional(s.string()),
  smartLength: s.optional(s.number()),
  fullLength: s.optional(s.number()),
  refCount: s.optional(s.number()),
  refMeta: s.optional(
    s.array(
      s.object({
        relPath: s.string(),
        length: s.number(),
      })
    )
  ),
  sourceRepo: s.optional(s.string()),
  installs: s.optional(s.union(s.string(), s.number())),
  // M23 (milestones/M23.md): quarantine state — an unreviewed skill is
  // searchable (id/name/description/warnings) but carries NO content fields
  // (withheld server-side until the explicit review verdict).
  quarantined: s.optional(s.boolean()),
  warnings: s.optional(s.array(SkillWarningSchema)),
  receipt: s.optional(SkillReceiptSchema),
})

/**
 * The on-demand record (`skills.get`, M24): the full skill with the
 * smart/full split, reference contents and the verbatim review main file.
 * Quarantine semantics are enforced server-side (M23).
 */
const SkillSummarySchema = s.object({
  id: s.string(),
  name: s.string(),
  description: s.optional(s.string()),
  smartContent: s.optional(s.string()),
  smartLength: s.optional(s.number()),
  fullContent: s.optional(s.string()),
  fullLength: s.optional(s.number()),
  refCount: s.optional(s.number()),
  refs: s.optional(
    s.array(
      s.object({
        relPath: s.string(),
        content: s.string(),
        length: s.number(),
      })
    )
  ),
  sourceRepo: s.optional(s.string()),
  installs: s.optional(s.union(s.string(), s.number())),
  // M23 (milestones/M23.md): quarantine state — an unreviewed skill is
  // searchable (id/name/description/warnings) but carries NO content fields
  // (withheld server-side until the explicit review verdict).
  quarantined: s.optional(s.boolean()),
  reviewMainContent: s.optional(s.string()),
  warnings: s.optional(s.array(SkillWarningSchema)),
  receipt: s.optional(SkillReceiptSchema),
})

const RemoteSkillSchema = s.object({
  id: s.string(),
  name: s.string(),
  repo: s.string(),
  installs: s.optional(s.string()),
  description: s.optional(s.string()),
  // M90 (milestones/M90.md): the provenance badge fields — verified only
  // under a valid publisher manifest, invalid when one failed, and the
  // source the row came from. Optional: the single-registry responses
  // and older bridges never set them.
  verification: s.optional(s.union(s.literal('verified'), s.literal('invalid'))),
  publisher: s.optional(s.string()),
  sourceId: s.optional(s.string()),
})

const BrowseEntrySchema = s.object({
  name: s.string(),
  relPath: s.string(),
  isDir: s.boolean(),
})

const FormatDiagnosticSchema = s.object({
  tool: s.string(),
  line: s.optional(s.number()),
  column: s.optional(s.number()),
  message: s.string(),
})

/**
 * M18: the masked secret-scan report the bridge attaches to outbound
 * context documents (fs.read / fs.pack / git.diff) in warn/redact modes.
 * Previews are masked server-side — the wire never carries the secret.
 */
const SecretsReportSchema = s.object({
  mode: s.string(),
  redacted: s.optional(s.boolean()),
  findings: s.array(
    s.object({
      ruleId: s.string(),
      line: s.number(),
      col: s.number(),
      preview: s.string(),
      length: s.number(),
    })
  ),
})

export interface MethodDef {
  /** Legacy wire key the message carries in its `type` field. */
  type: string
  request: Schema<unknown>
  response: Schema<unknown>
  /** JSON payload size cap enforced by the router (bytes). */
  maxBytes: number
  /** Client-side timeout budget; larger than the handler's internal timeouts. */
  timeoutMs: number
  /** Safe to re-send automatically after a timeout. */
  idempotent: boolean
  /** True when the wire is defined in v1 but the handler lands in M3/M4. */
  deferHandler?: boolean
}

export const CATALOG = {
  'skills.list': {
    type: 'FETCH_SKILLS',
    request: s.object({}),
    response: s.object({
      skills: s.array(SkillMetaSchema),
      count: s.optional(s.number()),
      skillsDir: s.optional(s.string()),
    }),
    maxBytes: 4096,
    timeoutMs: 12000,
    idempotent: true,
  },
  // M24 (milestones/M24.md): content fetched on demand, one skill at a time.
  'skills.get': {
    type: 'GET_SKILL',
    request: s.object({ id: s.string().min(1).max(200) }),
    response: s.object({ skill: s.optional(SkillSummarySchema) }),
    maxBytes: 2048,
    timeoutMs: 12000,
    idempotent: true,
  },
  // M24: one reference file of one skill, fetched on demand (lazy refs).
  'skills.ref': {
    type: 'GET_SKILL_REF',
    request: s.object({ id: s.string().min(1).max(200), path: s.string().min(1).max(300) }),
    response: s.object({
      ref: s.optional(
        s.object({
          relPath: s.string(),
          content: s.string(),
          length: s.number(),
        })
      ),
    }),
    maxBytes: 2048,
    timeoutMs: 12000,
    idempotent: true,
  },
  'skills.search': {
    type: 'SEARCH_REMOTE_SKILLS',
    request: s.object({ query: s.string().min(1).max(200) }),
    // M90: the multi-registry response carries the badge fields —
    // `fromCache` names the sources served from the offline cache ("Offline
    // search returns cached results with a badge.") and `degraded` names
    // every source-specific failure ("Errors are specific, never an empty
    // list."). Optional, so pre-M90 bridges stay compatible.
    response: s.object({
      skills: s.array(RemoteSkillSchema),
      fromCache: s.optional(s.array(s.string())),
      degraded: s.optional(
        s.array(
          s.object({
            sourceId: s.string(),
            code: s.string(),
            message: s.string(),
          })
        )
      ),
    }),
    maxBytes: 2048,
    timeoutMs: 12000,
    idempotent: true,
  },
  'skills.install': {
    type: 'INSTALL_REMOTE_SKILL',
    request: s.object({
      repo: s.string().min(1).max(300),
      name: s.optional(s.string().max(120)),
    }),
    response: s.object({
      ok: s.boolean(),
      output: s.optional(s.string()),
      error: s.optional(s.string()),
      // M23: installs are born quarantined — the review payload feeds the
      // review dialog (content + warning rule list + file list).
      review: s.optional(
        s.object({
          id: s.string(),
          repo: s.string(),
          commit: s.string(),
          treeHash: s.string(),
          quarantined: s.boolean(),
          files: s.array(s.string()),
          mainContent: s.string(),
          warnings: s.array(
            s.object({
              rule: s.string(),
              severity: s.union(s.literal('info'), s.literal('warn'), s.literal('critical')),
              path: s.string(),
              line: s.number(),
              excerpt: s.string(),
              message: s.string(),
            })
          ),
        })
      ),
    }),
    maxBytes: 4096,
    timeoutMs: 70000,
    idempotent: false,
  },
  'skills.remove': {
    type: 'REMOVE_LOCAL_SKILL',
    request: s.object({
      id: s.string().min(1).max(120),
      dir: s.optional(s.string().max(500)),
    }),
    response: s.object({
      ok: s.boolean(),
      error: s.optional(s.string()),
    }),
    maxBytes: 2048,
    timeoutMs: 40000,
    idempotent: false,
  },
  // M89 (milestones/M89.md): the skill editor save — "Save to workspace
  // `.vexel/skills` or user dir via companion." The draft rides the SAME
  // planSkillSave gate the companion CLI uses: "Invalid skills cannot be
  // saved without override." A refusal carries the validator's codes
  // (VIOLATIONS) or the path-safety reason (PATH, never overridable).
  'skills.save': {
    type: 'SAVE_LOCAL_SKILL',
    request: s.object({
      raw: s
        .string()
        .min(1)
        .max(64 * 1024),
      force: s.optional(s.boolean()),
    }),
    response: s.object({
      ok: s.boolean(),
      relPath: s.optional(s.string()),
      error: s.optional(s.string()),
      code: s.optional(s.string()),
    }),
    maxBytes: 64 * 1024,
    timeoutMs: 40000,
    idempotent: false,
  },
  // M23 (milestones/M23.md): the explicit review verdict and the
  // show-diff-first update flow ("never auto-update").
  'skills.review': {
    type: 'REVIEW_LOCAL_SKILL',
    request: s.object({
      id: s.string().min(1).max(120),
      dir: s.optional(s.string().max(500)),
      decision: s.union(s.literal('trust'), s.literal('reject')),
    }),
    response: s.object({
      ok: s.boolean(),
      error: s.optional(s.string()),
    }),
    maxBytes: 2048,
    timeoutMs: 40000,
    idempotent: false,
  },
  'skills.updateCheck': {
    type: 'CHECK_SKILL_UPDATE',
    request: s.object({
      id: s.string().min(1).max(120),
      dir: s.optional(s.string().max(500)),
    }),
    response: s.object({
      ok: s.boolean(),
      upToDate: s.optional(s.boolean()),
      installedCommit: s.optional(s.string()),
      latestCommit: s.optional(s.string()),
      diff: s.optional(s.string()),
      changedFiles: s.optional(s.array(s.string())),
      error: s.optional(s.string()),
    }),
    maxBytes: 2048,
    timeoutMs: 70000,
    idempotent: true,
  },
  'skills.update': {
    type: 'UPDATE_LOCAL_SKILL',
    request: s.object({
      id: s.string().min(1).max(120),
      dir: s.optional(s.string().max(500)),
    }),
    response: s.object({
      ok: s.boolean(),
      error: s.optional(s.string()),
      review: s.optional(
        s.object({
          id: s.string(),
          repo: s.string(),
          commit: s.string(),
          treeHash: s.string(),
          quarantined: s.boolean(),
          files: s.array(s.string()),
          mainContent: s.string(),
          warnings: s.array(
            s.object({
              rule: s.string(),
              severity: s.union(s.literal('info'), s.literal('warn'), s.literal('critical')),
              path: s.string(),
              line: s.number(),
              excerpt: s.string(),
              message: s.string(),
            })
          ),
        })
      ),
    }),
    maxBytes: 2048,
    timeoutMs: 70000,
    idempotent: false,
  },
  'fs.browse': {
    type: 'BROWSE_DIR',
    // M16: the picker's selection rides `ws` — the daemon resolves it
    // through the FsGuard like every other fs route (absent = first
    // workspace, the single-root back-compat).
    request: s.object({
      dir: s.string().max(1024),
      query: s.optional(s.string().max(200)),
      ws: s.optional(s.string().max(200)),
    }),
    response: s.object({
      ok: s.optional(s.boolean()),
      rootLabel: s.optional(s.string()),
      dir: s.optional(s.string()),
      entries: s.optional(s.array(BrowseEntrySchema)),
      missingDir: s.optional(s.boolean()),
      error: s.optional(s.string()),
    }),
    maxBytes: 4096,
    timeoutMs: 12000,
    idempotent: true,
  },
  'fs.read': {
    type: 'FETCH_FILE_CONTENT',
    request: s.object({
      relPath: s.string().min(1).max(1024),
      ws: s.optional(s.string().max(200)),
    }),
    response: s.object({
      relPath: s.string(),
      name: s.string(),
      content: s.string(),
      length: s.optional(s.number()),
      // M18: the masked secret-scan report (warn/redact; absent when clean
      // or when the bridge runs off/block — block answers an error).
      secrets: s.optional(SecretsReportSchema),
      error: s.optional(s.string()),
    }),
    maxBytes: 2048,
    timeoutMs: 12000,
    idempotent: true,
  },
  'search.code': {
    // M72 (milestones/M72.md): "Add `@search:` and `@symbol:` context
    // providers with live results, previews and one-click attach of
    // matches with surrounding lines." One query returns all three palette
    // result groups (files, symbols, matches) from the ONE core engine
    // (runCodeSearch) behind POST /v1/search/code; the snippets carry
    // accurate 1-based line ranges and the truncated flag rides the
    // refinement hint.
    // M107 (milestones/M107.md): mode `semantic` rides the SAME method —
    // the hybrid engine (core/runSemanticSearch) fuses the transport's
    // lexical ranks (the companion's M71 trigram index / the bridge's path
    // fuzzy) with chunk-level embedding cosine through reciprocal rank
    // fusion; semantic matches carry the per-source `explanation` and the
    // best `chunk` (symbol + line range) the row and the pack render.
    type: 'SEARCH_CODE',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      dir: s.optional(s.string().max(1024)),
      q: s.string().min(1).max(500),
      mode: s.optional(s.union(s.literal('text'), s.literal('symbol'), s.literal('semantic'))),
      regex: s.optional(s.boolean()),
      caseSensitive: s.optional(s.boolean()),
      wholeWord: s.optional(s.boolean()),
      include: s.optional(s.array(s.string().max(200))),
      exclude: s.optional(s.array(s.string().max(200))),
      context: s.optional(s.number()),
      limit: s.optional(s.number()),
      maxMatchesPerFile: s.optional(s.number()),
      maxScans: s.optional(s.number()),
    }),
    response: s.object({
      ok: s.optional(s.boolean()),
      dir: s.optional(s.string()),
      q: s.string(),
      mode: s.union(s.literal('text'), s.literal('symbol')),
      pattern: s.string(),
      files: s.array(s.object({ relPath: s.string(), score: s.number() })),
      symbols: s.array(
        s.object({
          relPath: s.string(),
          name: s.string(),
          kind: s.string(),
          line: s.number(),
          signature: s.string(),
          score: s.number(),
          startLine: s.number(),
          endLine: s.number(),
          snippet: s.string(),
        })
      ),
      matches: s.array(
        s.object({
          relPath: s.string(),
          line: s.number(),
          endLine: s.number(),
          col: s.number(),
          lines: s.array(s.number()),
          snippet: s.string(),
          omittedBefore: s.optional(s.number()),
          omittedAfter: s.optional(s.number()),
          // M107: the hybrid explanation ("sem #1 — best chunk `runCodeSearch`
          // L214–L268") and the best chunk reference the semantic mode adds.
          explanation: s.optional(s.string()),
          chunk: s.optional(
            s.object({
              startLine: s.number(),
              endLine: s.number(),
              symbol: s.optional(s.union(s.string(), s.literal(null))),
              kind: s.optional(s.union(s.string(), s.literal(null))),
            })
          ),
          secretFindings: s.optional(
            s.array(
              s.object({
                ruleId: s.string(),
                line: s.number(),
                col: s.number(),
                preview: s.string(),
                length: s.number(),
              })
            )
          ),
        })
      ),
      truncated: s.boolean(),
      scans: s.number(),
      refinementHint: s.optional(s.string()),
      error: s.optional(s.string()),
    }),
    maxBytes: 4 * 1024 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'knowledge.list': {
    // M128 (milestones/M128.md): "Index and attach local documents (PDF,
    // Markdown, HTML, DOCX, EPUB) using companion-side extractors with
    // chunking and semantic retrieval." The library rows — one per stored
    // document, metadata only (the M24 lazy-content discipline: the
    // palette rows carry no chunk text; attach fetches it on demand).
    // Gated on the features.knowledge kill switch like every knowledge.*
    // route; the store lives in the workspace's .vexel/knowledge.sqlite3.
    type: 'KNOWLEDGE_LIST',
    request: s.object({
      ws: s.optional(s.string().max(200)),
    }),
    response: s.object({
      ok: s.boolean(),
      docs: s.array(
        s.object({
          relPath: s.string().max(1024),
          format: s.union(
            s.union(
              s.union(s.literal('markdown'), s.literal('html')),
              s.union(s.literal('epub'), s.literal('docx'))
            ),
            s.union(s.literal('pdf'), s.literal('text'))
          ),
          title: s.union(s.string().max(300), s.literal(null)),
          sizeBytes: s.number(),
          sectionCount: s.number(),
          chunkCount: s.number(),
          indexedAt: s.number(),
        })
      ),
    }),
    maxBytes: 256 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'knowledge.attach': {
    // M128: "Attach selected chunks with provenance." Default: the
    // document's leading chunks (bounded by the core attach caps — the
    // natural "attach this document, trimmed" semantic); explicit
    // chunkIds select exact chunks (the knowledge.search rows carry them).
    // Every block answers with its citation string; the composer block
    // renderer fences the text collision-safely (the M47 fence).
    type: 'KNOWLEDGE_ATTACH',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      path: s.string().min(1).max(1024),
      chunkIds: s.optional(s.array(s.number())),
      maxChunks: s.optional(s.number()),
    }),
    response: s.object({
      ok: s.boolean(),
      refused: s.optional(s.string()),
      blocks: s.array(
        s.object({
          citation: s.string().max(600),
          text: s.string().max(65536),
        })
      ),
      citations: s.array(s.string().max(600)),
    }),
    maxBytes: 1024 * 1024,
    timeoutMs: 30000,
    idempotent: true,
  },
  'knowledge.search': {
    // M128: "chunking and semantic retrieval" — the fused search over the
    // stored chunks (the semantic leg rides the M106 quantized vectors,
    // the lexical leg the core trigram overlap). The hits carry their
    // chunkId for the explicit attach path plus the full provenance.
    type: 'KNOWLEDGE_SEARCH',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      q: s.string().min(1).max(500),
      limit: s.optional(s.number()),
      mode: s.optional(s.union(s.literal('auto'), s.literal('semantic'), s.literal('text'))),
    }),
    response: s.object({
      ok: s.boolean(),
      hits: s.array(
        s.object({
          chunkId: s.number(),
          relPath: s.string().max(1024),
          chunkIndex: s.number(),
          headingPath: s.array(s.string().max(300)),
          page: s.union(s.number(), s.literal(null)),
          text: s.string().max(8192),
          semantic: s.number(),
          lexical: s.number(),
          score: s.number(),
        })
      ),
    }),
    maxBytes: 1024 * 1024,
    timeoutMs: 15000,
    idempotent: true,
  },
  'knowledge.index': {
    // M128: ingest one workspace document — read through the M16 guard,
    // gate-checked (planKnowledgeIngest refuses before extraction), then
    // extracted (bridge extractors), chunked and embedded (M106 engine)
    // into the workspace store.
    type: 'KNOWLEDGE_INDEX',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      path: s.string().min(1).max(1024),
    }),
    response: s.object({
      ok: s.boolean(),
      refused: s.optional(s.string()),
      changed: s.optional(s.boolean()),
      chunks: s.optional(s.number()),
      removed: s.optional(s.boolean()),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 60000,
    idempotent: false,
  },
  'knowledge.remove': {
    // M128: drop one document and its derived chunks from the store.
    type: 'KNOWLEDGE_REMOVE',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      path: s.string().min(1).max(1024),
    }),
    response: s.object({
      ok: s.boolean(),
      removed: s.boolean(),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  'commands.list': {
    // M76 (milestones/M76.md): "Commands defined only in trusted
    // `.vexel/config.toml` (name, argv array, cwd, env allowlist, timeout)."
    // The registry read — the runner UI lists the definitions with their
    // allowlist flag; running is the separate gated call below.
    type: 'LIST_COMMANDS',
    request: s.object({
      ws: s.optional(s.string().max(200)),
    }),
    response: s.object({
      ws: s.optional(s.string()),
      commands: s.array(
        s.object({
          name: s.string().max(64),
          argv: s.array(s.string().max(4096)),
          cwd: s.optional(s.string().max(1024)),
          envKeys: s.array(s.string().max(120)),
          timeoutMs: s.number(),
          allowlisted: s.boolean(),
        })
      ),
      error: s.optional(s.string()),
    }),
    maxBytes: 256 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'commands.run': {
    // M76: "Run by name; no shell interpolation; arguments from AI text
    // never concatenated." The wire carries the NAME only — the argv comes
    // from the workspace config on the daemon side; the result carries the
    // bounded output streams, the exit status and the duration.
    type: 'RUN_COMMAND',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      name: s.string().min(1).max(64),
    }),
    response: s.object({
      ok: s.boolean(),
      name: s.optional(s.string()),
      ws: s.optional(s.string()),
      status: s.optional(s.string()),
      exitCode: s.optional(s.number()),
      signal: s.optional(s.string()),
      stdout: s.optional(s.string()),
      stderr: s.optional(s.string()),
      truncated: s.optional(s.boolean()),
      durationMs: s.optional(s.number()),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 3 * 1024 * 1024,
    timeoutMs: 620_000,
    idempotent: false,
  },
  'logs.tail': {
    // M80 (milestones/M80.md): "Tail service with rotation handling and
    // backpressure" + "Filters: level, regex, time window, dedupe repeated
    // lines". The window crosses the wire already redacted — the core M80
    // pass (the M18 engine + basic PII, ADR 0071) runs before the
    // response leaves the daemon. `cursor` is the byte offset the previous
    // response reported (0 = the whole file).
    type: 'TAIL_LOG',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      path: s.string().min(1).max(1024),
      cursor: s.optional(s.number()),
      levels: s.optional(s.array(s.string().max(10))),
      regex: s.optional(s.string().max(500)),
      sinceMs: s.optional(s.number()),
      untilMs: s.optional(s.number()),
      dedupe: s.optional(s.boolean()),
      maxLines: s.optional(s.number()),
      maxBytes: s.optional(s.number()),
    }),
    response: s.object({
      ok: s.boolean(),
      ws: s.optional(s.string()),
      path: s.optional(s.string()),
      cursor: s.optional(s.number()),
      size: s.optional(s.number()),
      rotated: s.optional(s.boolean()),
      healedPartial: s.optional(s.boolean()),
      records: s.optional(
        s.array(
          s.object({
            line: s.number(),
            tsMs: s.optional(s.number()),
            level: s.string().max(10),
            text: s.string().max(16384),
            count: s.optional(s.number()),
            lastLine: s.optional(s.number()),
            lastTsMs: s.optional(s.number()),
          })
        )
      ),
      dedupedLines: s.optional(s.number()),
      secretRedactions: s.optional(s.number()),
      piiRedactions: s.optional(s.number()),
      truncated: s.optional(s.boolean()),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 512 * 1024,
    timeoutMs: 10_000,
    idempotent: false,
  },
  'logs.attach': {
    // M80: "Snapshot attach with summary header (time range, counts)" —
    // the composed, budget-metered payload (the M78 attach discipline:
    // redact structurally, meter with the M42 estimator, shrink by
    // dropping the OLDEST records, honest withinBudget verdict).
    type: 'ATTACH_LOG_TAIL',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      path: s.string().min(1).max(1024),
      cursor: s.optional(s.number()),
      levels: s.optional(s.array(s.string().max(10))),
      regex: s.optional(s.string().max(500)),
      sinceMs: s.optional(s.number()),
      untilMs: s.optional(s.number()),
      dedupe: s.optional(s.boolean()),
      maxLines: s.optional(s.number()),
      budgetTokens: s.optional(s.number()),
    }),
    response: s.object({
      ok: s.boolean(),
      ws: s.optional(s.string()),
      path: s.optional(s.string()),
      payload: s.optional(s.string()),
      attachTokens: s.optional(s.number()),
      budgetTokens: s.optional(s.number()),
      withinBudget: s.optional(s.boolean()),
      summary: s.optional(
        s.object({
          totalLines: s.number(),
          keptLines: s.number(),
          firstTsMs: s.optional(s.number()),
          lastTsMs: s.optional(s.number()),
          byLevel: s.object({
            info: s.number(),
            warn: s.number(),
            error: s.number(),
            debug: s.number(),
            other: s.number(),
          }),
          droppedOldest: s.number(),
          dedupedLines: s.number(),
          secretRedactions: s.number(),
          piiRedactions: s.number(),
        })
      ),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 512 * 1024,
    timeoutMs: 10_000,
    idempotent: true,
  },
  'checkpoint.snapshot': {
    // M81 (milestones/M81.md): "Shadow repo in the companion state dir
    // using the workspace as work-tree; snapshot only tracked/allowed
    // files with size caps." Manual checkpoints ride this; the automatic
    // pre-run/pre-apply checkpoints are the daemon's own call with
    // `auto: true` (never a wire request).
    type: 'CHECKPOINT_SNAPSHOT',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      label: s.optional(s.string().max(200)),
    }),
    response: s.object({
      ok: s.boolean(),
      ws: s.optional(s.string()),
      entry: s.optional(
        s.object({
          id: s.string().max(200),
          ts: s.number(),
          files: s.number(),
          bytes: s.number(),
          label: s.optional(s.string()),
          droppedFiles: s.optional(s.number()),
        })
      ),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 120_000,
    idempotent: false,
  },
  'checkpoint.list': {
    type: 'CHECKPOINT_LIST',
    request: s.object({
      ws: s.optional(s.string().max(200)),
    }),
    response: s.object({
      ok: s.boolean(),
      ws: s.optional(s.string()),
      count: s.optional(s.number()),
      entries: s.optional(
        s.array(
          s.object({
            id: s.string().max(200),
            ts: s.number(),
            files: s.number(),
            bytes: s.number(),
            label: s.optional(s.string()),
            auto: s.optional(s.boolean()),
            pinned: s.optional(s.boolean()),
          })
        )
      ),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 64 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'checkpoint.restore': {
    // M81: "Timeline UI with diff and restore (full or per-file)" — the
    // dryRun IS the diff preview (the exact file set + byte counts the
    // restore writes); without dryRun the blobs are written verbatim.
    type: 'CHECKPOINT_RESTORE',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      id: s.string().min(1).max(200),
      paths: s.optional(s.array(s.string().max(1024))),
      dryRun: s.optional(s.boolean()),
    }),
    response: s.object({
      ok: s.boolean(),
      ws: s.optional(s.string()),
      plan: s.optional(
        s.object({
          id: s.string().max(200),
          mode: s.union(s.literal('full'), s.literal('files')),
          totalBytes: s.number(),
          files: s.array(s.object({ relPath: s.string().max(1024), bytes: s.number() })),
          requested: s.array(s.string().max(1024)),
        })
      ),
      restored: s.optional(s.number()),
      bytes: s.optional(s.number()),
      leftInPlace: s.optional(s.array(s.string().max(1024))),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 2 * 1024 * 1024,
    timeoutMs: 120_000,
    idempotent: false,
  },
  'checkpoint.prune': {
    // M81: "Retention policy and pruning" — the core retention budget
    // (count + age) with pin/unpin riding the same call.
    type: 'CHECKPOINT_PRUNE',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      maxCount: s.optional(s.number()),
      maxAgeDays: s.optional(s.number()),
      pin: s.optional(s.array(s.string().max(200))),
      unpin: s.optional(s.array(s.string().max(200))),
    }),
    response: s.object({
      ok: s.boolean(),
      ws: s.optional(s.string()),
      kept: s.optional(s.number()),
      dropped: s.optional(s.number()),
      entries: s.optional(
        s.array(
          s.object({
            id: s.string().max(200),
            ts: s.number(),
            files: s.number(),
            bytes: s.number(),
            label: s.optional(s.string()),
            auto: s.optional(s.boolean()),
            pinned: s.optional(s.boolean()),
          })
        )
      ),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 64 * 1024,
    timeoutMs: 120_000,
    idempotent: false,
  },
  'fs.write': {
    type: 'WRITE_FILE',
    // M16: the picker's selection rides the BRIDGE wire as the `ws` body
    // field; the catalogue now declares it (the v1 DSL infers optional
    // keys as true `?` keys since the M16 picker work).
    request: s.object({
      relPath: s.string().min(1).max(1024),
      content: s.string().max(513 * 1024),
      ws: s.optional(s.string().max(200)),
    }),
    response: s.object({
      ok: s.optional(s.boolean()),
      relPath: s.optional(s.string()),
      bytes: s.optional(s.number()),
      // M17 verdict wire: an overwrite answers needs-confirm with a plan id
      // and the unified diff preview; the confirm route applies it.
      status: s.optional(s.string()),
      planId: s.optional(s.string()),
      diff: s.optional(s.string()),
      mode: s.optional(s.string()),
      journalId: s.optional(s.string()),
      message: s.optional(s.string()),
      error: s.optional(s.string()),
    }),
    maxBytes: 640 * 1024,
    timeoutMs: 15000,
    idempotent: false,
  },
  'fs.writeConfirm': {
    type: 'CONFIRM_WRITE',
    // M17 (milestones/M17.md): "Overwriting an existing file always shows
    // a diff and requires confirmation." Applies the planned write.
    // M81: the companion reads an optional `ws` body field for the
    // automatic pre-apply checkpoint (absent ws = no checkpoint, the
    // daemon never guesses). It rode as a loose legacy body param because
    // the v1 DSL used to infer optional fields as REQUIRED keys; the M16
    // picker work fixed the inference (schema.ts InferObject), so the
    // selector is declared like on every other fs route.
    request: s.object({
      planId: s.string().min(1).max(120),
      ws: s.optional(s.string().max(200)),
    }),
    response: s.object({
      ok: s.boolean(),
      relPath: s.optional(s.string()),
      bytes: s.optional(s.number()),
      journalId: s.optional(s.string()),
      message: s.optional(s.string()),
      error: s.optional(s.string()),
    }),
    maxBytes: 4096,
    timeoutMs: 15000,
    idempotent: false,
  },
  'fs.undo': {
    type: 'UNDO_WRITE',
    // M17 (milestones/M17.md): "Undo restores bytes exactly."
    request: s.object({
      journalId: s.string().min(1).max(200),
      ws: s.optional(s.string().max(120)),
    }),
    response: s.object({
      ok: s.boolean(),
      relPath: s.optional(s.string()),
      restored: s.optional(s.string()),
      error: s.optional(s.string()),
    }),
    maxBytes: 4096,
    timeoutMs: 15000,
    idempotent: false,
  },
  'fs.pack': {
    type: 'PACK_FOLDER',
    // M16: the selection rides `ws` like fs.browse/fs.read.
    request: s.object({ relPath: s.string().max(1024), ws: s.optional(s.string().max(200)) }),
    response: s.object({
      ok: s.boolean(),
      folderName: s.optional(s.string()),
      fileCount: s.optional(s.number()),
      tokensEst: s.optional(s.number()),
      content: s.optional(s.string()),
      secrets: s.optional(SecretsReportSchema),
      error: s.optional(s.string()),
    }),
    maxBytes: 2048,
    timeoutMs: 12000,
    idempotent: true,
  },
  'git.diff': {
    type: 'FETCH_GIT_DIFF',
    // M16: the git runner resolves the work-tree through the same `ws`
    // selector (the pack/checkpoint routes share it).
    request: s.object({ dir: s.string().max(1024), ws: s.optional(s.string().max(200)) }),
    response: s.object({
      ok: s.boolean(),
      changedFiles: s.optional(s.number()),
      tokensEst: s.optional(s.number()),
      content: s.optional(s.string()),
      secrets: s.optional(SecretsReportSchema),
      error: s.optional(s.string()),
    }),
    maxBytes: 4096,
    timeoutMs: 12000,
    idempotent: true,
  },
  'secrets.allow': {
    // M18 (milestones/M18.md): add a justified, expiring allowlist entry
    // from the attach dialog's "never for this file" action. v2-only —
    // the legacy shim window does not grow new surface.
    type: 'ALLOW_SECRET',
    request: s.object({
      path: s.string().min(1).max(1024),
      rules: s.optional(s.array(s.string().max(80))),
      justification: s.string().min(1).max(500),
      ttlDays: s.optional(s.number()),
    }),
    response: s.object({
      ok: s.boolean(),
      entry: s.optional(
        s.object({
          pathGlob: s.string(),
          justification: s.string(),
          expiresAt: s.number(),
          rules: s.optional(s.array(s.string())),
        })
      ),
      error: s.optional(s.string()),
    }),
    maxBytes: 4096,
    timeoutMs: 8000,
    idempotent: false,
  },
  'cache.put': {
    // M20 (milestones/M20.md): "Thread cache: default off, TTL 7 d, AES-GCM
    // with a non-extractable key held in extension IndexedDB." The content
    // script hands the plaintext snapshot to the background here; the
    // background encrypts it through the offscreen vault document and only
    // the ciphertext envelope reaches chrome.storage. Plaintext never sits
    // in storage.
    type: 'CACHE_PUT',
    request: s.object({
      key: s.string().min(1).max(200),
      snapshot: s.object({
        prompt: s.string().max(65536),
        answerMarkdown: s.string().max(65536),
        turnCount: s.number(),
      }),
    }),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 160 * 1024,
    timeoutMs: 5000,
    idempotent: true,
  },
  'cache.get': {
    // M20: read path — the background decrypts the stored envelope through
    // the vault and answers the plaintext snapshot over the rpc wire only.
    // A missing, stale or undecryptable entry answers snapshot:null (the
    // preview card degrades to absent, never to an error).
    type: 'CACHE_GET',
    request: s.object({ key: s.string().min(1).max(200) }),
    response: s.object({
      snapshot: s.optional(
        s.object({
          prompt: s.string(),
          answerMarkdown: s.string(),
          turnCount: s.number(),
        })
      ),
    }),
    maxBytes: 160 * 1024,
    timeoutMs: 5000,
    idempotent: true,
  },
  'history.capture': {
    // M94 (milestones/M94.md): "Capture on send via adapter event; store
    // text and attachment descriptors (not content) by default." The
    // background is the gate: it re-checks the opt-in (default off) and
    // seals the plaintext through the vault — only the envelope reaches
    // chrome.storage.
    type: 'HISTORY_CAPTURE',
    request: s.object({
      text: s.string().min(1).max(40000),
      attachments: s.array(
        s.object({
          name: s.string().min(1).max(200),
          relPath: s.optional(s.string().max(512)),
          tokens: s.optional(s.number()),
        })
      ),
      reRunOfId: s.optional(s.string().max(64)),
    }),
    response: s.object({
      kind: s.string(),
      id: s.optional(s.string()),
    }),
    maxBytes: 160 * 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  'history.query': {
    // M94: search + list over the decrypted in-memory index. The plaintext
    // crosses the rpc wire only (extension-internal), never the page.
    type: 'HISTORY_QUERY',
    request: s.object({
      query: s.string().max(200),
      filter: s.union(s.literal('all'), s.literal('favorites')),
      limit: s.optional(s.number()),
    }),
    response: s.object({
      entries: s.array(
        s.object({
          id: s.string(),
          versions: s.array(s.object({ text: s.string(), at: s.number() })),
          attachments: s.array(
            s.object({
              name: s.string(),
              relPath: s.optional(s.string()),
              tokens: s.optional(s.number()),
            })
          ),
          favorite: s.boolean(),
          useCount: s.number(),
          createdAt: s.number(),
          lastUsedAt: s.number(),
        })
      ),
    }),
    maxBytes: 4 * 1024 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'history.act': {
    // M94: the panel's mutations — favorite toggle, delete, fork from a
    // version. Each act re-opens the store, mutates immutably and re-seals.
    type: 'HISTORY_ACT',
    request: s.object({
      id: s.string().min(1).max(64),
      action: s.union(
        s.literal('favorite'),
        s.literal('unfavorite'),
        s.literal('delete'),
        s.literal('fork')
      ),
      versionIndex: s.optional(s.number()),
    }),
    response: s.object({
      ok: s.boolean(),
      forkId: s.optional(s.string()),
    }),
    maxBytes: 64 * 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  'ai.capabilities': {
    // M105 (milestones/M105.md): the typed capability matrix —
    // "Capability detection with typed result (available|downloadable|
    // unavailable) per API and per browser." Metadata only; no opt-in gate
    // (the manager panel is how the user discovers the feature), the run
    // route below IS gated.
    type: 'AI_CAPABILITIES',
    request: s.object({}),
    response: s.object({
      apis: s.array(
        s.object({
          api: s.string(),
          state: s.string(),
          engine: s.string(),
        })
      ),
      fallback: s.boolean(),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'ai.models': {
    // M105: "Model manager UI: sizes, download, delete, storage usage,
    // verification by hash" — the manager panel's data route. Records are
    // metadata only (ids, labels, states, byte sizes, hashes); the models
    // themselves live in the browser's own storage or ship in the package.
    type: 'AI_MODELS',
    request: s.object({}),
    response: s.object({
      models: s.array(
        s.object({
          id: s.string(),
          kind: s.string(),
          api: s.optional(s.string()),
          label: s.string(),
          state: s.string(),
          bytes: s.optional(s.number()),
          sha256: s.optional(s.string()),
          updatedAt: s.number(),
        })
      ),
      usage: s.optional(s.object({ usage: s.number(), quota: s.number() })),
    }),
    maxBytes: 64 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'ai.modelAct': {
    // M105: the manager's mutations. "Downloads require explicit consent
    // and show size" — consent AND sizeDisplayed must both be true (the
    // pure table enforces both gates; the panel renders the size line).
    type: 'AI_MODEL_ACT',
    request: s.object({
      id: s.string().min(1).max(64),
      action: s.union(s.literal('download'), s.literal('remove'), s.literal('verify')),
      consent: s.optional(s.boolean()),
      sizeDisplayed: s.optional(s.boolean()),
    }),
    response: s.object({
      ok: s.boolean(),
      state: s.optional(s.string()),
      verdict: s.optional(s.string()),
      reason: s.optional(s.string()),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  'ai.run': {
    // M105: the unified run seam — "ai.run(task, input, opts) with
    // cancellation, streaming and timeouts." The background re-checks the
    // opt-in (ai.enabled, default off — DENIED otherwise), plans through
    // the pure table (governor, consent, degradation) and executes on the
    // native surface or the bundled local engine. On-device only: no
    // egress route exists behind this wire.
    type: 'AI_RUN',
    request: s.object({
      task: s.union(
        s.literal('summarize'),
        s.literal('write'),
        s.literal('rewrite'),
        s.literal('prompt')
      ),
      input: s.string().min(1).max(200000),
      streaming: s.optional(s.boolean()),
      timeoutMs: s.optional(s.number()),
    }),
    response: s.object({
      outcome: s.union(s.literal('done'), s.literal('degraded')),
      text: s.optional(s.string()),
      engine: s.optional(s.string()),
      reason: s.optional(s.string()),
    }),
    maxBytes: 1024 * 1024,
    timeoutMs: 35000,
    idempotent: false,
  },
  'library.capture': {
    // M108 (milestones/M108.md): "Capture on demand and optional
    // auto-capture per setting" over the M61 export turns. The background
    // is the gate: it re-checks the opt-in (`library.enabled`, default
    // off), dedupes by content hash and seals the plaintext through the
    // vault — only the envelope reaches chrome.storage.
    type: 'LIBRARY_CAPTURE',
    request: s.object({
      turns: s.array(
        s.object({
          id: s.string().min(1).max(120),
          prompt: s.union(s.string().max(40000), s.literal(null)),
          blocks: s.array(
            s.object({
              kind: s.union(
                // The DSL's typed unions cap at 4 branches — nest them.
                s.union(
                  s.literal('text'),
                  s.literal('heading'),
                  s.literal('code'),
                  s.literal('table')
                ),
                s.union(s.literal('list'), s.literal('citation'))
              ),
              text: s.string().max(40000),
              level: s.optional(s.number()),
              language: s.optional(s.union(s.string().max(40), s.literal(null))),
              href: s.optional(s.union(s.string().max(2048), s.literal(null))),
            })
          ),
          attachments: s.array(s.string().max(300)),
        })
      ),
      sourceUrl: s.optional(s.union(s.string().max(2048), s.literal(null))),
      modelLabel: s.optional(s.union(s.string().max(120), s.literal(null))),
      // M161 (milestones/M161.md): the captured site — the AdapterId
      // vocabulary, additive optional (M108 clients keep working). The
      // panel derives it from the ACTIVE adapter (the capture happens on
      // the page whose adapter is registered); null = an unknown origin.
      siteId: s.optional(s.union(s.string().max(40), s.literal(null))),
    }),
    response: s.object({
      ok: s.boolean(),
      refused: s.optional(s.string()),
      addedId: s.optional(s.string()),
      addedTitle: s.optional(s.string()),
      duplicates: s.number(),
    }),
    maxBytes: 8 * 1024 * 1024,
    timeoutMs: 30000,
    idempotent: false,
  },
  'library.query': {
    // M108: the panel's list route — thread SUMMARIES (no turn bodies) so
    // the list stays fast; the full thread rides `library.thread`.
    // M110 adds the optional provenance/label fields (the auto title/
    // summary/tags marker vocabulary: 'auto' | 'edited'; absence = the
    // M108 capture-derived state) — additive, M108 clients keep working.
    type: 'LIBRARY_QUERY',
    request: s.object({
      query: s.string().max(200),
      tag: s.optional(s.union(s.string().max(40), s.literal(null))),
      collection: s.optional(s.union(s.string().max(60), s.literal(null))),
      view: s.union(s.literal('all'), s.literal('pinned'), s.literal('archived')),
      // M161: the site dimension — exact AdapterId match, undefined = all
      // sites ("Unified search/filter by site.").
      siteId: s.optional(s.string().max(40)),
      limit: s.optional(s.number()),
    }),
    response: s.object({
      threads: s.array(
        s.object({
          id: s.string(),
          title: s.string(),
          capturedAt: s.number(),
          updatedAt: s.number(),
          sourceUrl: s.optional(s.union(s.string(), s.literal(null))),
          modelLabel: s.optional(s.union(s.string(), s.literal(null))),
          tags: s.array(s.string()),
          collection: s.optional(s.union(s.string(), s.literal(null))),
          pinned: s.boolean(),
          archived: s.boolean(),
          turnCount: s.number(),
          sizeBytes: s.number(),
          titleProvenance: s.optional(s.union(s.literal('auto'), s.literal('edited'))),
          summary: s.optional(s.union(s.string(), s.literal(null))),
          summaryProvenance: s.optional(
            s.union(s.union(s.literal('auto'), s.literal('edited')), s.literal(null))
          ),
          autoTags: s.optional(s.array(s.string())),
          tagsProvenance: s.optional(
            s.union(s.union(s.literal('auto'), s.literal('edited')), s.literal(null))
          ),
          // M161: the captured site (the panel badge input), additive.
          siteId: s.optional(s.union(s.string(), s.literal(null))),
        })
      ),
    }),
    maxBytes: 1024 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'library.thread': {
    // M108: one full thread (turns/blocks) for the panel's detail view.
    // M110 adds the optional provenance/label fields (see library.query).
    type: 'LIBRARY_THREAD',
    request: s.object({ id: s.string().min(1).max(64) }),
    response: s.object({
      thread: s.optional(
        s.object({
          id: s.string(),
          title: s.string(),
          capturedAt: s.number(),
          titleProvenance: s.optional(s.union(s.literal('auto'), s.literal('edited'))),
          summary: s.optional(s.union(s.string(), s.literal(null))),
          summaryProvenance: s.optional(
            s.union(s.union(s.literal('auto'), s.literal('edited')), s.literal(null))
          ),
          autoTags: s.optional(s.array(s.string())),
          tagsProvenance: s.optional(
            s.union(s.union(s.literal('auto'), s.literal('edited')), s.literal(null))
          ),
          turns: s.array(
            s.object({
              id: s.string(),
              prompt: s.union(s.string(), s.literal(null)),
              blocks: s.array(
                s.object({
                  kind: s.string(),
                  text: s.string(),
                  level: s.optional(s.number()),
                  language: s.optional(s.union(s.string(), s.literal(null))),
                  href: s.optional(s.union(s.string(), s.literal(null))),
                })
              ),
              attachments: s.array(s.string()),
            })
          ),
        })
      ),
    }),
    maxBytes: 4 * 1024 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'library.act': {
    // M108: the panel's mutations — pin/archive/delete/tag/untag/
    // collection/rename. Each act re-opens the store, mutates immutably
    // and re-seals.
    type: 'LIBRARY_ACT',
    request: s.object({
      id: s.string().min(1).max(64),
      action: s.union(
        // The DSL's typed unions cap at 4 branches — nest them.
        s.union(s.literal('pin'), s.literal('unpin'), s.literal('archive'), s.literal('unarchive')),
        s.union(s.literal('delete'), s.literal('tag'), s.literal('untag'), s.literal('collection')),
        s.literal('rename')
      ),
      value: s.optional(s.string().max(120)),
    }),
    response: s.object({
      ok: s.boolean(),
      tag: s.optional(s.union(s.string(), s.literal(null))),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  'library.export': {
    // M108: "Import/export JSON (M61) and Markdown" — the selected threads
    // (null = all) serialized as the `vexel.library/v1` bundle or one
    // Markdown document per thread.
    type: 'LIBRARY_EXPORT',
    request: s.object({
      ids: s.optional(s.array(s.string().max(64))),
      format: s.union(s.literal('json'), s.literal('markdown')),
    }),
    response: s.object({
      payload: s.string(),
      filename: s.string(),
    }),
    maxBytes: 16 * 1024 * 1024,
    timeoutMs: 30000,
    idempotent: true,
  },
  'library.import': {
    // M108: import from a `vexel.library/v1` bundle or the M61
    // `vexel.export/v1` document — both parsed fail-closed, deduped by
    // content hash, then sealed.
    type: 'LIBRARY_IMPORT',
    request: s.object({
      payload: s.string().min(1),
    }),
    response: s.object({
      ok: s.boolean(),
      reason: s.optional(s.string()),
      added: s.number(),
      duplicates: s.number(),
    }),
    maxBytes: 16 * 1024 * 1024,
    timeoutMs: 30000,
    idempotent: false,
  },
  'library.clear': {
    // M108 acceptance: "Clear-all removes everything." The store resets to
    // the empty sealed envelope (Forget-everything wipes the key entirely).
    type: 'LIBRARY_CLEAR',
    request: s.object({}),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  'library.autolabel': {
    // M110 (milestones/M110.md): "Generate concise titles, summaries and
    // tags for library threads with on-device models, always editable and
    // attributable." The background re-checks BOTH opt-ins (library.enabled
    // AND library.autoLabel — the labels mutate captured threads), then
    // runs planAutoLabelQueue in bounded batches: the AI tier through the
    // M105 ai.run seam when enabled, the heuristic engine otherwise —
    // offline by construction. The response is the progress table the
    // panel re-invokes until complete (the embeddings.reembed shape);
    // provenance `edited` labels are never touched, and cancellation is
    // the panel's explicit stop (the next call starts a fresh epoch).
    type: 'LIBRARY_AUTOLABEL',
    request: s.object({
      limit: s.optional(s.number()),
    }),
    response: s.object({
      ok: s.boolean(),
      reason: s.optional(s.string()),
      titled: s.number(),
      summarized: s.number(),
      tagged: s.number(),
      done: s.number(),
      total: s.number(),
      percent: s.number(),
      complete: s.boolean(),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 120000,
    idempotent: false,
  },
  'branches.tree': {
    // M123 (milestones/M123.md): "Detect branch points via adapter and URL
    // state." / "Tree view with labels and previews." / "Persistence in the
    // library." The tree is computed IN THE BACKGROUND over the unsealed
    // library captures (the pure buildBranchTree — the milestone's risk
    // mitigation: rely on library captures, never on live host state) and
    // the wire carries the FLAT node projection (parentId joins it), never
    // the turn bodies. Gated on the library opt-in like every library.*
    // route; the panel's mutations ride `library.act` (pin = favorite,
    // delete = prune, rename = annotate) — no new storage, no new schema.
    type: 'BRANCHES_TREE',
    request: s.object({
      limit: s.optional(s.number()),
    }),
    response: s.object({
      nodes: s.array(
        s.object({
          id: s.string().max(64),
          parentId: s.union(s.string().max(64), s.literal(null)),
          depth: s.number(),
          kind: s.union(s.literal('root'), s.literal('fork'), s.literal('leaf')),
          label: s.string().max(300),
          preview: s.string().max(300),
          threadId: s.union(s.string().max(64), s.literal(null)),
          turnCount: s.number(),
          capturedAt: s.number(),
          sourceUrl: s.union(s.string().max(2048), s.literal(null)),
          favorite: s.boolean(),
          childCount: s.number(),
        })
      ),
      familyCount: s.number(),
      leafCount: s.number(),
    }),
    maxBytes: 512 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'library.search': {
    // M109 (milestones/M109.md): "Search across the library with full-text
    // and semantic ranking, with filters" — BM25 over the runtime inverted
    // index, optionally fused with the M106 embedding cosine (the
    // background gates the semantic tier on embeddings.enabled), and the
    // filter set (view/tag/collection/codeLanguage/hasCode/date range).
    // Hits carry SUMMARIES + bounded snippets with highlight ranges —
    // never turn bodies (the M108 wire discipline).
    type: 'LIBRARY_SEARCH',
    request: s.object({
      query: s.string().min(1).max(200),
      view: s.union(s.literal('all'), s.literal('pinned'), s.literal('archived')),
      tag: s.optional(s.union(s.string().max(40), s.literal(null))),
      collection: s.optional(s.union(s.string().max(60), s.literal(null))),
      codeLanguage: s.optional(s.union(s.string().max(40), s.literal(null))),
      hasCode: s.optional(s.boolean()),
      capturedFrom: s.optional(s.union(s.number(), s.literal(null))),
      capturedTo: s.optional(s.union(s.number(), s.literal(null))),
      // M161: the site dimension — exact AdapterId match, undefined = all.
      siteId: s.optional(s.string().max(40)),
      semantic: s.optional(s.boolean()),
      limit: s.optional(s.number()),
    }),
    response: s.object({
      hits: s.array(
        s.object({
          id: s.string(),
          title: s.string(),
          capturedAt: s.number(),
          updatedAt: s.number(),
          sourceUrl: s.optional(s.union(s.string(), s.literal(null))),
          modelLabel: s.optional(s.union(s.string(), s.literal(null))),
          tags: s.array(s.string()),
          collection: s.optional(s.union(s.string(), s.literal(null))),
          pinned: s.boolean(),
          archived: s.boolean(),
          turnCount: s.number(),
          codeLanguages: s.array(s.string()),
          // M161: the captured site (the badge input on the hybrid path).
          siteId: s.optional(s.union(s.string(), s.literal(null))),
          score: s.object({
            fts: s.number(),
            semantic: s.number(),
            fused: s.number(),
          }),
          snippet: s.optional(
            s.object({
              text: s.string(),
              ranges: s.array(s.object({ start: s.number(), end: s.number() })),
            })
          ),
        })
      ),
    }),
    maxBytes: 1024 * 1024,
    timeoutMs: 30000,
    idempotent: true,
  },
  'embeddings.status': {
    // M106 (milestones/M106.md): the embedding model manager's data route —
    // the engine registry row (the bundled deterministic engine; a neural
    // tier stays a maintainer-gated dependency decision per ROADMAP §11.7),
    // the vector store's version tag and entry count, and the byte estimate
    // the panel renders. Metadata only — never vector bytes.
    type: 'EMBEDDINGS_STATUS',
    request: s.object({}),
    response: s.object({
      enabled: s.boolean(),
      engine: s.object({
        id: s.string(),
        label: s.string(),
        tier: s.string(),
        dim: s.number(),
        bundled: s.boolean(),
      }),
      entries: s.number(),
      model: s.string(),
      dim: s.number(),
      bytesEstimate: s.number(),
      updatedAt: s.number(),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'snippets.query': {
    // M127 (milestones/M127.md): "Save code blocks and prompt fragments
    // into a tagged library and insert them via `/snippet` with variables."
    // The full rows ride the wire (content included — the palette's
    // /snippet rows insert the stored bytes verbatim and the panel previews
    // and expands them; the store caps keep the payload bounded: 200
    // entries x 64 kB). Gated on the features.snippets kill switch like
    // every snippets.* route; the ranked search runs client-side over this
    // list (searchSnippets, p95 < 30 ms measured by the bench).
    type: 'SNIPPETS_QUERY',
    request: s.object({}),
    response: s.object({
      snippets: s.array(
        s.object({
          id: s.string().max(64),
          title: s.string().max(120),
          content: s.string().max(65536),
          kind: s.union(s.literal('code'), s.literal('prompt')),
          language: s.union(s.string().max(40), s.literal(null)),
          tags: s.array(s.string().max(24)),
          autoTags: s.array(s.string().max(24)),
          sourceUrl: s.union(s.string().max(2048), s.literal(null)),
          createdAt: s.number(),
          updatedAt: s.number(),
          contentHash: s.string().max(24),
          usageCount: s.number(),
          lastUsedAt: s.union(s.number(), s.literal(null)),
        })
      ),
    }),
    maxBytes: 16 * 1024 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'snippets.save': {
    // M127: "Save from toolbar/thread" — the content arrives from the code
    // toolbar's save action or the panel's save flow; the background
    // re-checks the kill switch, hashes and dedupes through the pure table
    // (an identical hash answers duplicateOf — "Duplicates flagged.") and
    // re-seals. `force` saves past the verdict on an explicit confirm.
    type: 'SNIPPETS_SAVE',
    request: s.object({
      content: s.string().min(1).max(65536),
      kind: s.union(s.literal('code'), s.literal('prompt')),
      language: s.optional(s.union(s.string().max(40), s.literal(null))),
      title: s.optional(s.string().max(120)),
      tags: s.optional(s.array(s.string().max(24))),
      sourceUrl: s.optional(s.union(s.string().max(2048), s.literal(null))),
      force: s.optional(s.boolean()),
    }),
    response: s.object({
      ok: s.boolean(),
      id: s.optional(s.string().max(64)),
      title: s.optional(s.string().max(120)),
      duplicateOf: s.optional(s.string().max(64)),
    }),
    maxBytes: 128 * 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  'snippets.act': {
    // M127: the panel's and the palette insert's mutations — rename, tag,
    // untag, delete, and `use` (the insert recency ledger the search
    // ranking consumes).
    type: 'SNIPPETS_ACT',
    request: s.object({
      id: s.string().min(1).max(64),
      action: s.union(
        s.union(s.literal('rename'), s.literal('tag'), s.literal('untag')),
        s.union(s.literal('delete'), s.literal('use'))
      ),
      value: s.optional(s.string().max(120)),
    }),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 16 * 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  'snippets.export': {
    // M127: "Sync via export/import" — the whole store as the versioned
    // vexel.snippets/v1 bundle (the fail-closed parse side lives in the
    // panel and in any importer).
    type: 'SNIPPETS_EXPORT',
    request: s.object({}),
    response: s.object({
      payload: s.string(),
      filename: s.string(),
    }),
    maxBytes: 16 * 1024 * 1024,
    timeoutMs: 30000,
    idempotent: true,
  },
  'snippets.import': {
    // M127: import from a vexel.snippets/v1 bundle — parsed fail-closed,
    // deduped by content hash, then sealed.
    type: 'SNIPPETS_IMPORT',
    request: s.object({
      payload: s.string().min(1),
    }),
    response: s.object({
      ok: s.boolean(),
      reason: s.optional(s.string()),
      added: s.number(),
      duplicates: s.number(),
    }),
    maxBytes: 16 * 1024 * 1024,
    timeoutMs: 30000,
    idempotent: false,
  },
  'embeddings.reembed': {
    // M106 acceptance: "Model upgrade triggers background re-embed with
    // progress." The background re-checks BOTH opt-ins (embeddings.enabled
    // AND library.enabled — the vectors exist for the library), then runs
    // planReEmbedBatch over the live thread set in bounded batches; the
    // route answers the progress table, the panel re-invokes until
    // complete. On-device only, like ai.run.
    type: 'EMBEDDINGS_REEMBED',
    request: s.object({
      limit: s.optional(s.number()),
    }),
    response: s.object({
      ok: s.boolean(),
      reason: s.optional(s.string()),
      embedded: s.number(),
      done: s.number(),
      total: s.number(),
      percent: s.number(),
      complete: s.boolean(),
      staleRemoved: s.number(),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 120000,
    idempotent: false,
  },
  'embeddings.clear': {
    // M106: the privacy reset for the vector store (the Forget-everything
    // engine wipes the key entirely; this route resets the envelope in
    // place — a deletion, so it stays ungated like library.clear's
    // double-click discipline on the panel side).
    type: 'EMBEDDINGS_CLEAR',
    request: s.object({}),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  'rewrite.suggest': {
    // M113 (milestones/M113.md): "Offer on-device suggestions to clarify
    // and structure prompts, shown as a diff the user can accept or
    // reject." The background re-checks the opt-in (ai.rewriteAssist,
    // default off — DENIED otherwise), plans through the pure table (the
    // AI tier only when ai.enabled is also on; the deterministic scaffold
    // engine otherwise — offline by construction) and returns the
    // suggestion as finding codes, the rationale slugs, the M94 LCS diff
    // lines and the rewritten text. NOTHING is applied here — the content
    // script applies on the user's explicit accept (acceptance: "No
    // change applied without explicit accept"); code blocks and @file /
    // /command tokens are preserved verbatim or the AI reply is discarded.
    type: 'REWRITE_SUGGEST',
    request: s.object({
      text: s.string().min(1).max(32768),
      locale: s.optional(s.union(s.string().max(12), s.literal(null))),
    }),
    response: s.object({
      ok: s.boolean(),
      reason: s.optional(s.string()),
      changed: s.boolean(),
      findings: s.array(s.string()),
      rationale: s.array(s.string()),
      rewritten: s.optional(s.string()),
      diff: s.array(
        s.object({
          kind: s.union(s.literal('same'), s.literal('added'), s.literal('removed')),
          text: s.string(),
        })
      ),
    }),
    maxBytes: 1024 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'workflow.run.get': {
    // M95: the workflow run store — "State persistence per thread and
    // resume." The background is the wire gate (the M94 pattern): it
    // unseals the run map through the vault, hands back ONE run's JSON
    // (plaintext lives only in memory and on the rpc wire) or null when
    // the thread has no stored run. A vault failure is BRIDGE_DOWN — no
    // plaintext fallback, ever.
    type: 'WORKFLOW_RUN_GET',
    request: s.object({
      threadKey: s.string().max(512),
    }),
    response: s.object({
      run: s.union(s.string(), s.literal(null)),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'workflow.run.save': {
    // M95: the store half of resume — the background seals the run JSON
    // (templates + captured answers = user content) through the vault
    // before it touches chrome.storage; the key holds ciphertext only.
    type: 'WORKFLOW_RUN_SAVE',
    request: s.object({
      threadKey: s.string().max(512),
      run: s.string().max(64 * 1024),
    }),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 64 * 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  'workflow.run.clear': {
    // M95: the End-workflow action — the stored run for one thread is
    // dropped (the envelope re-seals without it).
    type: 'WORKFLOW_RUN_CLEAR',
    request: s.object({
      threadKey: s.string().max(512),
    }),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 4 * 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  'rewrite.feedback': {
    // M113: "Learn from accept/reject locally to tune style." The content
    // script reports the user's explicit verdict per suggested finding
    // CODE (never prompt text); the background appends to the capped
    // ledger sealed in vexel:rewrite-feedback:v1, and the suggest route
    // folds it through tuneFindings. On-device only.
    type: 'REWRITE_FEEDBACK',
    request: s.object({
      codes: s.array(s.string().max(40)),
      accepted: s.boolean(),
    }),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 4 * 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  'fs.pick': {
    // M21 (milestones/M21.md): "Expose fs.pick/list/read/write/pack over RPC
    // with the shared FsGuard policy from core" — the fs-host document (the
    // EXTENSION-origin owner of the folder handle, replacing the page-origin
    // store the M0.2 stop-gap kept) exposes these as the `fs.*Local` family
    // plus fs.pick/fs.status/fs.forget. fs.pick routes to a visible fs-host
    // window: the user clicks Pick there (real user activation — pickers
    // cannot run in an offscreen document), so the timeout is generous.
    type: 'FS_HOST_PICK',
    request: s.object({}),
    response: s.object({
      ok: s.boolean(),
      name: s.optional(s.string()),
      cancelled: s.optional(s.boolean()),
      unsupported: s.optional(s.boolean()),
      error: s.optional(s.string()),
    }),
    maxBytes: 1024,
    timeoutMs: 120000,
    idempotent: false,
  },
  'fs.status': {
    // M21: "popup queries fs.status" — one answer keeps the popup, palette
    // and onboarding folder state consistent.
    type: 'FS_HOST_STATUS',
    request: s.object({}),
    response: s.object({
      supported: s.boolean(),
      connected: s.boolean(),
      name: s.optional(s.string()),
      permission: s.optional(s.string()),
    }),
    maxBytes: 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'fs.list': {
    // M21: list/browse the connected fs-host folder (bridge's fs.browse
    // keeps its own method — the palette addresses the two modes
    // deliberately).
    type: 'FS_HOST_LIST',
    request: s.object({
      dir: s.string().max(1024),
      query: s.optional(s.string().max(200)),
    }),
    response: s.object({
      ok: s.optional(s.boolean()),
      rootLabel: s.optional(s.string()),
      dir: s.optional(s.string()),
      entries: s.optional(s.array(BrowseEntrySchema)),
      needsPicker: s.optional(s.boolean()),
      code: s.optional(s.string()),
      error: s.optional(s.string()),
    }),
    maxBytes: 4096,
    timeoutMs: 12000,
    idempotent: true,
  },
  'fs.readLocal': {
    // M21: read one file through the fs-host handle (512 KiB cap like the
    // zero-server reader).
    type: 'FS_HOST_READ',
    request: s.object({ relPath: s.string().min(1).max(1024) }),
    response: s.object({
      ok: s.optional(s.boolean()),
      relPath: s.optional(s.string()),
      name: s.optional(s.string()),
      content: s.optional(s.string()),
      length: s.optional(s.number()),
      code: s.optional(s.string()),
      error: s.optional(s.string()),
    }),
    maxBytes: 2048,
    timeoutMs: 12000,
    idempotent: true,
  },
  'fs.writeLocal': {
    // M21: write one file through the fs-host handle — the @vexel/core
    // write verdict (the same engine the bridge pipeline runs) gates it
    // inside the host, defense in depth behind the content-side check.
    // M17 (milestones/M17.md): "Same pipeline for FS Access (permission-
    // aware) and bridge." The host runs the FULL pipeline now: an
    // overwrite of an existing file answers needs-confirm (plan id + the
    // unified diff, file untouched) and is applied by fs.writeLocalConfirm;
    // creates answer ok + journalId (fs.writeLocalUndo reverts them).
    type: 'FS_HOST_WRITE',
    request: s.object({
      relPath: s.string().min(1).max(1024),
      content: s.string().max(513 * 1024),
    }),
    response: s.object({
      ok: s.optional(s.boolean()),
      bytes: s.optional(s.number()),
      code: s.optional(s.string()),
      status: s.optional(s.string()),
      planId: s.optional(s.string()),
      relPath: s.optional(s.string()),
      mode: s.optional(s.string()),
      diff: s.optional(s.string()),
      journalId: s.optional(s.string()),
      reasons: s.optional(s.array(s.string())),
      error: s.optional(s.string()),
    }),
    maxBytes: 640 * 1024,
    timeoutMs: 15000,
    idempotent: false,
  },
  'fs.writeLocalConfirm': {
    // M17: applies a previously planned FS-Access overwrite (the drawer's
    // Confirm button) — journaled, so the notification's Undo reverts it.
    type: 'FS_HOST_WRITE_CONFIRM',
    request: s.object({
      planId: s.string().min(1).max(120),
    }),
    response: s.object({
      ok: s.boolean(),
      relPath: s.optional(s.string()),
      bytes: s.optional(s.number()),
      journalId: s.optional(s.string()),
      code: s.optional(s.string()),
      error: s.optional(s.string()),
    }),
    maxBytes: 4096,
    timeoutMs: 15000,
    idempotent: false,
  },
  'fs.writeLocalUndo': {
    // M17: "Undo restores bytes exactly." Removes a created file, or
    // restores the previous bytes from the journal's base64 snapshot.
    type: 'FS_HOST_WRITE_UNDO',
    request: s.object({
      journalId: s.string().min(1).max(200),
    }),
    response: s.object({
      ok: s.boolean(),
      relPath: s.optional(s.string()),
      restored: s.optional(s.string()),
      code: s.optional(s.string()),
      error: s.optional(s.string()),
    }),
    maxBytes: 4096,
    timeoutMs: 15000,
    idempotent: false,
  },
  'fs.packLocal': {
    // M21: pack a folder of the connected fs-host folder into the shared
    // core planner document.
    type: 'FS_HOST_PACK',
    request: s.object({ relPath: s.string().max(1024) }),
    response: s.object({
      ok: s.optional(s.boolean()),
      folderName: s.optional(s.string()),
      fileCount: s.optional(s.number()),
      tokensEst: s.optional(s.number()),
      content: s.optional(s.string()),
      code: s.optional(s.string()),
      error: s.optional(s.string()),
    }),
    maxBytes: 2048,
    timeoutMs: 12000,
    idempotent: true,
  },
  'fs.forget': {
    // M21: disconnect the folder (host handle store cleared) — the popup's
    // folder control and the re-pick flow.
    type: 'FS_HOST_FORGET',
    request: s.object({}),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  'format.code': {
    type: 'FORMAT_CODE',
    request: s.object({
      code: s.string().max(513 * 1024),
      lang: s.string().max(40),
      filename: s.optional(s.string().max(200)),
    }),
    response: s.object({
      ok: s.boolean(),
      status: s.optional(s.string()),
      formatted: s.optional(s.string()),
      engine: s.optional(s.string()),
      diagnostic: s.optional(FormatDiagnosticSchema),
      diagnostics: s.optional(s.array(FormatDiagnosticSchema)),
      error: s.optional(s.string()),
    }),
    maxBytes: 520 * 1024,
    timeoutMs: 10000,
    idempotent: false,
  },
  // M51 (milestones/M51.md): parser-backed repair verification over the
  // companion — the bridge runs a real tree-sitter parse (the M44 grammar
  // loader) and reports syntax errors with positions; languages without a
  // bundled grammar answer engine 'abstained' and the caller falls back to
  // the heuristic oracle.
  'repair.verify': {
    type: 'REPAIR_VERIFY',
    request: s.object({
      code: s.string().max(513 * 1024),
      lang: s.string().max(40),
      check: s.optional(s.array(s.string().max(20))),
    }),
    response: s.object({
      ok: s.boolean(),
      parseOk: s.boolean(),
      balanced: s.boolean(),
      idempotent: s.optional(s.boolean()),
      engine: s.string().max(20),
      errors: s.optional(
        s.array(
          s.object({
            line: s.optional(s.number()),
            column: s.optional(s.number()),
            message: s.string().max(500),
          })
        )
      ),
      error: s.optional(s.string()),
    }),
    maxBytes: 520 * 1024,
    timeoutMs: 5000,
    idempotent: true,
  },
  // M16 (milestones/M16.md): the workspace discovery route the picker
  // rides. "Extension UI: workspace picker in palette and popup" needs the
  // registered-workspace list over the same transport the fs.* routes use;
  // the answer is the companion `workspace.list` shape MINUS anything that
  // could widen exposure: id (the stable selector), name (the label) and
  // readonly — never the absolute path (the confinement boundary stays the
  // daemon's). `trust` is optional because the companion rows carry it and
  // the HTTP bridge does not (M70 trust lives on the daemon).
  'workspace.list': {
    type: 'WORKSPACE_LIST',
    request: s.object({}),
    response: s.object({
      ok: s.boolean(),
      count: s.number(),
      workspaces: s.array(
        s.object({
          id: s.string().max(200),
          name: s.string().max(200),
          readonly: s.optional(s.boolean()),
          trust: s.optional(s.string().max(40)),
        })
      ),
      error: s.optional(s.string()),
    }),
    maxBytes: 4096,
    timeoutMs: 5000,
    idempotent: true,
  },
  'bridge.health': {
    type: 'VEXEL_HEALTH',
    request: s.object({}),
    response: s.object({
      ok: s.boolean(),
      version: s.number(),
      capabilities: s.array(s.string()),
    }),
    maxBytes: 64,
    timeoutMs: 3000,
    idempotent: true,
  },
  'settings.get': {
    type: 'VEXEL_SETTINGS_GET',
    request: s.object({ keys: s.optional(s.array(s.string().max(100))) }),
    response: s.object({ values: s.array(s.unknown()) }),
    maxBytes: 1024,
    timeoutMs: 3000,
    idempotent: true,
    deferHandler: true,
  },
  'settings.set': {
    type: 'VEXEL_SETTINGS_SET',
    request: s.object({ patch: s.record(s.unknown()) }),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 65536,
    timeoutMs: 3000,
    idempotent: false,
    deferHandler: true,
  },
  // M33 (milestones/M33.md): the notification centre wire. The content
  // surface mirrors every notification into the background ring; the popup
  // lists the last 50. Session-scoped memory only — no storage keys.
  'notify.push': {
    type: 'VEXEL_NOTIFY_PUSH',
    request: s.object({
      kind: NotifyKindSchema,
      title: s.string().min(1).max(300),
      detail: s.optional(s.string().max(500)),
      at: s.number(),
    }),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 4096,
    timeoutMs: 3000,
    idempotent: false,
  },
  'notify.history': {
    type: 'VEXEL_NOTIFY_HISTORY',
    request: s.object({}),
    response: s.object({
      entries: s.array(
        s.object({
          kind: NotifyKindSchema,
          title: s.string(),
          detail: s.optional(s.string()),
          at: s.number(),
        })
      ),
    }),
    maxBytes: 64 * 1024,
    timeoutMs: 3000,
    idempotent: true,
  },
  // M48 (milestones/M48.md): the region-screenshot wire. The content
  // feature asks the background worker to capture the visible tab
  // (`chrome.tabs.captureVisibleTab`, `activeTab` granted on the user
  // gesture that opened the crop UI — the M48 risk mitigation) and hands
  // back the PNG data URL for the crop/annotate overlay. Nothing is
  // stored, nothing leaves the device: the capture rides the extension
  // wire straight back to the tab that asked for it.
  'intake.capture': {
    type: 'VEXEL_INTAKE_CAPTURE',
    request: s.object({ format: s.union(s.literal('png'), s.literal('jpeg')) }),
    response: s.object({ dataUrl: s.string().max(16 * 1024 * 1024) }),
    maxBytes: 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  // M171 (milestones/M171.md): the local error capture. Records ride the
  // extension-internal wire fire-and-forget (the background store
  // sanitizes AGAIN — defense in depth) and the crash viewer reads the
  // GROUPED view (never the raw records) and clears the store. Nothing
  // here reaches the network: the share bundle is built locally and the
  // user submits it manually.
  'errorLog.record': {
    type: 'VEXEL_ERROR_RECORD',
    request: s.object({
      name: s.string().max(200),
      message: s.string().max(8000),
      stack: s.optional(s.string().max(16_000)),
      scope: s.optional(s.string().max(200)),
      context: s.optional(s.record(s.unknown())),
    }),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 64 * 1024,
    timeoutMs: 3000,
    idempotent: false,
  },
  'errorLog.groups': {
    type: 'VEXEL_ERROR_GROUPS',
    request: s.object({}),
    response: s.object({
      groups: s.array(
        s.object({
          signature: s.string().max(600),
          count: s.number(),
          firstAt: s.number(),
          lastAt: s.number(),
          sample: s.object({
            name: s.string(),
            message: s.string(),
            stack: s.string(),
            scope: s.string(),
            context: s.optional(s.record(s.unknown())),
            capturedAt: s.number(),
          }),
        })
      ),
    }),
    maxBytes: 1024 * 1024,
    timeoutMs: 3000,
    idempotent: true,
  },
  'errorLog.clear': {
    type: 'VEXEL_ERROR_CLEAR',
    request: s.object({}),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 1024,
    timeoutMs: 3000,
    idempotent: false,
  },
  // M170 (milestones/M170.md): the DevTools panel's attach hop — the panel
  // gated and scanned the report upstream; the background performs the
  // http(s)-tabs broadcast (the clipper-net discipline: ONE relay
  // producer, the M6 kill switch enforced on the wire). The wire shape is
  // the rpc client (the M2 single-entry discipline).
  'devtools.attach': {
    type: 'VEXEL_DEVTOOLS_ATTACH',
    request: s.object({
      markdown: s.string().max(140_000),
      redacted: s.boolean(),
    }),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 160 * 1024,
    timeoutMs: 8000,
    idempotent: false,
  },
  // M188 (milestones/M188.md): the signed selector hot-patch channel —
  // the dashboard state, the bounded channel check and the rollback. The
  // wire carries the VERDICT and the dashboard, never the raw feed body.
  'driftPatch.status': {
    type: 'VEXEL_DRIFT_PATCH_STATUS',
    request: s.object({}),
    response: s.object({
      dashboard: s.object({
        enabled: s.boolean(),
        feedUrl: s.string().max(2048),
        activeRevision: s.optional(s.number()),
        appliedAt: s.optional(s.number()),
        expiresAt: s.optional(s.string().max(40)),
        activeOverrides: s.optional(s.record(s.string().max(512))),
        lastCheckAt: s.number(),
        nextCheckInMs: s.number(),
        verdict: s.optional(
          s.object({
            ok: s.boolean(),
            reason: s.string().max(32),
            detail: s.string().max(400),
          })
        ),
      }),
    }),
    maxBytes: 64 * 1024,
    timeoutMs: 3000,
    idempotent: true,
  },
  'driftPatch.sync': {
    type: 'VEXEL_DRIFT_PATCH_SYNC',
    request: s.object({}),
    response: s.object({
      ok: s.boolean(),
      reason: s.string().max(32),
      detail: s.string().max(400),
    }),
    maxBytes: 8 * 1024,
    timeoutMs: 15000,
    idempotent: false,
  },
  'driftPatch.rollback': {
    type: 'VEXEL_DRIFT_PATCH_ROLLBACK',
    request: s.object({}),
    response: s.object({
      ok: s.boolean(),
      detail: s.string().max(400),
    }),
    maxBytes: 8 * 1024,
    timeoutMs: 3000,
    idempotent: false,
  },
  // M172 (milestones/M172.md): the opt-in aggregate metrics channel —
  // the transparency surface reads the consent/status/preview (the
  // preview IS the payload), the sender is the ONE egress path and it
  // refuses structurally without consent + an https endpoint. The wire
  // carries counters and verdicts only — never content.
  'metrics.status': {
    type: 'VEXEL_METRICS_STATUS',
    request: s.object({}),
    response: s.object({
      consent: s.object({
        enabled: s.boolean(),
        families: s.object({ usage: s.boolean(), reliability: s.boolean() }),
        endpoint: s.string().max(200),
      }),
      dayCount: s.number(),
      lastSync: s.optional(
        s.object({
          at: s.number(),
          ok: s.boolean(),
          status: s.optional(s.number()),
          detail: s.string().max(200),
        })
      ),
    }),
    maxBytes: 8 * 1024,
    timeoutMs: 3000,
    idempotent: true,
  },
  'metrics.setConsent': {
    type: 'VEXEL_METRICS_CONSENT',
    request: s.object({
      enabled: s.boolean(),
      families: s.object({ usage: s.boolean(), reliability: s.boolean() }),
      endpoint: s.string().max(200),
    }),
    response: s.object({ ok: s.boolean(), reason: s.optional(s.string().max(60)) }),
    maxBytes: 2 * 1024,
    timeoutMs: 3000,
    idempotent: false,
  },
  'metrics.record': {
    type: 'VEXEL_METRICS_RECORD',
    request: s.object({ eventId: s.string().min(1).max(64) }),
    response: s.object({ ok: s.boolean(), reason: s.optional(s.string().max(40)) }),
    maxBytes: 1024,
    timeoutMs: 3000,
    idempotent: true,
  },
  'metrics.preview': {
    type: 'VEXEL_METRICS_PREVIEW',
    request: s.object({}),
    response: s.object({
      ok: s.boolean(),
      payload: s.optional(s.string().max(64 * 1024)),
      suppressed: s.optional(s.number()),
      reason: s.optional(s.string().max(60)),
    }),
    maxBytes: 64 * 1024,
    timeoutMs: 3000,
    idempotent: true,
  },
  'metrics.syncNow': {
    type: 'VEXEL_METRICS_SYNC',
    request: s.object({}),
    response: s.object({
      ok: s.boolean(),
      status: s.optional(s.number()),
      bytes: s.optional(s.number()),
      reason: s.optional(s.string().max(60)),
    }),
    maxBytes: 2 * 1024,
    timeoutMs: 15_000,
    idempotent: false,
  },
  'metrics.purge': {
    type: 'VEXEL_METRICS_PURGE',
    request: s.object({}),
    response: s.object({ ok: s.boolean() }),
    maxBytes: 1024,
    timeoutMs: 3000,
    idempotent: false,
  },
  'patch.pipeline.run': {
    // M82 (milestones/M82.md): "Compose apply → format → lint/test →
    // report as one pipeline with optional automatic revert when
    // verification fails." The wire carries the patch TEXT (routed through
    // the M55 parser and the M17 write plan) plus the pipeline request;
    // every write the pipeline lands is journaled, so a failed gate undoes
    // the exact prior bytes (LIFO journal undo — ADR 0073). The response
    // carries the per-step timing table, the applied/reverted lists and
    // the failure context (bounded stderr tail + attach text).
    type: 'PATCH_PIPELINE_RUN',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      patch: s
        .string()
        .min(1)
        .max(512 * 1024),
      preset: s.optional(s.string().max(40)),
      verify: s.optional(s.array(s.string().max(64))),
      onFailure: s.optional(s.union(s.literal('revert'), s.literal('keep'))),
      confirm: s.optional(s.boolean()),
      idempotencyKey: s.optional(s.string().max(120)),
    }),
    response: s.object({
      ok: s.boolean(),
      ws: s.optional(s.string()),
      id: s.optional(s.string().max(120)),
      pipeline: s.optional(s.string().max(40)),
      status: s.optional(s.string().max(20)),
      steps: s.optional(
        s.array(
          s.object({
            kind: s.string().max(10),
            name: s.string().max(80),
            status: s.string().max(12),
            durationMs: s.number(),
            detail: s.optional(s.string().max(400)),
          })
        )
      ),
      applied: s.optional(
        s.array(
          s.object({
            relPath: s.string().max(1024),
            journalId: s.string().max(64),
            bytes: s.number(),
            created: s.boolean(),
          })
        )
      ),
      reverted: s.optional(
        s.array(
          s.object({
            relPath: s.string().max(1024),
            op: s.union(s.literal('restore'), s.literal('delete')),
            bytes: s.number(),
          })
        )
      ),
      failure: s.optional(
        s.object({
          pipeline: s.string().max(40),
          step: s.string().max(80),
          kind: s.string().max(10),
          reason: s.string().max(400),
          command: s.optional(s.string().max(64)),
          exitCode: s.optional(s.number()),
          stderrTail: s.optional(s.string().max(4200)),
          attachText: s.optional(s.string().max(8192)),
        })
      ),
      unknownCommands: s.optional(s.array(s.string().max(64))),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 1024 * 1024,
    timeoutMs: 620_000,
    idempotent: false,
  },
  'patch.pipeline.status': {
    // M82 acceptance: "Pipeline resumable after browser restart." The run
    // ledger keys finished runs by idempotency key; the client re-queries
    // with the key it held and gets the recorded result (found=false means
    // the key is unknown — first run, or the daemon restarted).
    type: 'PATCH_PIPELINE_STATUS',
    request: s.object({
      id: s.string().min(1).max(120),
    }),
    response: s.object({
      ok: s.boolean(),
      found: s.optional(s.boolean()),
      result: s.optional(s.unknown()),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 1024 * 1024,
    timeoutMs: 8000,
    idempotent: true,
  },
  'checkpoint.diff': {
    // M83 (milestones/M83.md): "Change set model built from checkpoint
    // diff." The git-style patch between the snapshot tree and the CURRENT
    // worktree — the review panel parses it into per-file hunk rows; the
    // client never needs its own git access.
    type: 'CHECKPOINT_DIFF',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      id: s.string().min(1).max(200),
    }),
    response: s.object({
      ok: s.boolean(),
      ws: s.optional(s.string()),
      id: s.optional(s.string().max(200)),
      diffText: s.optional(s.string()),
      truncated: s.optional(s.boolean()),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 1024 * 1024,
    timeoutMs: 60_000,
    idempotent: true,
  },
  'review.revertHunk': {
    // M83 acceptance: "Reverting a hunk produces the exact expected file."
    // The companion re-plans the revert from ITS OWN checkpoint diff (the
    // wire carries only ws + checkpoint id + path + hunk index — never the
    // patch bytes), refuses any match below confidence 1, and lands the
    // restore through the M17 pipeline (journaled, undoable).
    type: 'REVIEW_REVERT_HUNK',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      id: s.string().min(1).max(200),
      path: s.string().min(1).max(1024),
      hunkIndex: s.number(),
      confirm: s.optional(s.boolean()),
    }),
    response: s.object({
      ok: s.boolean(),
      ws: s.optional(s.string()),
      path: s.optional(s.string().max(1024)),
      bytes: s.optional(s.number()),
      journalId: s.optional(s.string().max(64)),
      reason: s.optional(s.string().max(400)),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 32 * 1024,
    timeoutMs: 120_000,
    idempotent: false,
  },
  'review.stage': {
    // M83 scope: "Per-hunk revert/accept; partial staging." The accepted
    // hunk subset renders through the core planner and lands via the M19
    // hardened runner as `git apply --cached` (the user's INDEX only —
    // no refs, no commits, no worktree writes).
    type: 'REVIEW_STAGE',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      id: s.string().min(1).max(200),
      accepted: s.array(
        s.object({
          path: s.string().min(1).max(1024),
          hunkIndexes: s.array(s.number()),
        })
      ),
    }),
    response: s.object({
      ok: s.boolean(),
      ws: s.optional(s.string()),
      staged: s.optional(
        s.array(
          s.object({
            path: s.string().max(1024),
            hunks: s.array(s.number()),
          })
        )
      ),
      reason: s.optional(s.string().max(400)),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 64 * 1024,
    timeoutMs: 60_000,
    idempotent: false,
  },
  'update.status': {
    // M69 (milestones/M69.md): "Update opt-out and pinning for
    // enterprises" needs visibility — the Doctor page renders the
    // updater's state (current/applied/previous versions, the quarantine
    // list and the last check/error). A public read like health.ping:
    // it carries no filesystem or execution authority.
    type: 'UPDATE_STATUS',
    request: s.object({}),
    response: s.object({
      ok: s.boolean(),
      currentVersion: s.optional(s.string().max(32)),
      channel: s.optional(s.string().max(16)),
      lastCheckAt: s.optional(s.union(s.string(), s.literal(null))),
      appliedVersion: s.optional(s.union(s.string(), s.literal(null))),
      previousVersion: s.optional(s.union(s.string(), s.literal(null))),
      quarantined: s.optional(s.array(s.string().max(32))),
      lastError: s.optional(s.union(s.string().max(400), s.literal(null))),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 15_000,
    idempotent: true,
  },
  'update.check': {
    // M69 scope: "Signed update manifest (ed25519), staged rollout
    // channels (stable/beta)." The check runs the channel decision table
    // (parse + signature + channel/pin/quarantine policy) WITHOUT
    // downloading or swapping — the answer says what WOULD happen.
    type: 'UPDATE_CHECK',
    request: s.object({}),
    response: s.object({
      ok: s.boolean(),
      action: s.optional(s.string().max(16)),
      stage: s.optional(s.string().max(16)),
      reason: s.optional(s.string().max(40)),
      version: s.optional(s.string().max(32)),
      channel: s.optional(s.string().max(16)),
      detail: s.optional(s.string().max(400)),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 30_000,
    idempotent: true,
  },
  'update.apply': {
    // M69 scope: "Atomic binary swap and restart handoff." / "rollback on
    // failed health check." The full cycle — download, verify signature +
    // digest, swap, restart, health-check, automatic rollback — gated on
    // the `exec` capability AND an explicit `confirm` (the human-in-the-
    // loop rule; the daemon's own schedule is the unattended path).
    type: 'UPDATE_APPLY',
    request: s.object({
      confirm: s.boolean(),
    }),
    response: s.object({
      ok: s.boolean(),
      version: s.optional(s.string().max(32)),
      rolledBack: s.optional(s.boolean()),
      detail: s.optional(s.string().max(400)),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 300_000,
    idempotent: false,
  },
  'git.branch': {
    // M84 (milestones/M84.md): "Branch naming from task/summary;
    // protected branch warnings." The companion plans the slug from the
    // task summary (kebab, one level), refuses protected names with the
    // reason, checks the existing listing and runs `checkout -b` through
    // the M19 hardened runner (no hooks on checkout, nothing discarded).
    type: 'GIT_BRANCH',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      task: s.optional(s.string().max(400)),
      name: s.optional(s.string().max(200)),
      start: s.optional(s.string().max(200)),
    }),
    response: s.object({
      ok: s.boolean(),
      ws: s.optional(s.string()),
      branch: s.optional(s.string().max(200)),
      created: s.optional(s.boolean()),
      protectedBranch: s.optional(s.boolean()),
      reason: s.optional(s.string().max(400)),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 60_000,
    idempotent: false,
  },
  'git.commit': {
    // M84 scope: "Stage by hunk; commit with signing passthrough." / "no
    // hooks bypass without consent." The index was staged through
    // review.stage; the commit runs `git commit -m <message>` with the
    // user's hooks ENABLED (runGitWithHooks — the M19 hooksPath kill
    // switch dropped, fsmonitor/protocol hardening kept) and NO signing
    // override. `confirm: true` is the consent; hook stdout/stderr come
    // back verbatim. No push method exists anywhere on this catalogue.
    type: 'GIT_COMMIT',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      message: s.string().min(1).max(8000),
      confirm: s.optional(s.boolean()),
    }),
    response: s.object({
      ok: s.boolean(),
      ws: s.optional(s.string()),
      sha: s.optional(s.string().max(40)),
      branch: s.optional(s.string().max(200)),
      hookOutput: s.optional(s.string().max(8000)),
      reason: s.optional(s.string().max(400)),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 64 * 1024,
    timeoutMs: 120_000,
    idempotent: false,
  },
  'grounding.check': {
    // M117 (milestones/M117.md): "Check code answers against the workspace
    // index and flag references to files, symbols and imports that do not
    // exist." One code block per call — the companion resolves over the
    // M71 index (exact hasPath/hasSymbol) and the declared root manifests,
    // answering non-blocking annotations with confidence labels and
    // nearest-symbol suggestions under the plan's 200 ms per-block budget
    // (the response carries the measured elapsedMs). The engine flags only
    // definitive misses: a partial index degrades to silence, never to
    // false alarms.
    type: 'GROUNDING_CHECK',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      path: s.optional(s.string().max(1024)),
      code: s.string().min(1).max(200_000),
    }),
    response: s.object({
      ok: s.optional(s.boolean()),
      language: s.union(
        s.union(
          s.union(s.literal('ts'), s.literal('js')),
          s.union(s.literal('python'), s.literal('rust'))
        ),
        s.union(s.literal('go'), s.literal(null))
      ),
      skipped: s.boolean(),
      skipReason: s.union(
        s.literal('language-unsupported'),
        s.literal('no-index'),
        s.literal(null)
      ),
      checked: s.number(),
      annotations: s.array(
        s.object({
          kind: s.union(
            s.literal('unknown-path'),
            s.literal('unknown-import'),
            s.literal('unknown-symbol')
          ),
          line: s.number(),
          text: s.string(),
          message: s.string(),
          confidence: s.union(s.literal('high'), s.literal('medium')),
          suggestion: s.union(s.string(), s.literal(null)),
        })
      ),
      truncated: s.boolean(),
      elapsedMs: s.number(),
    }),
    maxBytes: 1024 * 1024,
    timeoutMs: 12_000,
    idempotent: true,
  },
  'verify.block': {
    // M118 (milestones/M118.md): "Offer a Verify action that
    // typechecks/compiles/lints a snippet in an isolated temp workspace
    // and reports results next to the block." One block per call — the
    // companion materializes a fresh temp root (the snippet and the
    // recipe scaffold land ONLY there; the real workspace is never the
    // spawn root and never written), resolves the toolchain
    // workspace-local first then PATH, and spawns it through the
    // M76/M77 engine under the plan's resource and time limits. The
    // response carries the honest badge vocabulary (pass / fail /
    // timeout / unavailable / error), the bounded findings and the
    // cache provenance ("Caching by content hash" — the second
    // identical run answers cached without spawning).
    type: 'VERIFY_BLOCK',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      language: s.optional(s.string().max(40)),
      path: s.optional(s.string().max(1024)),
      code: s.string().min(1).max(200_000),
      timeoutMs: s.optional(s.number()),
    }),
    response: s.object({
      ok: s.optional(s.boolean()),
      language: s.union(
        s.union(
          s.union(s.literal('ts'), s.literal('js')),
          s.union(s.literal('python'), s.literal('rust'))
        ),
        s.union(s.literal('go'), s.literal(null))
      ),
      status: s.union(
        s.union(
          s.union(s.literal('pass'), s.literal('fail')),
          s.union(s.literal('timeout'), s.literal('unavailable'))
        ),
        s.union(s.literal('error'), s.literal(null))
      ),
      exitCode: s.union(s.number(), s.literal(null)),
      findings: s.array(s.string().max(400)),
      truncated: s.boolean(),
      cached: s.boolean(),
      durationMs: s.number(),
      elapsedMs: s.number(),
      toolchain: s.union(s.string(), s.literal(null)),
      message: s.optional(s.string()),
    }),
    maxBytes: 512 * 1024,
    timeoutMs: 150_000,
    idempotent: false,
  },
  'packages.check': {
    // M119 (milestones/M119.md): "Check dependencies suggested in
    // answers against registries and local lockfiles, flagging
    // nonexistent, very new, typosquatted, deprecated or
    // incompatible-license packages." One answer per call — the
    // companion parses the suggestions, reads the local lockfiles from
    // the trusted, registered workspace root and answers the verdicts
    // with the evidence lines and the safer alternatives. "No registry
    // calls without opt-in": allowNetwork absent keeps the offline port
    // (zero network I/O; the shape typosquats and the lockfile facts
    // still answer) and the response names the mode it answered in.
    type: 'PACKAGES_CHECK',
    request: s.object({
      ws: s.optional(s.string().max(200)),
      text: s.string().min(1).max(200_000),
      allowNetwork: s.optional(s.boolean()),
    }),
    response: s.object({
      ok: s.optional(s.boolean()),
      mode: s.union(s.literal('offline'), s.literal('network')),
      checked: s.number(),
      flagged: s.number(),
      findings: s.array(
        s.object({
          name: s.string(),
          ecosystem: s.union(
            s.union(s.literal('npm'), s.literal('pypi')),
            s.union(s.literal('crates'), s.literal('go'))
          ),
          verdict: s.union(
            s.union(
              s.union(s.literal('ok'), s.literal('nonexistent')),
              s.union(s.literal('typosquat'), s.literal('very-new'))
            ),
            s.union(
              s.union(s.literal('low-usage'), s.literal('deprecated')),
              s.union(s.literal('license-blocked'), s.literal('unknown'))
            )
          ),
          evidence: s.array(s.string()),
          alternatives: s.array(s.string()),
        })
      ),
    }),
    maxBytes: 1024 * 1024,
    timeoutMs: 20_000,
    idempotent: true,
  },
  'secret.set': {
    // M86 (milestones/M86.md): "Store tokens (GitHub, registries,
    // providers) in the OS keychain via the companion and expose only
    // references to the extension." The VALUE rides this one call (over
    // the paired transport) and lands in the OS keychain — it is never
    // echoed back: every response of the four secret.* methods carries
    // references only. Behind the `secrets` capability + the M74 grant
    // gate (`secret:<ref>` target, high risk) + the M75 audit chain.
    type: 'SECRET_SET',
    request: s.object({
      ref: s.string().min('secret://a/b'.length).max(132),
      value: s.string().min(1).max(8192),
    }),
    response: s.object({
      ok: s.boolean(),
      ref: s.optional(s.string().max(132)),
      rotation: s.optional(s.string().max(16)),
      reason: s.optional(s.string().max(400)),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 30_000,
    idempotent: false,
  },
  'secret.delete': {
    // M86 scope: "Removing a secret revokes dependent features
    // gracefully." The caller names its dependents (the companion
    // refuses an unknown-blast-radius delete); `confirm: true` is the
    // consent; the answer carries the revoke list the UI applies.
    type: 'SECRET_DELETE',
    request: s.object({
      ref: s.string().min('secret://a/b'.length).max(132),
      confirm: s.optional(s.boolean()),
      dependents: s.optional(s.array(s.string().max(64))),
    }),
    response: s.object({
      ok: s.boolean(),
      ref: s.optional(s.string().max(132)),
      revoked: s.optional(s.array(s.string().max(64))),
      reason: s.optional(s.string().max(400)),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 30_000,
    idempotent: false,
  },
  'secret.list': {
    // M86: "expose only references to the extension" — the list answers
    // {ref, lastSet} pairs; there is NO value field to request.
    type: 'SECRET_LIST',
    request: s.object({}),
    response: s.object({
      ok: s.boolean(),
      refs: s.optional(
        s.array(
          s.object({
            ref: s.string().max(132),
            lastSet: s.optional(s.string().max(32)),
          })
        )
      ),
      backend: s.optional(s.string().max(40)),
      reason: s.optional(s.string().max(400)),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 15_000,
    idempotent: true,
  },
  'secret.test': {
    // M86: the add/remove/test UI's reachability probe — the backend
    // answers whether the reference resolves; the value never moves.
    type: 'SECRET_TEST',
    request: s.object({
      ref: s.string().min('secret://a/b'.length).max(132),
    }),
    response: s.object({
      ok: s.boolean(),
      reachable: s.optional(s.boolean()),
      backend: s.optional(s.string().max(40)),
      reason: s.optional(s.string().max(400)),
      error: s.optional(s.string()),
      message: s.optional(s.string()),
    }),
    maxBytes: 16 * 1024,
    timeoutMs: 15_000,
    idempotent: true,
  },
  'live.subscribe': {
    // M100 (milestones/M100.md): "Subscription registry tied to thread and
    // pack." The page subscribes the workspace paths/packs it attached for
    // the conversation's thread key; the companion registry records them
    // and the daemon watcher batches drive the `live.nudge` events within
    // the NUDGE_DEADLINE_MS budget. The background live relay negotiates
    // the `workspace` capability at minor >= 1 — a v1.0 host refuses the
    // session instead of dropping events silently.
    type: 'LIVE_SUBSCRIBE',
    request: s.object({
      threadKey: s.string().min(1).max(200),
      relPaths: s.optional(s.array(s.string().min(1).max(1024))),
      packs: s.optional(s.array(s.string().min(1).max(200))),
    }),
    response: s.object({
      ok: s.boolean(),
      error: s.optional(s.string()),
    }),
    maxBytes: 64 * 1024,
    timeoutMs: 15_000,
    idempotent: false,
  },
  'live.unsubscribe': {
    // M100: the teardown half of the subscription — one thread key clears
    // its whole registry row (the per-thread mute state rides
    // live.setMuted, not unsubscribe).
    type: 'LIVE_UNSUBSCRIBE',
    request: s.object({
      threadKey: s.string().min(1).max(200),
    }),
    response: s.object({
      ok: s.boolean(),
      error: s.optional(s.string()),
    }),
    maxBytes: 4 * 1024,
    timeoutMs: 15_000,
    idempotent: false,
  },
  'live.attach': {
    // M100: the attach press — "Change detection and diff computation vs
    // last attached version." The caller records the version it attached;
    // `hash` is OPTIONAL because the conversation's content may be the
    // M18-masked view while the daemon hashes the raw file — when absent
    // the daemon resolves the current raw hash itself through the M16
    // guard, so the hash-identical skip stays correct on both sides.
    type: 'LIVE_ATTACH',
    request: s.object({
      threadKey: s.string().min(1).max(200),
      relPath: s.string().min(1).max(1024),
      hash: s.optional(s.string().min(8).max(64)),
    }),
    response: s.object({
      ok: s.boolean(),
      error: s.optional(s.string()),
    }),
    maxBytes: 4 * 1024,
    timeoutMs: 15_000,
    idempotent: false,
  },
  'live.setMuted': {
    // M100 risk mitigation: "noisy nudges. Mitigation: debounce and
    // per-thread mute." The card's mute control rides this; a muted thread
    // stays silent in planLiveNudges until the explicit unmute.
    type: 'LIVE_SET_MUTED',
    request: s.object({
      threadKey: s.string().min(1).max(200),
      muted: s.boolean(),
    }),
    response: s.object({
      ok: s.boolean(),
      error: s.optional(s.string()),
    }),
    maxBytes: 4 * 1024,
    timeoutMs: 15_000,
    idempotent: false,
  },

  // -- RFC-0002: companion tool composition with human gates ---------------
  //
  // The composition surface rides the `mcp` capability (it composes the
  // M97 MCP client; no new capability — least privilege). plan carries
  // the SIGNED manifest document (≤ 16 kB) and answers the run id plus
  // the step summary; step executes the next actionable step (or re-emits
  // the pending human gate — a mutating step NEVER calls without its
  // confirm answer); confirm answers the gate; abort fail-closes the run
  // and drains the declared undo chain; status is the read-only view.
  // Runs live only while the caller drives them (no background surface —
  // the RFC's non-goal, enforced fail-closed at the manifest parser).

  'composition.plan': {
    type: 'COMPOSITION_PLAN',
    request: s.object({
      manifest: s.string().min(2).max(16_384),
    }),
    response: s.object({
      ok: s.boolean(),
      error: s.optional(s.string()),
      runId: s.optional(s.string()),
      total: s.optional(s.number()),
      steps: s.optional(
        s.array(
          s.object({
            id: s.string(),
            server: s.string(),
            tool: s.string(),
            mutating: s.boolean(),
          })
        )
      ),
    }),
    maxBytes: 32 * 1024,
    timeoutMs: 15_000,
    idempotent: false,
  },

  'composition.step': {
    type: 'COMPOSITION_STEP',
    request: s.object({
      runId: s.string().min(1).max(120),
    }),
    response: s.object({
      ok: s.boolean(),
      error: s.optional(s.string()),
      state: s.optional(s.string()),
      needsConfirm: s.optional(s.boolean()),
      preview: s.optional(
        s.object({
          stepId: s.string(),
          server: s.string(),
          tool: s.string(),
          mutating: s.boolean(),
          argsBytes: s.number(),
          undoTool: s.optional(s.string()),
        })
      ),
      text: s.optional(s.string()),
      isError: s.optional(s.boolean()),
    }),
    maxBytes: 32 * 1024,
    timeoutMs: 30_000,
    idempotent: false,
  },

  'composition.confirm': {
    type: 'COMPOSITION_CONFIRM',
    request: s.object({
      runId: s.string().min(1).max(120),
      answer: s.union(s.literal('confirm'), s.literal('abort')),
    }),
    response: s.object({
      ok: s.boolean(),
      error: s.optional(s.string()),
      state: s.optional(s.string()),
    }),
    maxBytes: 4 * 1024,
    timeoutMs: 15_000,
    idempotent: false,
  },

  'composition.abort': {
    type: 'COMPOSITION_ABORT',
    request: s.object({
      runId: s.string().min(1).max(120),
    }),
    response: s.object({
      ok: s.boolean(),
      error: s.optional(s.string()),
      state: s.optional(s.string()),
      undone: s.optional(s.array(s.string())),
      undoDenials: s.optional(s.array(s.string())),
    }),
    maxBytes: 8 * 1024,
    timeoutMs: 30_000,
    idempotent: false,
  },

  'composition.status': {
    type: 'COMPOSITION_STATUS',
    request: s.object({
      runId: s.string().min(1).max(120),
    }),
    response: s.object({
      ok: s.boolean(),
      error: s.optional(s.string()),
      state: s.optional(s.string()),
      cursor: s.optional(s.number()),
      executed: s.optional(s.array(s.string())),
      // The named failure that aborted the run (grant target, tool error,
      // user abort) — the honest status a UI/CLI renders.
      abortReason: s.optional(s.string()),
      undoResults: s.optional(
        s.array(
          s.object({
            stepId: s.string(),
            ok: s.boolean(),
          })
        )
      ),
    }),
    maxBytes: 8 * 1024,
    timeoutMs: 15_000,
    idempotent: true,
  },
} satisfies Record<string, MethodDef>

export type CatalogName = keyof typeof CATALOG
export type CatalogEntry<M extends CatalogName> = (typeof CATALOG)[M]
export type CatalogRequest<M extends CatalogName> = InferShape<CatalogEntry<M>['request']>
export type CatalogData<M extends CatalogName> = InferShape<CatalogEntry<M>['response']>

type InferShape<S extends Schema<unknown>> = S extends Schema<infer U> ? U : never

const WIRE_TYPE_INDEX: Map<string, CatalogName> = new Map(
  Object.entries(CATALOG).map(([name, def]) => [def.type, name as CatalogName])
)

/** Look up a catalogue entry by its legacy wire `type` key. */
export function methodByWireType(type: string): CatalogName | undefined {
  return WIRE_TYPE_INDEX.get(type)
}
