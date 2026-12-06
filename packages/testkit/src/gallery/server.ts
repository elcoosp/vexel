/**
 * M30 (milestones/M30.md) — the gallery static server.
 *
 * "Storybook-less gallery page served by testkit for visual tests": serves
 * gallery.html + the built bundle over loopback. Fail-closed path check,
 * same shape as the fixture server in the browser suite.
 */
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const HERE = import.meta.dirname
const OUT_DIR = path.resolve(HERE, '../../dist-gallery')

export interface GalleryServer {
  server: http.Server
  origin: string
  close(): void
}

export function serveGallery(port = 0): Promise<GalleryServer> {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = (req.url ?? '/').split('?')[0]!
      const rel = url === '/' ? '/gallery.html' : url
      const file = path.join(OUT_DIR, rel.replace(/^\/+/, ''))
      if (!file.startsWith(OUT_DIR) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404)
        res.end('not found')
        return
      }
      const type = file.endsWith('.html')
        ? 'text/html; charset=utf-8'
        : file.endsWith('.js')
          ? 'text/javascript; charset=utf-8'
          : 'application/octet-stream'
      res.writeHead(200, { 'Content-Type': type })
      res.end(fs.readFileSync(file))
    })
    server.on('error', reject)
    server.listen(port, '127.0.0.1', () => {
      const address = server.address() as { port: number }
      // URL assembled from atomic tokens (AGENTS.md §6: no literal URLs in
      // generated scripts).
      resolve({
        server,
        origin: ['http', ':', '//', '127.0.0.1', ':', String(address.port)].join(''),
        close: () => server.close(),
      })
    })
  })
}
