/**
 * live 台架的「文档没连上」(12-18,forsiondocs 断网腿):以 `node --import` 载进台架起的引擎。
 * TANGU_LIVE_OFFLINE_FLAG 指的文件存在时,解析 forsion.net / www.forsion.net(文档站)一律 ENOTFOUND;文件不在时原样放行。
 * 只让文档站不通,不拔网:模型、api.forsion.net 等别的出站照常(Codex 评审:别误伤别的子域)。产品代码里没有任何测试开关。
 *
 * web_fetch 走 core/util/urlSafety 的 `dns/promises` lookup(连接层再钉住那次解析到的 IP,不二次解析),
 * 所以拦 `dns.promises.lookup` 就够;回调版 `dns.lookup` 一并拦,免得别的取数路径绕过去。
 */
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import { existsSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const FLAG = process.env.TANGU_LIVE_OFFLINE_FLAG;
const blocked = (host) => !!FLAG && typeof host === 'string' && /^(www\.)?forsion\.net\.?$/i.test(host) && existsSync(FLAG);
const notFound = (host) => Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND', errno: -3008, syscall: 'getaddrinfo', hostname: host });

if (FLAG) {
  const lookupP = dnsPromises.lookup.bind(dnsPromises);
  dnsPromises.lookup = (host, ...rest) => (blocked(host) ? Promise.reject(notFound(host)) : lookupP(host, ...rest));
  if (dns.promises && dns.promises !== dnsPromises) {
    const lookupP2 = dns.promises.lookup.bind(dns.promises);
    dns.promises.lookup = (host, ...rest) => (blocked(host) ? Promise.reject(notFound(host)) : lookupP2(host, ...rest));
  }
  const lookupCb = dns.lookup.bind(dns);
  dns.lookup = (host, ...rest) => {
    if (!blocked(host)) return lookupCb(host, ...rest);
    const cb = rest[rest.length - 1];
    process.nextTick(() => cb(notFound(host)));
    return {};
  };
  syncBuiltinESMExports();
}
