# Vexel Bridge API (v1)

Generated from the bridge route table — the single source of truth is
`packages/bridge/src/v2/routes.ts` (M14). The docs-match-code test
(`packages/bridge/test/v2-server.unit.test.ts`) fails when this file
drifts from the table, so do not edit by hand: change a route
descriptor and regenerate with `node scripts/generate-bridge-api-docs.ts`.

The legacy v0.3.x paths (`/health`, `/skills`, `/browse`, `/file`,
`/write-file`, `/pack-folder`, `/git-diff`, `/format`, `/skills/*`) stay
served behind the `VEXEL_LEGACY_PATHS` flag for one minor release with a
`Deprecation` response header; new clients use `/v1/*` only.

## Routes

| Method | Path | Auth | Body cap | Since | Summary |
|---|---|---|---|---|---|
| GET | `/v1/health` | public | — | v0.5.0 | Unauthenticated liveness probe with API version negotiation |
| GET | `/v1/workspaces` | credentialed | — | v0.5.0 | List the registered workspaces the picker rides (M16: id, name, readonly — never the absolute path) |
| GET | `/v1/skills` | credentialed | — | v0.5.0 | List locally installed skills (M24: metadata + lengths; content on demand) |
| GET | `/v1/skills/search` | credentialed | — | v0.5.0 | Search the configured skill registries (M90 multi-registry: ETag cache, publisher verification, ranked; degrades with named per-source errors) |
| POST | `/v1/skills/install` | credentialed | 64 KB | v0.5.0 | Install a remote skill (repo, optional name) into the managed skills root |
| POST | `/v1/skills/remove` | credentialed | 64 KB | v0.5.0 | Remove an installed skill by id (optional explicit directory) |
| POST | `/v1/skills/save` | credentialed | 64 KB | v0.6.0 | Save an authored SKILL.md draft into the managed skills root (planSkillSave gated; invalid drafts refuse without force) |
| POST | `/v1/skills/review` | credentialed | 8 KB | v0.6.0 | Record the explicit review verdict for a quarantined skill (trust or reject) |
| POST | `/v1/skills/update-check` | credentialed | 8 KB | v0.6.0 | Diff an installed skill against the latest upstream commit (no mutation) |
| POST | `/v1/skills/update` | credentialed | 8 KB | v0.6.0 | Apply a reviewed skill update (re-quarantines until re-review) |
| GET | `/v1/skills/:id` | credentialed | — | v0.6.0 | Fetch one skill on demand: metadata, review file and (if trusted) content |
| GET | `/v1/skills/:id/refs/:refPath` | credentialed | — | v0.6.0 | Fetch one reference file of one skill on demand (lazy references) |
| GET | `/v1/fs/browse` | credentialed | — | v0.5.0 | List or search workspace files and folders (abort-aware, capped at 1000 entries) |
| GET | `/v1/fs/file` | credentialed | — | v0.5.0 | Read one workspace file inside the read-allowlist extensions and size cap |
| POST | `/v1/fs/write` | credentialed | 600 KB | v0.5.0 | Write one workspace file under the shared write-deny policy |
| POST | `/v1/fs/write/confirm` | credentialed | 16 KB | v0.5.0 | Apply a previously planned workspace write (needs-confirm plan id) |
| POST | `/v1/fs/undo` | credentialed | 16 KB | v0.5.0 | Undo a journaled workspace write (restore previous bytes or remove a created file) |
| POST | `/v1/secrets/allow` | credentialed | 4 KB | v0.5.0 | Add a justified, expiring secret-scan allowlist entry (M18: path glob, optional rule ids, TTL) |
| POST | `/v1/privacy/forget` | credentialed | 4 KB | v0.5.0 | Purge bridge-side user data (M20: write journal rings + secret allowlist) for the Forget-everything flow |
| GET | `/v1/fs/pack` | credentialed | — | v0.5.0 | Pack a workspace folder into a fenced context document via the core planner |
| POST | `/v1/context/plan` | credentialed | 64 KB | v0.8.0 | Plan a token-budgeted context bundle for a workspace dir (M43 engine: ignores, ordering, truncation, reasons) |
| POST | `/v1/repo/map` | credentialed | 16 KB | v0.8.0 | Render a token-budgeted repo map for a workspace dir (M44: tree-sitter outlines, reference-graph ranking, budgeted signatures) |
| GET | `/v1/commands` | credentialed | — | v1.2.0 | List the workspace command definitions from .vexel/config.toml (M76: name, argv, cwd, env allowlist, timeout) |
| POST | `/v1/commands/run` | credentialed | 4 KB | v1.2.0 | Run a configured command by name (M76: no shell, config argv only, env allowlist, tree-kill timeout, output caps) |
| POST | `/v1/search/code` | credentialed | 16 KB | v1.1.0 | Search workspace code: text or symbol mode, glob filters, snippet windows with line ranges, deny + secret-scan respect (M72 engine) |
| POST | `/v1/knowledge/list` | credentialed | 16 KB | v2.5.0 | List the workspace knowledge library (M128: one metadata row per stored document, lazy content) |
| POST | `/v1/knowledge/index` | credentialed | 16 KB | v2.5.0 | Ingest one workspace document into the knowledge store (M128: guard + ingest gate + extract + chunk + embed) |
| POST | `/v1/knowledge/attach` | credentialed | 64 KB | v2.5.0 | Attach selected knowledge chunks with provenance (M128: citation blocks, M18 outbound scan) |
| POST | `/v1/knowledge/search` | credentialed | 16 KB | v2.5.0 | Fused semantic + lexical search over the stored knowledge chunks (M128: M106 vectors + core trigram) |
| POST | `/v1/knowledge/remove` | credentialed | 16 KB | v2.5.0 | Remove one document and its derived knowledge chunks (M128: cascading delete) |
| POST | `/v1/packs` | credentialed | 2 MB | v0.8.0 | Save or update a named context pack (M45: validated v1 schema, workspace-local .vexel/packs storage) |
| GET | `/v1/packs` | credentialed | — | v0.8.0 | List the workspace context packs (M45) with selection counts and attach state |
| GET | `/v1/packs/:id` | credentialed | — | v0.8.0 | Read one validated context pack (M45 v1 schema) for re-attach |
| POST | `/v1/packs/:id/attach` | credentialed | 4 KB | v0.8.0 | Attach a context pack: stamp the current content-hash snapshot (M45 quick re-pack baseline) |
| POST | `/v1/packs/:id/freshness` | credentialed | 4 KB | v0.8.0 | Compute context-pack freshness vs the working tree (M45: changed/missing, confirm above 20% changed) |
| POST | `/v1/packs/:id/delete` | credentialed | 4 KB | v0.8.0 | Delete a stored context pack (M45; slug-validated id, workspace-local file) |
| GET | `/v1/git/diff` | credentialed | — | v0.5.0 | Fenced working-tree status and diff for a workspace subdirectory |
| POST | `/v1/git/context` | credentialed | 16 KB | v0.8.0 | Mode-aware git context document (M46: staged, worktree, branch, range, commit; file filter, caps, stat-only degradation) |
| POST | `/v1/format` | credentialed | 512 KB | v0.5.0 | Format code through the native formatter chain with fallback engines |
| POST | `/v1/repair/verify` | credentialed | 512 KB | v0.8.0 | Parser-backed repair verification (tree-sitter parse + balance, optional formatter idempotence) |
| POST | `/v1/pair/confirm` | public | 4 KB | v0.5.0 | Exchange the printed 8-char pairing code for a signing key (single use, 120 s validity) |
| POST | `/v1/auth/rotate` | credentialed | — | v0.5.0 | Rotate the calling signing key on demand (new key delivered, old key revoked) |

