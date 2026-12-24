import { readFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { describe, expect, it } from 'vitest'
import { guardSocketTos, type TosSocket } from './socketTos.js'

const errno = (code: string, syscall = 'setTypeOfService') => Object.assign(new Error(`${syscall} ${code}`), { code, syscall })

/** 假原型:Node 22 没有 setTypeOfService,不能依赖真方法。 */
function socketWith(impl: (this: TosSocket, tos: number) => unknown): Required<TosSocket> {
  const proto: TosSocket = { setTypeOfService: impl }
  expect(guardSocketTos(proto)).toBe(true)
  return Object.create(proto) as Required<TosSocket>
}

describe('guardSocketTos', () => {
  it('EINVAL 不抛,照原方法返回套接字自己', () => {
    const socket = socketWith(() => { throw errno('EINVAL') })
    expect(socket.setTypeOfService(0)).toBe(socket)
  })

  it('其他错误照抛:别的错误码、参数错误、别的系统调用的 EINVAL', () => {
    for (const err of [errno('EBADF'), Object.assign(new RangeError('tos'), { code: 'ERR_OUT_OF_RANGE' }), errno('EINVAL', 'write')]) {
      const socket = socketWith(() => { throw err })
      expect(() => socket.setTypeOfService(0)).toThrow(err)
    }
  })

  it('正常值照设,this 和返回值不变', () => {
    const calls: unknown[] = []
    const socket = socketWith(function (tos) { calls.push([this, tos]); return this })
    expect(socket.setTypeOfService(16)).toBe(socket)
    expect(calls).toEqual([[socket, 16]])
  })

  it('没有这个方法的运行时不补;重复安装只包一层', () => {
    const bare: TosSocket = {}
    expect(guardSocketTos(bare)).toBe(false)
    expect('setTypeOfService' in bare).toBe(false)
    const proto: TosSocket = { setTypeOfService: () => undefined }
    guardSocketTos(proto)
    const once = proto.setTypeOfService
    expect(guardSocketTos(proto)).toBe(false)
    expect(proto.setTypeOfService).toBe(once)
  })

  it.each(['standalone/main.ts', 'tui/main.tsx'])('引擎入口 %s 的第一条 import 就是防护', (entry) => {
    const source = readFileSync(new URL(`../${entry}`, import.meta.url), 'utf8')
    expect(source.match(/^import .*$/m)?.[0]).toMatch(/^import '\.\.\/core\/socketTos\.js'/)
  })

  it.runIf('setTypeOfService' in Socket.prototype)('引擎的安装文件装到了 net.Socket 上', async () => {
    const before = Socket.prototype.setTypeOfService
    await import('../core/socketTos.js')
    expect(Socket.prototype.setTypeOfService).not.toBe(before)
    expect(guardSocketTos(Socket.prototype)).toBe(false)
  })
})
