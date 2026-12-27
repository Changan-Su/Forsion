/**
 * Test benches only: made-up host names that live on this machine, so a bench can serve its own website and video.
 * Off in every packaged build. Only names under `.test` can be mapped, and
 * every other rule (https, port, permission, private addresses) still applies to them.
 *
 * FORSION_SITES_E2E = path of a JSON file:
 *   { "suffix": ".sites.test", "port": 9443, "ca": "<path of the PEM>", "addresses": { "lan.sites.test": "10.0.0.5" } }
 */
import { readFileSync } from 'node:fs'
import { isPrivateIp } from '../netGuard'
import { createHttpsTransport, systemResolver, type NetResolver, type NetTransport } from '../pluginNet'

export interface SitesHarness {
  owns(host: string): boolean
  port: number
  resolve: NetResolver
  isBlockedIp(ip: string): boolean
  transport: NetTransport
}

const HERE = '127.0.0.1'
export function readSitesHarness(packaged: boolean, env: NodeJS.ProcessEnv = process.env): SitesHarness | null {
  if (packaged || !env.FORSION_SITES_E2E) return null
  const c = JSON.parse(readFileSync(env.FORSION_SITES_E2E, 'utf8')) as { suffix: string; port: number; ca: string; addresses?: Record<string, string> }
  if (!/^\.[a-z0-9.-]+\.test$/.test(c.suffix) || !Number.isInteger(c.port)) throw new Error('FORSION_SITES_E2E: bad suffix or port')
  const owns = (host: string): boolean => host.endsWith(c.suffix)
  const elsewhere = c.addresses ?? {}
  return {
    owns, port: c.port,
    resolve: async (host) => (!owns(host) ? systemResolver(host) : [{ address: elsewhere[host] ?? HERE, family: 4 }]),
    isBlockedIp: (ip) => ip !== HERE && isPrivateIp(ip),
    transport: createHttpsTransport({ port: c.port, ca: readFileSync(c.ca, 'utf8') }),
  }
}