`Auth: public` routes are reachable without a credential; every other
/v1 route requires a signed request (M15: HMAC-SHA256 over
`method\nurl\nsha256(body)\nts\nnonce`, 30 s skew window, 10k-nonce
replay cache, keys provisioned by the one-time pairing code). The
legacy aliases keep the M0.1 bearer shim until the flag flips.
`Body cap` is the enforced JSON body limit — `—` marks routes that
take no JSON body.

## Status taxonomy

Every route answers errors with a stable code and the correct HTTP
status — there is no 200-with-error.

| Code | HTTP | Meaning |
|---|---|---|
| `E_AUTH` | 401 | Missing or invalid credential (`WWW-Authenticate: Bearer`) |
| `E_ORIGIN` | 403 | Origin header present but not a pinned extension origin |
| `E_HOST` | 421 | `Host` header outside the loopback allowlist (DNS rebinding) |
| `E_DENIED` | 403 | Path/policy denial (traversal, symlink escape, write-deny matrix, extension allowlist) |
| `E_NOT_FOUND` | 404 | Unknown route or missing resource |
| `E_TOO_LARGE` | 413 | Body or file exceeds the route cap |
| `E_INVALID` | 400 | Malformed JSON body or missing required field |
| `E_INTERNAL` | 500 | Unexpected failure; detail only in the server log |

## Lifecycle

- `createServer(opts)` returns `{listen, close}` and never binds a port
  at import time (PAT-09); tests start on `--port 0`.
- EADDRINUSE fails with a remedy message pointing at `--port`.
- A pidfile in the state directory refuses a second live bridge and is
  replaced when stale.
- SIGINT/SIGTERM drain: stop accepting, close, exit 0.
- Work cancels on client disconnect (`req.close`) for browse/search.
