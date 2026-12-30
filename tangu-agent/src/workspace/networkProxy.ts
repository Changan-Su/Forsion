/**
 * The network of one approved command. The sandbox lets it reach a single loopback port, this proxy, and the proxy connects only to
 * the hosts the owner saw on the card. Names are resolved here and private addresses refused, so an approved host cannot lead back
 * into the owner's own network.
 */
import http from 'node:http';
import net from 'node:net';
import { resolvePublicHttpUrl } from '../core/util/urlSafety.js';

export interface NetworkProxy { port: number; /** Hosts that were refused, for the answer to the model. */ refused: Set<string>; close(): Promise<void> }

const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
/** Exact names only: no wildcards, addresses or ports. null = not usable. */
export function normalizeHosts(value: unknown): string[] | null {
  if (!Array.isArray(value) || !value.length || value.length > 10) return null;
  const hosts = value.map((h) => String(h).trim().toLowerCase());
  return hosts.every((h) => HOST.test(h) && !net.isIP(h) && h !== 'localhost') ? [...new Set(hosts)] : null;
}

export async function startNetworkProxy(hosts: string[], resolve: (url: string) => Promise<{ addresses: string[] }> = resolvePublicHttpUrl): Promise<NetworkProxy> {
  const allowed = new Set(hosts);
  const refused = new Set<string>();
  const sockets = new Set<net.Socket>();
  const track = (s: net.Socket): void => { sockets.add(s); s.once('close', () => sockets.delete(s)); s.on('error', () => s.destroy()); };
  const connect = async (host: string, port: number): Promise<net.Socket> => {
    if (!allowed.has(host) || (port !== 443 && port !== 80)) { refused.add(host); throw new Error('host not approved'); }
    const { addresses } = await resolve(`${port === 80 ? 'http' : 'https'}://${host}/`);
    const socket = net.connect({ host: addresses[0], port });
    track(socket);
    await new Promise<void>((ok, fail) => { socket.once('connect', ok); socket.once('error', fail); socket.setTimeout(20_000, () => { socket.destroy(); fail(new Error('timed out')); }); });
    socket.setTimeout(0);
    return socket;
  };
  const server = http.createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '');
      if (url.protocol !== 'http:') throw new Error('unsupported');
      const socket = await connect(url.hostname.toLowerCase(), Number(url.port || 80));
      const out = http.request({ createConnection: () => socket, method: req.method, path: url.pathname + url.search, headers: { ...req.headers, host: url.host, connection: 'close' } }, (r) => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
      out.on('error', () => res.destroy());
      req.pipe(out);
    })().catch(() => { if (!res.headersSent) res.writeHead(403); res.end('This host was not approved for the command.\n'); });
  });
  server.on('connection', track);
  server.on('connect', (req, client, head) => {
    const [host = '', port = ''] = String(req.url).split(':');
    connect(host.toLowerCase(), Number(port)).then((upstream) => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client); client.pipe(upstream);
      client.once('close', () => upstream.destroy()); upstream.once('close', () => client.destroy());
    }, () => client.end('HTTP/1.1 403 Host not approved\r\n\r\n'));
  });
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', ok); });
  return {
    port: (server.address() as net.AddressInfo).port, refused,
    close: () => new Promise((done) => { for (const s of sockets) s.destroy(); server.close(() => done()); }),
  };
}
