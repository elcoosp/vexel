/**
 * M128 (milestones/M128.md) — the /v1/knowledge routes.
 *
 *   "Index and attach local documents (PDF, Markdown, HTML, DOCX, EPUB)
 *    using companion-side extractors with chunking and semantic
 *    retrieval."
 *
 * Thin HTTP adapter over the shared engine (knowledge/service.ts, PAT-09
 * with the companion knowledge.* methods): the M16 guard resolves every
 * workspace and document path (realpath confinement), the M16 policy
 * deny globs ride the ingest gate, and the attach text passes the M18
 * outbound secret scan before it leaves the daemon.
 */
import type { RouteDeps, RouteHandler } from './routes.ts'
import type { GuardResult } from './workspaces.ts'
import { deniedGuard, failure, ok, scanOutbound, wsFromBody } from './routes.ts'
import { runKnowledgeAction, type KnowledgeAction } from '../knowledge/service.ts'

export function knowledgeRouteHandler(
  deps: RouteDeps,
  mode: 'v2' | 'legacy',
  action: KnowledgeAction
): RouteHandler {
  return async (ctx) => {
    try {
      const body = await ctx.jsonBody()
      const num = (value: unknown): number | undefined =>
        typeof value === 'number' && Number.isInteger(value) ? value : undefined
      const nums = (value: unknown): number[] =>
        Array.isArray(value)
          ? value.filter((v): v is number => typeof v === 'number' && Number.isInteger(v))
          : []
      const modeUnion = (value: unknown): 'auto' | 'semantic' | 'text' | undefined =>
        value === 'semantic' || value === 'text' || value === 'auto' ? value : undefined

      if (action === 'list' || action === 'search') {
        // No document path — the workspace resolves in dir mode.
        const resolved = await resolveWorkspace(deps, body, 'dir', '')
        const policy = await deps.guard.policyFor(resolved.workspace)
        const answer = await runKnowledgeAction(
          action,
          {
            q: typeof body.q === 'string' ? body.q : '',
            limit: num(body.limit),
            mode: modeUnion(body.mode),
          },
          {
            workspacePath: resolved.workspace.path,
            denyGlobs: policy.denyGlobs ?? [],
            scanOutboundText: (content) => scanOutbound(deps, content, ''),
          }
        )
        return ok(answer)
      }

      const relPath = typeof body.path === 'string' ? body.path : ''
      const resolved = await resolveWorkspace(deps, body, 'read', relPath)
      const policy = await deps.guard.policyFor(resolved.workspace)
      const answer = await runKnowledgeAction(
        action,
        {
          path: relPath,
          absPath: resolved.abs,
          chunkIds: nums(body.chunkIds),
          maxChunks: num(body.maxChunks),
        },
        {
          workspacePath: resolved.workspace.path,
          denyGlobs: policy.denyGlobs ?? [],
          scanOutboundText: (content) => scanOutbound(deps, content, relPath),
        }
      )
      return ok(answer)
    } catch (err: unknown) {
      return failure(err, deps, mode)
    }
  }
}

async function resolveWorkspace(
  deps: RouteDeps,
  body: Record<string, unknown>,
  mode: 'read' | 'dir',
  relPath: string
): Promise<Extract<GuardResult, { ok: true }>> {
  // M16: workspace-scoped resolution (unknown ws → 403 E_DENIED); a
  // non-empty relPath resolves through the same realpath confinement.
  const resolved = await deps.guard.resolve(wsFromBody(body), relPath, mode)
  if (!resolved.ok) throw deniedGuard(resolved)
  return resolved
}
