import { lookup } from 'node:dns/promises'
import { createServer, request } from 'node:http'
import { createConnection, isIP } from 'node:net'
import { isPrivateIp } from './netGuard'

type Address = { address: string; family: number; port?: number }

/** Pin each proxied connection to a checked address. Checking DNS separately from Chromium's connect can race DNS changes. */
export async function startBrowserControlProxy(fixtureOrigin?: string, bench?: (host: string) => Promise<Address | null>): Promise<string> {
  async function target(url: URL): Promise<Address> {
    if (url.username || url.password || !['http:', 'https:'].includes(url.protocol)) throw Error('Invalid browser destination')
    const hostname = url.hostname.replace(/^\[|\]$/g, '')
    const mapped = await bench?.(hostname)
    if (mapped) return mapped
    const addresses = await lookup(hostname, { all: true })
    const fixture = url.origin === fixtureOrigin && hostname === '127.0.0.1'
    if (!addresses.length || (!fixture && addresses.some(({ address }) => isPrivateIp(address)))) throw Error('Private browser destination')
    return addresses.find(({ family }) => family === 4) ?? addresses[0]
  }
  const server = createServer(async (incoming, outgoing) => {
    try {
      const url = new URL(incoming.url ?? '')
      if (url.protocol !== 'http:') throw Error('Use CONNECT for TLS')
      const { address, family, port } = await target(url)
      if (incoming.destroyed || outgoing.destroyed) return
      const { 'proxy-authorization': _auth, 'proxy-connection': _connection, ...headers } = incoming.headers
      const upstream = request({
        host: address, family, port: port ?? Number(url.port || 80), method: incoming.method,
        path: url.pathname + url.search, headers: { ...headers, host: url.host }, agent: false,
      }, response => {
        outgoing.writeHead(response.statusCode ?? 502, response.headers)
        response.pipe(outgoing)
      })
      upstream.on('error', () => {
        if (!outgoing.headersSent) outgoing.writeHead(502).end()
        else outgoing.destroy()
      })
      upstream.setTimeout(30_000, () => upstream.destroy())
      outgoing.on('close', () => upstream.destroy())
      incoming.pipe(upstream)
    } catch { if (!outgoing.headersSent) outgoing.writeHead(403).end() }
  })
  server.on('connect', async (incoming, client, head) => {
    const fail = () => { if (!client.destroyed) client.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n') }
    client.on('error', () => {})
    try {
      const authority = incoming.url ?? ''
      if (!/^(?:\[[a-f0-9:.]+\]|[a-z0-9.-]+):\d{1,5}$/i.test(authority)) return fail()
      const url = new URL('https://' + authority)
      const { address, family, port } = await target(url)
      if (client.destroyed) return
      const remote = createConnection({ host: address, family, port: port ?? Number(url.port || 443) })
      remote.setTimeout(90_000, () => remote.destroy())
      client.once('close', () => remote.destroy())
      remote.once('error', () => { if (remote.connecting) fail(); else client.destroy() })
      remote.once('close', () => client.destroy())
      remote.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        if (head.length) remote.write(head)
        client.pipe(remote).pipe(client)
      })
    } catch { fail() }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  server.unref()
  const address = server.address()
  if (!address || typeof address === 'string' || !isIP(address.address)) throw Error('Browser proxy did not bind locally')
  return 'http://127.0.0.1:' + address.port
}
