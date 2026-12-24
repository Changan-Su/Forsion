/**
 * 插件契约 ↔ 对外文档 漂移防线(2026-09-02 立,起因:ctx.dashboard / registerFont 接缝已发布、
 * 插件已在用,而作者手册 SKILL.md 零覆盖;另有「无活动库时 writeFile 会 reject」这条行为没人写,
 * 服务器总览就是照着不完整的文档踩进去的)。
 *
 * 规则(机械、可执行):
 *  ① types.ts 里 PluginContext 的每个顶层成员名,都必须在插件作者手册
 *     tangu-agent/skills/forsion-plugin/SKILL.md 里出现过 —— 加接缝不补手册,这里就红;
 *     ①d 内联对象成员(ctx.tangu / ctx.desk 的方法)同样要露面(2026-09-19 补);
 *  ② PluginAppApi 里凡走库内路径的方法,手册必须有「无活动库」行为表(关键字锁定);
 *  ③ 手册与正典(docs/Function/生态内容制作指南.md)都得提到 ctx.dashboard。
 *     ⚠️ 正典住**外层 Forsion 目录**,不在本仓 —— CI 只 checkout 本仓,该文件必然缺席。
 *     涉及它的两条断言按存在性门控(HAS_GUIDE):本机照跑,CI 显式 skip,不静默混过去。
 * 只查「提到没提到」,不查措辞 —— 这是漂移探针,不是文风警察。
 */
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TYPES = path.resolve(HERE, 'types.ts')
const SKILL = path.resolve(HERE, '../../../../../tangu-agent/skills/forsion-plugin/SKILL.md')
const parent = path.resolve(HERE, '../../../../../..')
const workspace = path.basename(parent) === '.worktrees' && existsSync(path.join(parent, '..', 'repos.tsv'))
  ? path.dirname(parent) : parent
const GUIDE = path.join(workspace, 'docs/Function/生态内容制作指南.md')

function membersOf(src: string, iface: string): string[] {
  const start = src.indexOf(`export interface ${iface} `)
  if (start < 0) throw new Error(`找不到 interface ${iface}`)
  // 顶层成员 = 恰好两空格缩进、以标识符开头的行(注释/嵌套体不算)
  const body = src.slice(start)
  const end = body.search(/\n\}\n/)
  const out = new Set<string>()
  for (const line of body.slice(0, end).split('\n')) {
    const m = /^  ([A-Za-z_]\w*)\??\s*[:(<]/.exec(line)
    if (m) out.add(m[1])
  }
  return [...out]
}

