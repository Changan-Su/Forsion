import { readFile, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { MemberSpacePolicy } from './memberSpaces'
import { readDeviceCredential } from './modelTickets'

// Opt in through the service environment only. Keep host credentials out of editable Unit settings.
export async function memberRuntime(file: string | undefined, instanceId: string) {
  if (!file) return {}
  const metadata = await stat(file)
  if (!isAbsolute(file) || !metadata.isFile() || (process.platform !== 'win32' && (metadata.mode & 0o077))) {
    throw Error('Member runtime requires a private absolute configuration file')
  }
  const config = await readFile(file, 'utf8').then(text => {
    try { return JSON.parse(text) } catch { throw Error('Invalid member runtime configuration') }
  })
  if (config?.instanceId !== instanceId || typeof config.origin !== 'string' || !isAbsolute(config.credentialFile) ||
      !config.members || typeof config.members !== 'object' || Array.isArray(config.members)) {
    throw Error('Invalid member runtime host')
  }
  const credential = async () => {
    if (!(await stat(config.credentialFile)).isFile()) throw Error('Invalid device credential file')
    const current = await readDeviceCredential(config.credentialFile)
    if (current.state !== 'ok' || current.credential.unitId !== config.unitId) throw Error('Member device unavailable')
    return current.credential
  }
  await credential()
  const { port, token } = config.engine || {}
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[!-~]{16,1024}$/.test(token)) {
    throw Error('A dedicated multi-account engine is required')
  }
  const root = 'http://127.0.0.1:' + port + '/_member'
  const headers = (user: string) => ({
    Authorization: 'Bearer ' + token, 'X-Forsion-User': user, 'Content-Type': 'application/json',
  })
  const health = await fetch(root + '/health', { headers: headers('runtime-check'), redirect: 'error', signal: AbortSignal.timeout(3000) })
  const features = health.ok && await health.json()
  if (features?.mode !== 'multi-account') throw Error('Member engine unavailable')
  return {
    memberScheduler: features.scheduler === 'notifications-v1',
    memberAuthority: { origin: config.origin, unitId: config.unitId, credential },
    memberSpaces: (unit: string, user: string): MemberSpacePolicy | null =>
      unit !== config.unitId ? null : Object.hasOwn(config.members, user) ? config.members[user] : config.defaultMemberPolicy ?? null,
    memberEngine: async (user: string, path: string, signal: AbortSignal, body?: unknown, modelTicket?: string) => {
      if (config.requireModelTicket && ((path === '/agent/runs' && body !== undefined) || path.split('?')[0] === '/agent/models') && !modelTicket) {
        throw Error('Member model authorization unavailable')
      }
      const inbox = /^\/agent\/inbox\/[\w-]{1,100}\/(patch|remove)$/.exec(path)
      const method = body === undefined ? 'GET' : !inbox ? 'POST' : inbox[1] === 'patch' ? 'PATCH' : 'DELETE'
      return fetch(root + (inbox ? path.slice(0, path.lastIndexOf('/')) : path), {
        method, signal, redirect: 'error', body: JSON.stringify(body),
        headers: { ...headers(user), ...(modelTicket && { 'X-Forsion-Model-Ticket': modelTicket }) },
      })
    },
  }
}
