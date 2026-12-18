// 大验证脚本只能变短:超了上限时报错文字直接告诉改的人怎么做。规则与生成见 script-size.cjs。
const test = require('node:test')
const assert = require('node:assert/strict')
const { FLOOR, measure, lowerCaps, readCaps } = require('./script-size.cjs')

const HOW = '别往这个文件里追加检查:新检查写成独立文件,用 scripts/lib/check-cases.cjs 登记成具名用例'
  + '(模板 scripts/example-cases.check.cjs,说明 scripts/README.md),能 --only 单跑一项、--attach 附着到开着的应用。'

test('名单内的大验证脚本不超过登记的行数上限', () => {
  const now = measure()
  const over = Object.entries(readCaps()).filter(([f, cap]) => f in now && now[f] > cap)
    .map(([f, cap]) => `scripts/${f} 现在 ${now[f]} 行,上限 ${cap} 行(只能减不能增)。`)
  assert.deepEqual(over, [], `\n${over.join('\n')}\n${HOW}`)
})

test(`名单外的验证脚本短于 ${FLOOR} 行`, () => {
  const caps = readCaps()
  const over = Object.entries(measure()).filter(([f, n]) => !(f in caps) && n >= FLOOR)
    .map(([f, n]) => `scripts/${f} 现在 ${n} 行,验证脚本要短于 ${FLOOR} 行。`)
  assert.deepEqual(over, [], `\n${over.join('\n')}\n${HOW}`)
})

test('重新生成只降不升、不新增', () => {
  assert.deepEqual(lowerCaps({ 'a.check.cjs': 1200, 'gone.check.cjs': 1500 }, { 'a.check.cjs': 1300, 'b.check.cjs': 5000 }), { 'a.check.cjs': 1200 })
  assert.deepEqual(lowerCaps({ 'a.check.cjs': 1200 }, { 'a.check.cjs': 1100 }), { 'a.check.cjs': 1100 })
})

test('行数:最后一行没换行也算;CRLF / CR / U+2028 都算换行;目录和符号链接不算验证脚本', () => {
  const fs = require('fs'), os = require('os'), path = require('path')
  const { countLines } = require('./script-size.cjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'script-size-'))
  try {
    const lines = (name, text) => { fs.writeFileSync(path.join(dir, name), text); return countLines(path.join(dir, name)) }
    assert.equal(lines('a', 'x\ny\n'), 2)
    assert.equal(lines('b', 'x\ny'), 2)
    assert.equal(lines('c', 'x\r\ny\r\n'), 2)
    assert.equal(lines('d', 'x\ry\r'), 2)
    assert.equal(lines('e', 'x y'), 2)
    assert.equal(lines('f', ''), 0)
    fs.mkdirSync(path.join(dir, 'dir.check.cjs'))
    fs.mkdirSync(path.join(dir, 'sub'))
    fs.writeFileSync(path.join(dir, 'sub', 'deep.e2e.mjs'), 'x\n')
    fs.writeFileSync(path.join(dir, 'check-foo.cjs'), 'x\n')
    fs.symlinkSync(path.join(dir, 'a'), path.join(dir, 'link.check.cjs'))
    assert.deepEqual(measure(dir), { 'check-foo.cjs': 1, 'sub/deep.e2e.mjs': 1 })
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
