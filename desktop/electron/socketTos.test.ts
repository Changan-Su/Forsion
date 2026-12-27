import { readFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { expect, it } from 'vitest'
import { guardSocketTos, type TosSocket } from '../../tangu-agent/src/contracts/socketTos'

it('主进程入口的第一条 import 就是 TOS 防护', () => {
  const source = readFileSync(new URL('./main.ts', import.meta.url), 'utf8')
  expect(source.match(/^import .*$/m)?.[0]).toMatch(/^import '\.\/socketTos'/)
})

it.runIf('setTypeOfService' in Socket.prototype)('安装文件装到了 net.Socket 上', async () => {
  const proto = Socket.prototype as TosSocket
  const before = proto.setTypeOfService
  await import('./socketTos')
  expect(proto.setTypeOfService).not.toBe(before)
  expect(guardSocketTos(proto)).toBe(false)
})
