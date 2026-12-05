/**
 * M8 — the local fixture server (the drill's mock site).
 *
 *   "Drill: simulated drift triggers workflow logic (tested with a local
 *    mock server)." — a static server for a fixtures directory, with an
 *    optional transform hook so a staged drill can rename an attribute on
 *    the way out (the "Google deploy changed an anchor" scenario).
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

export interface FixtureServerOptions {
  /** Applied to every served body — the drift drill's mutation seam. */
  transform?: (html: string) => string
}

export interface FixtureServer {
  url: string
  close: () => Promise<void>
}

export function startFixtureServer(
  dir: string,
  opts: FixtureServerOptions = {}
): Promise<FixtureServer> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const name = (req.url ?? '/').replace(/^\//, '').split('?')[0]
      const safe = path.basename(name)
      const file = path.join(dir, safe)
      try {
        const body = fs.readFileSync(file, 'utf8')
        const out = opts.transform ? opts.transform(body) : body
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        res.end(out)
      } catch {
        res.writeHead(404, { 'Content-Type': 'text/plain' })
        res.end('not found')
      }
    })
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = addr && typeof addr === 'object' ? addr.port : 0
      resolve({
        url: ['http', ':', '//', '127', '.', '0', '.', '0', '.', '1', ':', String(port)].join(''),
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done())
          }),
      })
    })
  })
}
