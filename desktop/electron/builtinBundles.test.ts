/**
 * 内置包清单(builtinBundles.json)与它的消费者绑在一起:漏一处 = 安装包静默不带那个包 / 更新器永远不查它。
 * 跑在 check-unit(PR 路径)上,别只留在打 tag 才跑的全量 npm test 里。
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { cmpVersion } from '@amadeus-shared/ipc'
import { BUILTIN_BUNDLES, verifyBuiltinBytes } from './builtinPlugins'

const desktop = resolve(__dirname, '..')
const read = (rel: string): string => readFileSync(join(desktop, rel), 'utf8')
const PEM = /^-----BEGIN PUBLIC KEY-----\n[\w+/=\n]+-----END PUBLIC KEY-----\n$/

describe('builtinBundles.json 单一来源', () => {
  const pkg = JSON.parse(read('package.json')) as { dependencies?: Record<string, string> }

  it('每个内置包:desktop/package.json 钉精确正式版;id 合法;platforms 非空;带主进程半身的钉了公钥与入口', () => {
    for (const b of BUILTIN_BUNDLES) {
      expect(pkg.dependencies?.[b.pkg], `${b.pkg} 不在 desktop/package.json dependencies`).toMatch(/^\d+\.\d+\.\d+$/)
      // 宿主删掉了某块原生实现 → 钉的版本必须 ≥ 提供那块的包版本,否则干净构建静默丢功能(Codex:钉 0.1 配删了 Connect 的 main.ts)
      if (b.minVersion) expect(cmpVersion(pkg.dependencies![b.pkg], b.minVersion), `${b.pkg} 钉的 ${pkg.dependencies![b.pkg]} 低于宿主要求的 ${b.minVersion}`).toBeGreaterThanOrEqual(0)
      expect(b.id).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/)
      expect(b.platforms.length).toBeGreaterThan(0)
      for (const p of b.platforms) expect(['darwin', 'win32', 'linux']).toContain(p)
      if (b.desktop) {
        expect(b.desktop.entry).toMatch(/^[a-z0-9][\w./-]*\.m?js$/i)
        expect(b.desktop.signingKey).toMatch(PEM)
      }
      // 只验签(signingKey)和主进程半身(desktop.signingKey)二选一:desktop 已经管全包,两把钥匙并存只会让人搞不清哪把算数
      if (b.signingKey !== undefined) {
        expect(b.desktop, `${b.pkg} 同时有 desktop 与 signingKey`).toBeUndefined()
        expect(b.signingKey).toMatch(PEM)
      }
    }
  })

  // 钉公钥表里有、又随包的 id:入口会交给渲染层执行,播种 / 更新必须整包验签 —— 清单里得声明同一把公钥。
  // (表只在资产协议里读;测试读它不违反那条。)#1497 这类把官方签名包加进随包清单的改动,漏了声明这里就红。
  it('钉公钥表里的 id 进了随包清单 → 必须声明 signingKey / desktop.signingKey,且与钉的那把相同', () => {
    const pinned = JSON.parse(read('electron/pinnedPluginKeys.json')) as Array<{ id: string; signingKey: string }>
    for (const b of BUILTIN_BUNDLES) {
      const keys = pinned.filter((p) => p.id === b.id).map((p) => p.signingKey)
      if (!keys.length) continue
      expect(keys, `${b.pkg} 在钉公钥表里,随包清单却没声明签名`).toContain(b.desktop?.signingKey ?? b.signingKey)
    }
  })

  // 迁移顺序是「插件仓先发签名版 → 升钉的版本 → 同一个 PR 加声明」;反过来会让播种拒掉随包那份、插件静默缺失。
  // 打包产物另由 release-content.check 核;这里核开发 / CI 装好的那份(没装依赖的检出跳过)。
  it('声明了签名的包:node_modules 里钉的那份用清单公钥验得过', async () => {
    for (const b of BUILTIN_BUNDLES.filter((x) => x.desktop || x.signingKey)) {
      const dir = join(desktop, 'node_modules', ...b.pkg.split('/'))
      if (!existsSync(join(dir, 'manifest.json'))) continue
      const v = await verifyBuiltinBytes(b, dir, true)
      expect(v, b.pkg).toEqual({ ok: true, files: expect.any(Array), digests: expect.any(Object) })
    }
  })

  it('Dependabot 白名单覆盖整张清单(否则 npm 发了新版没人提 PR)', () => {
    const allow = read('../.github/dependabot.yml').match(/dependency-name:\s*'([^']+)'/g)?.map((m) => m.replace(/.*'([^']+)'/, '$1')) ?? []
    for (const b of BUILTIN_BUNDLES) expect(allow, b.pkg).toContain(b.pkg)
  })

  it('electron-builder 与 release-content 都读清单,不再各自写死包名', () => {
    for (const file of ['electron-builder.config.cjs', 'scripts/release-content.check.cjs']) {
      const src = read(file)
      expect(src, file).toContain("require('./electron/builtinBundles.json')".replace('./electron', file.startsWith('scripts') ? '../electron' : './electron'))
      // @forsion/clip 不是内置插件包(不播种进 plugins/):它是随包的 Chrome 扩展本体(原 Tangu for Chrome),
      // 只按文件拷到 tangu-server/browser-extension,单独写一条 extraResources。别的 @forsion 包仍只许走清单。
      expect(src, file).not.toMatch(/node_modules\/@forsion\/(?!clip\/)[a-z-]+/)
    }
  })

  it('清单里每个包的 pkg 唯一、id 唯一', () => {
    expect(new Set(BUILTIN_BUNDLES.map((b) => b.pkg)).size).toBe(BUILTIN_BUNDLES.length)
    expect(new Set(BUILTIN_BUNDLES.map((b) => b.id)).size).toBe(BUILTIN_BUNDLES.length)
  })
})
