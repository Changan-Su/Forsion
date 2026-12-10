import { promises as fs } from 'node:fs'
import path from 'node:path'
import { protocol } from 'electron'
import { installedDirFor } from './builtinPlugins'

const types: Record<string, string> = { js: 'text/javascript', css: 'text/css', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf' }
const asset = /^(renderer\.(js|css)|excalidraw\.(js|css)|fonts\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.-]+\.(woff2?|ttf))$/

export function registerXuanProtocol(pluginsRoot: string): void {
  protocol.handle('forsion-xuan', async request => {
    const url = new URL(request.url)
    const [, version, ...parts] = url.pathname.split('/')
    const name = parts.join('/')
    if (url.host !== 'runtime' || !asset.test(name)) return new Response(null, { status: 404 })
    try {
      const dir = await installedDirFor(pluginsRoot, 'forsion-xuan')
      if (!dir) return new Response(null, { status: 404 })
      const manifest = JSON.parse(await fs.readFile(path.join(dir, 'manifest.json'), 'utf8'))
      if (manifest.id !== 'forsion-xuan' || manifest.version !== version) return new Response(null, { status: 404 })
      const root = await fs.realpath(path.dirname(dir))
      const file = path.join(root, path.basename(dir), 'assets', name)
      if (await fs.realpath(file) !== file) return new Response(null, { status: 403 })
      return new Response(new Uint8Array(await fs.readFile(file)), { headers: {
        'Content-Type': types[name.split('.').pop()!], 'Access-Control-Allow-Origin': '*', 'X-Content-Type-Options': 'nosniff',
      } })
    } catch { return new Response(null, { status: 404 }) }
  })
}
