/**
 * 台架用的「官方插件」:现场生成一把钥匙签测试包,并搭一份认得这把钥匙的应用副本。
 *
 * 引擎只认钉在 tangu-agent/src/plugins/officialKeys.ts 里的公钥,产品代码里没有、也不该有「测试用公钥」的入口。
 * 所以这里复制一份构建产物(APFS 上是秒级的写时复制),只改副本里 officialKeys.js 的那张表;检出目录里的 dist 不动。
 * 钥匙只活在这次运行里,不落盘。
 */
const fs = require('fs')
const path = require('path')
const { createHash, generateKeyPairSync, sign } = require('crypto')

const testKey = () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  return { privateKey, pem: publicKey.export({ type: 'spki', format: 'pem' }) }
}

/** 给目录里的每个文件写进 SIGNATURE(格式见 tangu-agent/src/plugins/official.ts 文件头)。 */
function signBundle(dir, privateKey) {
  const files = {}
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const file = path.join(d, e.name), rel = path.relative(dir, file).split(path.sep).join('/')
      if (e.isDirectory()) walk(file)
      else if (rel !== 'SIGNATURE') files[rel] = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    }
  }
  walk(dir)
  const canonical = JSON.stringify(Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))
  fs.writeFileSync(path.join(dir, 'SIGNATURE'), JSON.stringify({ alg: 'ed25519', files, sig: sign(null, Buffer.from(canonical), privateKey).toString('base64') }))
}

const clone = (from, to) => fs.cpSync(from, to, { recursive: true, mode: fs.constants.COPYFILE_FICLONE })
/** 除了 own 里点名的目录,其余一律软链回原处。 */
function mirror(from, to, own) {
  fs.mkdirSync(to, { recursive: true })
  for (const name of fs.readdirSync(from)) {
    if (own.includes(name)) clone(path.join(from, name), path.join(to, name))
    else fs.symlinkSync(fs.realpathSync(path.join(from, name)), path.join(to, name))
  }
}

/** 引擎副本:包根在 to,只多认 keys 里的包。返回 standalone 入口。 */
function trustedEngine(engineRoot, to, keys) {
  mirror(engineRoot, to, ['dist', 'package.json'])
  const file = path.join(to, 'dist', 'plugins', 'officialKeys.js')
  const before = fs.readFileSync(file, 'utf8')
  const after = before.replace(/Object\.freeze\(\{/, (m) => `${m}\n${Object.entries(keys).map(([id, pem]) => `  ${JSON.stringify(id)}: ${JSON.stringify(pem)},`).join('\n')}`)
  if (after === before) throw new Error(`没能把测试公钥写进副本:${file}`)
  fs.writeFileSync(file, after)
  return path.join(to, 'dist', 'standalone', 'main.js')
}

/** 桌面 + 引擎副本,目录关系和检出里一样(桌面按 ../tangu-agent/dist 找引擎)。返回能交给 electron.launch 的目录。 */
function trustedApp(desktopRoot, to, keys) {
  const repo = path.join(desktopRoot, '..')
  trustedEngine(path.join(repo, 'tangu-agent'), path.join(to, 'tangu-agent'), keys)
  mirror(desktopRoot, path.join(to, 'desktop'), ['out', 'package.json'])
  for (const name of ['lcl', 'extensions']) fs.symlinkSync(path.join(repo, name), path.join(to, name))
  return path.join(to, 'desktop')
}

module.exports = { testKey, signBundle, trustedEngine, trustedApp }