describe('插件契约 ↔ 作者手册漂移', () => {
  const types = readFileSync(TYPES, 'utf8')
  // 10-24 起正文只留索引,ctx.ui / ctx.tangu 的细节在 references/ 里(正文要塞进 use_skill 的截断窗口);手册 = 正文 + references
  const REFS = path.join(path.dirname(SKILL), 'references')
  const skill = existsSync(SKILL)
    ? [SKILL, ...(existsSync(REFS) ? readdirSync(REFS).filter((f) => f.endsWith('.md')).map((f) => path.join(REFS, f)) : [])].map((f) => readFileSync(f, 'utf8')).join('\n')
    : ''
  const guide = existsSync(GUIDE) ? readFileSync(GUIDE, 'utf8') : ''
  /** 正典在仓外(见文件头 ③):CI 上恒 false。门控只作用于正典那两条,手册侧照常硬断言。 */
  const HAS_GUIDE = existsSync(GUIDE)

  it('手册文件在(路径变了先来改这里)', () => {
    expect(existsSync(SKILL), SKILL).toBe(true)
  })

  it.skipIf(!HAS_GUIDE)('正典文件在(仓外 —— CI 上恒 skip)', () => {
    expect(existsSync(GUIDE), GUIDE).toBe(true)
  })

  it('① PluginContext 每个顶层成员都在 SKILL.md 露过面', () => {
    const members = membersOf(types, 'PluginContext')
    expect(members.length).toBeGreaterThan(10)
    const missing = members.filter((m) => !skill.includes(m))
    expect(missing, `手册没提这些接缝:${missing.join(', ')}`).toEqual([])
  })

  it('documents the five exact host paths in both manuals and the author skill', () => {
    expect(types).toMatch(/export interface PluginContext \{[^}]*\breadonly host\?: PluginHost\b/)
    const host = types.split('export interface PluginHost {')[1]?.split('\n}')[0]
    const manuals = ['plugin-development.md', 'plugin-development.en.md'].map(name =>
      readFileSync(path.resolve(HERE, '../../../../../docs/customization', name), 'utf8'))
    for (const group of ['commands', 'signals', 'data', 'ui', 'menu']) {
      expect(host).toMatch(new RegExp(`^  readonly ${group}:`, 'm'))
      for (const text of [...manuals, skill]) expect(text).toMatch(new RegExp(`\\bctx\\.host\\.${group}\\b`))
    }
    for (const text of [...manuals, skill]) {
      expect(text).toContain('ctx.host.ui.surface === ctx.ui')
      expect(text).toContain('ctx.bases[packageId]')
      expect(text).toContain('hostApi')
      expect(text).toContain('peekPluginData')
      expect(text).toContain('addonDataAccess')
    }
  })

  const manual = (suffix = '') => readFileSync(path.resolve(HERE,
    '../../../../../docs/customization/plugin-development' + suffix + '.md'), 'utf8')
  it('pins the same runnable deep declaration in both manuals and names its fields in the author skill', async () => {
    const { prepareDeepTrial } = await import('../../../../shared/addonDeepSource')
    const examples = [manual(), manual('.en')].map(text => {
      const example = [...text.matchAll(/```json\n([\s\S]*?)\n```/g)].find(m => m[1].includes('"bodySha256"'))
      expect(example).toBeDefined()
      const code = [...text.matchAll(/```js\n([\s\S]*?)\n```/g)].find(m => m[1].startsWith('const CAP ='))?.[1]
      expect(code).toContain('asNumber(amount, 1)')
      return { addon: JSON.parse(example![1]), code }
    })
    expect(examples[0]).toEqual(examples[1])
    const { addon, code } = examples[0]
    const trial = await prepareDeepTrial(addon, {
      manifest: { id: 'reading', version: '1.2.0', main: 'main.js' },
      runtimeId: 'reading', signed: false, entry: new TextEncoder().encode(code),
    })
    expect(trial).toMatchObject({ ok: true, samples: [{ input: 10.6, before: 11, after: 9 }] })
    for (const text of [manual(), manual('.en'), readFileSync(path.join(REFS, 'addons.md'), 'utf8')]) {
      for (const field of ['deep.requires', 'internals-raw', 'topLevelConstArrow', 'topLevelFunction', 'bodySha256',
        'originalDays', 'deep.samples', 'extensible.deep: false', 'mutable-closure', 'samples-not-callable', 'declaration-changed']) expect(text).toContain(field)
    }
  })
  it('documents per-instance legacy records in both manuals', () => {
    expect(manual().includes('按实例记录')).toBe(true)
    expect(/legacy attempts .*each instance/.test(manual('.en'))).toBe(true)
  })

  it('documents the identity fallback in the Chinese manual', () => {
    expect(/签发失败.*`ctx\.host`.*可用.*功能照常.*走旧接口.*可能.*记录/.test(manual())).toBe(true)
  })
  it.each(['manual', 'more-host-apis', 'plugin-storage', 'addons'])('documents the identity fallback in %s', name => {
    const text = name === 'manual' ? manual('.en') : readFileSync(path.join(REFS, name + '.md'), 'utf8')
    const paragraph = text.split(/\n\n/).find(p => p.includes('cannot issue an identity'))
    expect(paragraph).toMatch(/`ctx\.host` remains available .*work as usual/)
    expect(paragraph).toMatch(/use the legacy bridge .*may appear in legacy access records/)
  })

  it('①b CommandContribution 每个字段都在 SKILL.md 露过面', () => {
    // 规则 ① 只枚举 PluginContext 顶层成员,给 **贡献点类型** 加字段是静默绿 —— 2026-09-04 加
    // `invoke` 时踩到:插件作者按手册写,永远不知道有这个字段。贡献点类型也得有一条。
    const members = membersOf(types, 'CommandContribution')
    expect(members.length, '抽取失效自检:CommandContribution 至少 4 个字段').toBeGreaterThanOrEqual(4)
    const missing = members.filter((m) => !skill.includes(m))
    expect(missing, `手册没提这些字段:${missing.join(', ')}`).toEqual([])
  })

  it('①d ctx.tangu / ctx.desk / ctx.ui / ctx.agent 的嵌套方法都在 SKILL.md 露过面', () => {
    // 规则 ① 只认两空格缩进的顶层成员,给 ctx.tangu 这类**内联对象**加方法是静默绿(2026-09-19 加
    // agentStatus / startChat 时补的)。PluginAppApi 暂不纳入:getActivePage 等 6 个老方法手册本来就没写,
    // 本规则只在「现有成员全绿」的面上立。负对照(已实跑红):往 desk 块里临时加一个手册没提的方法 → 红。
    for (const member of ['tangu', 'desk', 'ui', 'agent']) { // agent:2026-09-27 agent 自建 Space 读写自家数据
      const start = types.indexOf(`\n  ${member}?: {\n`)
      expect(start, `找不到 PluginContext.${member}`).toBeGreaterThan(0)
      const body = types.slice(start + 1)
      const names = [...body.slice(0, body.indexOf('\n  }\n')).matchAll(/^ {4}([A-Za-z_]\w*)\??\s*[:(<]/gm)].map((m) => m[1])
      expect(names.length, `抽取失效自检:${member}`).toBeGreaterThan(0)
      const missing = names.filter((n) => !skill.includes(n))
      expect(missing, `手册没提 ctx.${member} 的这些方法:${missing.join(', ')}`).toEqual([])
    }
  })

  it('①e ListAction 每个字段都在 SKILL.md 露过面', () => {
    // 同 ①b:列表源的动作项是贡献点类型,加字段(2026-09-25 的 danger)不补手册是静默绿。
    const members = membersOf(types, 'ListAction')
    expect(members, '抽取失效自检:ListAction 必含 danger').toContain('danger')
    const missing = members.filter((m) => !skill.includes(m))
    expect(missing, `手册没提这些字段:${missing.join(', ')}`).toEqual([])
    expect(skill, '手册要把 danger 写进列表源小节').toMatch(/danger\?/)
  })

  it('①c registerCommand 的「只做导航」旧规不许与 invoke 并存', () => {
    // 两句话直接打架:声明了 invoke 的命令就是动作面。留着旧规 = 手册自相矛盾,
    // 插件作者按哪句写都可能被打回。
    if (skill.includes('invoke')) {
      expect(skill, 'SKILL.md 同时写着「只做导航」和 invoke —— 二者必须收敛').not.toMatch(/\*\*只做导航\*\*/)
    }
  })

  it('② 库依赖行为表:手册必须写明 writeFile 无库会 reject、vaultRoot 是探测口', () => {
    expect(skill).toMatch(/No vault is open/)
    expect(skill).toMatch(/vaultRoot/)
    expect(types).toMatch(/No vault is open/) // 真源注释同步
  })

  it('③ ctx.dashboard 两条路线(mount 不依赖库 / source 需要库)手册都有', () => {
    expect(skill).toMatch(/dashboard\.mount/)
    expect(skill).toMatch(/dashboard\.source/)
  })

  it.skipIf(!HAS_GUIDE)('③ 正典也提到 ctx.dashboard(仓外 —— CI 上恒 skip)', () => {
    expect(guide).toMatch(/ctx\.dashboard/)
  })
})
