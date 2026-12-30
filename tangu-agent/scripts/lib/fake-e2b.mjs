/**
 * A local stand-in for an E2B-compatible sandbox service: the control plane, and envd's commands (Connect streaming
 * JSON) and files. Commands really run, each sandbox in its own directory; the absolute paths a sandbox has
 * (/workspace, /work, /pkgs, /mnt, /opt/account-sandbox) are mapped into it. This is NOT an isolation boundary: only feed it code you trust.
 *
 * With `container` (a docker image) every sandbox is a container of its own instead, with real absolute paths. That is the
 * mode for commands a model makes up.
 *
 * Checked against the official SDK by scripts/remote-sandbox-trial.mjs --fake.
 * `behaviour` switches faults on; `requests` records what arrived, with headers and bodies.
 */
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';

const MAPPED = /(\/tmp\/\.tangu-sandbox|\/opt\/account-sandbox|\/opt\/skills|\/workspace|\/work|\/pkgs|\/mnt)(?=[/'"\s]|$)/gm;
const ONLINE_ONLY = /'probe'/;
/** A call of the program for the engine's tools: its input is base64, so the paths in it are mapped here, and back in the answer. */
const TOOL_CALL = /(tools\.py' '[a-z]+' '[^']+' '[^']+' ')([A-Za-z0-9+/=]+)(')/;
const TOOL_PATHS = ['path', 'from', 'to', 'cwd', 'work'];
const run = promisify(execFile);

export async function startFakeE2b(options = {}) {
  const apiKey = options.apiKey ?? 'e2b_00000000000000000000000000000000000000fa';
  const behaviour = {
    ignoreOffline: false,      // the create flag has no effect
    ignoreNetworkUpdate: false, // neither has PUT …/network
    createDelayMs: 0,
    failCreate: null,          // { status, message }
    loseCreateAnswer: false,   // the sandbox is made, the connection breaks before the answer
    createdDomain: null,       // the domain the create answer names
    ignoreKill: false,         // DELETE fails with 500
    dropUploads: null,         // RegExp: cut the connection of uploads whose path matches
    dropCommands: null,        // RegExp: cut the connection of matching commands after dropAfterMs
    dropAfterMs: 50,
    cpuCount: 1, memoryMB: 1024,
    ignoreMetadataFilter: false,
    pip: null,                 // (command, sandbox, root) => { stdout, stderr, exitCode }: replaces real pip
    lifetimeScale: 1,          // 0.01 = a lifetime of 100 s lasts 1 s
    ...options.behaviour,
  };
  const sandboxes = new Map();
  const requests = [];
  const ended = [];
  const children = new Set();

  // What "the internet" is for this fake: one local port. Offline sandboxes are pointed at a closed one.
  const internet = net.createServer((socket) => socket.end());
  await new Promise((resolve) => internet.listen(0, '127.0.0.1', resolve));
  const target = `127.0.0.1:${internet.address().port}`;

  // Commands here run on the developer's machine: `sudo` must never reach the real one.
  const bin = await mkdtemp('/tmp/fe2b-bin-');
  await writeFile(path.join(bin, 'sudo'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });

  const map = (root, value) => value.replace(MAPPED, (found) => path.join(root, found === '/tmp/.tangu-sandbox' ? 'a' : found === '/opt/account-sandbox' ? 's' : found.slice(1)));
  const mapInput = (root, text) => { const o = JSON.parse(text); for (const k of TOOL_PATHS) if (typeof o[k] === 'string') o[k] = map(root, o[k]); return JSON.stringify(o); };
  const unmap = (root, text) => {
    const line = text.slice(text.indexOf('\n') + 1).trimEnd();
    if (!line.startsWith('{')) return text;
    const plain = line.split(`${root}/s/`).join('/opt/account-sandbox/').split(`${root}/`).join('/').split(root).join('/');
    return `${plain.length}\n${plain}\n`;
  };
  const publicView = (box) => ({ sandboxID: box.id, templateID: box.templateID, alias: box.templateID, clientID: 'fake', envdVersion: '0.5.7', domain: null,
    envdAccessToken: box.token, ...(box.trafficToken ? { trafficAccessToken: box.trafficToken } : {}), metadata: box.metadata, state: box.state, cpuCount: behaviour.cpuCount, memoryMB: behaviour.memoryMB,
    startedAt: new Date(box.startedAt).toISOString(), endAt: new Date(box.endAt).toISOString() });
  const lifetime = (box, seconds) => {
    clearTimeout(box.timer);
    box.endAt = Date.now() + seconds * 1000 * behaviour.lifetimeScale;
    box.timer = setTimeout(() => void end(box, 'timeout'), box.endAt - Date.now());
    box.timer.unref();
  };
  async function end(box, why) {
    if (!sandboxes.delete(box.id)) return;
    clearTimeout(box.timer);
    ended.push({ id: box.id, why, metadata: box.metadata, aliveMs: Date.now() - box.startedAt });
    for (const child of box.children) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }
    if (box.container) await run('docker', ['rm', '-f', box.container]).catch(() => {});
    try { for (const pid of readFileSync(path.join(box.root, 'a', 'pids'), 'utf8').split(' ')) { for (const p of [-pid, Number(pid)]) try { process.kill(p, 'SIGKILL'); } catch { /* gone */ } } } catch { /* never started */ }
    await rm(box.root, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }

  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body === undefined ? undefined : JSON.stringify(body)); };
  const envelope = (flags, body) => { const data = Buffer.from(JSON.stringify(body)); const head = Buffer.alloc(5); head[0] = flags; head.writeUInt32BE(data.length, 1); return Buffer.concat([head, data]); };
  const readBody = async (req) => { const parts = []; for await (const part of req) parts.push(part); return Buffer.concat(parts); };

  async function control(req, res, url, body) {
    if (req.headers['x-api-key'] !== apiKey) return json(res, 401, { code: 401, message: `Invalid API key ${req.headers['x-api-key']}` });
    const input = body.length ? JSON.parse(body.toString()) : {};
    if (req.method === 'POST' && url.pathname === '/sandboxes') {
      if (behaviour.createDelayMs) await new Promise((resolve) => setTimeout(resolve, behaviour.createDelayMs));
      if (behaviour.failCreate) return json(res, behaviour.failCreate.status, { code: behaviour.failCreate.status, message: behaviour.failCreate.message });
      const id = `fake${randomUUID().replace(/-/g, '').slice(0, 16)}`;
      const root = await mkdtemp('/tmp/fe2b-'); // short: Unix socket paths are limited to about 100 characters
      const box = { id, root, templateID: input.templateID, metadata: input.metadata ?? {}, token: `tok_${randomUUID()}`, state: 'running', startedAt: Date.now(),
        online: input.allow_internet_access !== false || behaviour.ignoreOffline, children: new Set(),
        trafficToken: input.network?.allowPublicTraffic === false ? `traffic_${randomUUID()}` : null };
      if (options.container) {
        box.container = `tangu-${id}`;
        await run('docker', ['run', '-d', '--rm', '--name', box.container, '--memory', '2g', '--pids-limit', '512', ...(options.containerArgs ?? []), options.container, 'sleep', 'infinity']);
        // Ports of this machine, at the same address inside: the addresses a sandbox is given name 127.0.0.1.
        for (const port of options.containerPorts ?? []) await run('docker', ['exec', '-d', '-u', 'root', box.container, 'node', '-e',
          `require('net').createServer((s) => { const c = require('net').connect(${port}, 'host.docker.internal'); s.on('error', () => c.destroy()); c.on('error', () => s.destroy()); s.pipe(c).pipe(s); }).listen(${port}, '127.0.0.1')`]);
      }
      sandboxes.set(id, box);
      lifetime(box, input.timeout ?? 15);
      if (behaviour.loseCreateAnswer) return res.destroy();
      return json(res, 201, { ...publicView(box), domain: behaviour.createdDomain });
    }
    if (req.method === 'GET' && url.pathname === '/v2/sandboxes') {
      const wanted = [...new URLSearchParams(url.searchParams.get('metadata') ?? '')].map(([k, v]) => [decodeURIComponent(k), decodeURIComponent(v)]);
      return json(res, 200, [...sandboxes.values()].filter((box) => behaviour.ignoreMetadataFilter || wanted.every(([k, v]) => box.metadata[k] === v)).map(publicView));
    }
    const [, id, action] = /^\/sandboxes\/([^/]+)(?:\/(\w+))?$/.exec(url.pathname) ?? [];
    const box = sandboxes.get(id);
    if (!box) return json(res, 404, { code: 404, message: `sandbox ${id} not found` });
    if (req.method === 'GET' && !action) return json(res, 200, publicView(box));
    if (req.method === 'DELETE' && !action && behaviour.ignoreKill) return json(res, 500, { code: 500, message: 'try later' });
    if (req.method === 'DELETE' && !action) { await end(box, 'killed'); res.writeHead(204); return res.end(); }
    if (req.method === 'POST' && action === 'timeout') { lifetime(box, input.timeout); res.writeHead(204); return res.end(); }
    if (req.method === 'POST' && action === 'pause') { box.state = 'paused'; clearTimeout(box.timer); res.writeHead(204); return res.end(); }
    if (req.method === 'POST' && action === 'connect') { box.state = 'running'; lifetime(box, input.timeout ?? 15); return json(res, 200, publicView(box)); }
    if (req.method === 'PUT' && action === 'network') { if (!behaviour.ignoreNetworkUpdate) box.online = false; res.writeHead(204); return res.end(); }
    return json(res, 404, { code: 404, message: 'no such call' });
  }

  async function envd(req, res, url, body, box) {
    if (!box || box.state !== 'running') return json(res, 502, { code: 502, message: 'The sandbox was not found', sandboxId: req.headers['e2b-sandbox-id'] });
    if (req.headers['x-access-token'] !== box.token) return json(res, 401, { code: 401, message: 'invalid access token' });
    if (box.trafficToken && req.headers['e2b-traffic-access-token'] !== box.trafficToken) return json(res, 403, { code: 403, message: 'public traffic is not allowed' });
    if (url.pathname === '/health') { res.writeHead(204); return res.end(); }
    if (url.pathname === '/files' && box.container) {
      const name = url.searchParams.get('path');
      if (req.method === 'POST') {
        const form = await new Response(body, { headers: { 'content-type': req.headers['content-type'] } }).formData();
        const put = spawn('docker', ['exec', '-i', '-u', 'user', box.container, 'sh', '-c', 'mkdir -p "$(dirname "$1")" && cat > "$1"', 'sh', name], { stdio: ['pipe', 'ignore', 'inherit'] });
        put.stdin.end(Buffer.from(await form.get('file').arrayBuffer()));
        const code = await new Promise((resolve) => put.on('close', resolve));
        return json(res, code ? 500 : 200, code ? { code: 500, message: 'the file could not be written' } : [{ name: path.basename(name), type: 'file', path: name }]);
      }
      const get = spawn('docker', ['exec', '-u', 'user', box.container, 'cat', name], { stdio: ['ignore', 'pipe', 'ignore'] }), parts = [];
      for await (const part of get.stdout) parts.push(part);
      if (await new Promise((resolve) => (get.exitCode === null ? get.on('close', resolve) : resolve(get.exitCode)))) return json(res, 404, { code: 404, message: 'file not found' });
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return res.end(Buffer.concat(parts));
    }
    if (url.pathname === '/files') {
      const file = map(box.root, url.searchParams.get('path'));
      if (req.method === 'POST') {
        if (behaviour.dropUploads?.test(file)) return res.destroy();
        let data = body;
        if (/multipart/.test(req.headers['content-type'] ?? '')) {
          const form = await new Response(body, { headers: { 'content-type': req.headers['content-type'] } }).formData();
          data = Buffer.from(await form.get('file').arrayBuffer());
        }
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, /\/a\/(agent|driver)\.py$/.test(file) ? map(box.root, data.toString('utf8')) : /\/s\/tools\/calls\/[^/]+\.in$/.test(file) ? mapInput(box.root, data.toString('utf8')) : data);
        return json(res, 200, [{ name: path.basename(file), type: 'file', path: url.searchParams.get('path') }]);
      }
      const info = await stat(file).catch(() => null);
      if (!info?.isFile()) return json(res, 404, { code: 404, message: 'file not found' });
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': info.size });
      return createReadStream(file).pipe(res);
    }
    if (url.pathname === '/process.Process/Start') {
      const input = JSON.parse(body.subarray(5, 5 + body.readUInt32BE(1)).toString());
      let command = input.process.args.at(-1);
      res.writeHead(200, { 'content-type': 'application/connect+json' });
      const send = (event) => res.write(envelope(0, { event }));
      if (behaviour.dropCommands?.test(command)) setTimeout(() => res.destroy(), behaviour.dropAfterMs);
      const pip = behaviour.pip && /^python3 -m 'pip'/.test(command);
      if (pip) {
        const r = await behaviour.pip(command, box, box.root);
        send({ start: { pid: 1 } });
        for (const stream of ['stdout', 'stderr']) if (r[stream]) send({ data: { [stream]: Buffer.from(r[stream]).toString('base64') } });
        send({ end: { exitCode: r.exitCode || undefined, exited: true, status: `exit status ${r.exitCode}` } });
        return res.end(envelope(2, {}));
      }
      if (ONLINE_ONLY.test(command)) command = `${command.slice(0, command.indexOf("'probe'"))}'probe' '${box.online ? target : '127.0.0.1:1'}'`;
      const tool = !box.container && command.includes("tools.py' '");
      if (tool) command = command.replace(TOOL_CALL, (_, a, input, z) => a + Buffer.from(mapInput(box.root, Buffer.from(input, 'base64').toString('utf8'))).toString('base64') + z);
      const child = box.container ? spawn('docker', ['exec', '-u', 'user', '-w', input.process.cwd ?? '/home/user', box.container, '/bin/bash', '-l', '-c', command], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
        : spawn('/bin/bash', ['-c', map(box.root, command)], { cwd: input.process.cwd ? map(box.root, input.process.cwd) : box.root, detached: true,
        env: { PATH: `${bin}:${process.env.PATH}`, HOME: box.root, ...(input.process.envs ?? {}) }, stdio: ['ignore', 'pipe', 'pipe'] });
      box.children.add(child); children.add(child);
      send({ start: { pid: child.pid } });
      const held = [];
      if (tool) child.stdout.on('data', (data) => held.push(data));
      for (const stream of tool ? ['stderr'] : ['stdout', 'stderr']) child[stream].on('data', (data) => { if (!res.destroyed) send({ data: { [stream]: data.toString('base64') } }); });
      child.on('close', (code) => {
        box.children.delete(child); children.delete(child);
        // Like the real service: zero values are left out of the JSON.
        if (tool && !res.destroyed) send({ data: { stdout: Buffer.from(unmap(box.root, Buffer.concat(held).toString('utf8'))).toString('base64') } });
        if (!res.destroyed) { send({ end: { ...(code ? { exitCode: code } : {}), exited: true, status: `exit status ${code}` } }); res.end(envelope(2, {})); }
      });
      return;
    }
    if (url.pathname === '/process.Process/SendSignal') {
      const { process: selector } = JSON.parse(body.toString());
      try { process.kill(-Number(selector.pid), 'SIGKILL'); return json(res, 200, {}); } catch { return json(res, 404, { code: 'not_found', message: 'process not found' }); }
    }
    return json(res, 404, { code: 'unimplemented', message: url.pathname });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://fake');
      const body = await readBody(req);
      const plane = req.headers['e2b-sandbox-id'] ? 'data' : 'control';
      requests.push({ plane, method: req.method, path: url.pathname, query: url.search, headers: { ...req.headers }, body: body.toString('utf8') });
      if (plane === 'data') await envd(req, res, url, body, sandboxes.get(req.headers['e2b-sandbox-id']));
      else await control(req, res, url, body);
    } catch (error) { if (!res.headersSent) json(res, 500, { code: 500, message: String(error?.stack || error) }); else res.destroy(); }
  });
  await new Promise((resolve) => server.listen(options.port ?? 0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${server.address().port}`;
  return {
    apiUrl: address, sandboxUrl: address, domain: 'sandbox.invalid', apiKey, behaviour, sandboxes, requests, ended,
    file: (id, name) => readFile(path.join(sandboxes.get(id).root, 'workspace', name)),
    async stop() {
      for (const box of [...sandboxes.values()]) await end(box, 'stopped');
      server.closeAllConnections(); internet.close();
      await rm(bin, { recursive: true, force: true });
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
