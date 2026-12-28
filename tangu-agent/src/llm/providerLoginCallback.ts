import { once } from 'node:events';
import http from 'node:http';
import type { OAuthProvider } from './providerOAuth.js';

export const loginMessages = {
  zh: {
    busy: '登录端口已被占用。请结束其他登录后重试。',
    bind: '无法启动本机登录服务，请检查网络设置后重试。',
    timeout: '未收到浏览器回调，登录超时。请重新登录。',
    stale: '此登录链接已失效，请使用最近打开的登录页。',
    denied: '未完成授权，请重新登录。',
    network: '无法连接授权服务，请检查网络或系统代理后重新登录。',
    exchange: '授权服务未返回有效的登录凭据，请重新登录。',
    save: '无法保存登录凭据，请检查本机数据目录的读写权限和可用空间。',
    success: '登录成功，可以关闭此页面。',
  },
  en: {
    busy: 'The sign-in port is busy. Finish any other sign-in and try again.',
    bind: 'Could not start the local sign-in service. Check your network settings and try again.',
    timeout: 'Sign-in timed out waiting for the browser. Sign in again.',
    stale: 'This sign-in link has expired. Use the most recent sign-in page.',
    denied: 'Authorization was not completed. Sign in again.',
    network: 'Could not reach the authorization service. Check your network or system proxy and sign in again.',
    exchange: 'The authorization service did not return valid credentials. Sign in again.',
    save: 'Could not save your credentials. Check permissions on the local data folder and available disk space.',
    success: 'Signed in. You can close this tab.',
  },
};

type Messages = typeof loginMessages.en;

export class LoginFailure extends Error {
  constructor(readonly stage: 'network' | 'exchange' | 'save', text: Messages, status?: number) {
    super(text[stage] + (status ? ` (HTTP ${status})` : ''));
  }
}

function reply(res: http.ServerResponse, status: number, message: string): void {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer', Connection: 'close',
  });
  res.end(`<!doctype html><meta charset="utf-8"><title>Forsion</title><body style="font-family:system-ui;display:grid;place-items:center;min-height:100vh;margin:0"><h2>${message}</h2></body>`);
}

/** Keep the registered localhost URI even when the browser and Node prefer different address families. */
async function listen(p: OAuthProvider, servers: http.Server[], text: Messages): Promise<void> {
  const hosts = p.redirectHost === 'localhost' ? ['127.0.0.1', '::1'] : [p.redirectHost];
  for (const host of hosts) {
    const server = http.createServer();
    try {
      server.listen(p.redirectPort, host);
      await once(server, 'listening');
      servers.push(server);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'EADDRINUSE') throw new Error(`${text.busy} (${p.redirectPort})`);
      if (code !== 'EAFNOSUPPORT' && code !== 'EADDRNOTAVAIL' && code !== 'EPROTONOSUPPORT') throw new Error(text.bind);
    }
  }
  if (!servers.length) throw new Error(text.bind);
}

export async function withLoginCallback<T>(
  p: OAuthProvider, state: string, text: Messages, start: () => void, complete: (code: string) => Promise<T>,
): Promise<T> {
  const servers: http.Server[] = [];
  let timer: NodeJS.Timeout | undefined;
  try {
    await listen(p, servers, text);
    const { code, res } = await new Promise<{ code: string; res: http.ServerResponse }>((resolve, reject) => {
      let claimed = false;
      const handle = (req: http.IncomingMessage, res: http.ServerResponse) => {
        if (req.method !== 'GET' || !req.url?.startsWith(p.redirectPath + '?')) { res.writeHead(404).end(); return; }
        const params = new URLSearchParams(req.url.slice(p.redirectPath.length + 1));
        if (claimed || params.get('state') !== state) { reply(res, 400, text.stale); return; }
        // Both listeners share one attempt. A stale tab must never consume it.
        claimed = true;
        const code = params.get('code');
        if (!code || params.has('error')) {
          reply(res, 400, text.denied);
          reject(new Error(text.denied));
          return;
        }
        resolve({ code, res });
      };
      for (const server of servers) {
        server.on('request', handle);
        server.on('error', () => reject(new Error(text.bind)));
      }
      timer = setTimeout(() => reject(new Error(text.timeout)), 5 * 60 * 1000);
      timer.unref();
      start();
    });
    clearTimeout(timer);
    try {
      const result = await complete(code);
      reply(res, 200, text.success);
      return result;
    } catch (err) {
      const stage = err instanceof LoginFailure ? err.stage : 'exchange';
      reply(res, stage === 'save' ? 500 : 502, text[stage]);
      throw err;
    }
  } finally {
    clearTimeout(timer);
    for (const server of servers) server.close();
  }
}
