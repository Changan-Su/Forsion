/**
 * 桌面两份 minitar(主进程 electron/minitar.ts 与手机运行时 shared/minitar.ts)解 pax 头的行为。
 * 正文与引擎那份的一致性由 builtinUpdates.test 钉着;这里直接跑两份,确认坏 pax 记录解得快、合法的包照常解出。
 */
import { describe, it, expect } from 'vitest'
import { untar as untarMain } from './minitar'
import { untar as untarShared } from '../shared/minitar'

const BLOCK = 512

function block(name: string, body: string, type = '0'): Buffer {
  const data = Buffer.from(body, 'utf8')
  const h = Buffer.alloc(BLOCK)
  h.write(name, 0, 'utf8')
  h.write('0000644\0', 100)
  h.write(data.length.toString(8).padStart(11, '0') + '\0', 124)
  h.write(type, 156)
  h.write('ustar\0', 257)
  h.write('        ', 148)
  let sum = 0
  for (let i = 0; i < BLOCK; i++) sum += h[i]
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148)
  return Buffer.concat([h, data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK)])
}

const tar = (...blocks: Buffer[]) => Buffer.concat([...blocks, Buffer.alloc(BLOCK * 2)])
// 记录长度 1 跨不过自己的长度字段;旧写法会在这串数字里一格格往前挪、每格重扫,耗时随长度平方增长。
const shortLenPax = (zeros: number) => tar(block('PaxHeader/0', '0'.repeat(zeros) + '1 path=x\n', 'x'), block('package/a.js', 'hi'))

describe.each([
  ['electron/minitar', untarMain],
  ['shared/minitar', untarShared],
] as const)('%s 的 pax 记录', (_name, untar) => {
  it('合法的 path= 记录照旧覆盖文件名', () => {
    const long = 'package/' + 'x/'.repeat(60) + 'file.js'
    const tail = ` path=${long}\n`
    const record = `${tail.length + 3}${tail}` // 这里长度是三位数
    expect(untar(tar(block('PaxHeader/0', record, 'x'), block('package/p.js', 'c'))).map((e) => e.path)).toEqual([long])
  })

  it('值里有非 ASCII 字符的合法 pax 头照常解出(错位后落在「跨不过长度字段」那一支,不能当坏包)', () => {
    const t = tar(block('PaxHeader/README.md', '15 uname=José\n21 mtime=100000000.1\n', 'x'), block('package/README.md', 'hi'))
    expect(untar(t).map((e) => e.path)).toEqual(['package/README.md'])
  })

  it('坏记录的长度字段 256 KiB 也在毫秒级,条目名回落到 header 里的名字(三次取最快)', () => {
    const big = shortLenPax(256 * 1024)
    let paths: string[] = []
    const ms = Math.min(...[0, 1, 2].map(() => { const t0 = performance.now(); paths = untar(big).map((e) => e.path); return performance.now() - t0 }))
    expect(ms).toBeLessThan(400)
    expect(paths).toEqual(['package/a.js'])
  })
})
