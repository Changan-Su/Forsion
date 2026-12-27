import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { downloadUrlFor, installCommandFor, requiredProgram } from './envInstall'
import { KNOWN_APPS } from '../shared/knownApps'

const NON_INTERACTIVE = ['--source winget', '--accept-source-agreements', '--accept-package-agreements']

it('五项版本探测只等一轮超时，按原顺序返回，内置版本随后补探', async () => {
  // 导入主进程入口会启动 Electron，只取实际的检测函数，注入可控的探测和安装环境。
  const source = ts.createSourceFile('main.ts', readFileSync(new URL('./main.ts', import.meta.url), 'utf8'), ts.ScriptTarget.Latest)
  const check = source.statements.find(s => ts.isFunctionDeclaration(s) && s.name?.text === 'runEnvCheck')!
  const js = ts.transpile(`${check.getText(source)}\nrunEnvCheck()`, { target: ts.ScriptTarget.ES2022 })
  const timeouts: Array<() => void> = []
  const probeVersion = vi.fn((cmd: string) => {
    if (cmd.startsWith('bundled-')) return Promise.resolve(cmd)
    return new Promise<null>(resolve => timeouts.push(() => resolve(null)))
  })
  const programExists = vi.fn(async () => true)
  const result = runInNewContext(js, {
    process: { platform: 'win32' }, loadConfig: () => ({ mirror: 'default' }), pendingInstallCommands: new Map(),
    probeVersion, programExists, requiredProgram, installCommandFor, downloadUrlFor,
    bundledPythonBin: () => 'bundled-python', resolveBundledNode: () => null, resolveBundledGit: () => ({ gitBin: 'bundled-git' }),
    join, tanguHomeDir: () => 'Work', existsSync: () => false,
  }) as Promise<Array<{ tool: string; version: string | null }>>

  await new Promise<void>(resolve => setImmediate(resolve))
  expect(timeouts).toHaveLength(5)
  expect(probeVersion.mock.calls.map(([cmd]) => cmd)).toEqual(['node', 'npm', 'python', 'git', 'docker'])
  for (const expire of timeouts.reverse()) expire()
  const rows = await result
  expect(programExists.mock.calls).toEqual([['winget']])
  expect(probeVersion.mock.calls.slice(5)).toEqual([['bundled-python', ['--version']], ['bundled-git', ['--version'], false]])
  expect(rows.map(row => row.tool)).toEqual(['node', 'npm', 'python3', 'git', 'docker', 'tangu'])
  expect(rows[2].version).toBe('bundled-python · bundled')
  expect(rows[3].version).toBe('bundled-git · bundled')
})

describe('引导安装命令表', () => {
  it('Windows 的每条 winget 命令都带非交互参数(缺了新机器会卡在 msstore 协议提示上)', () => {
    const cmds = [
      ...['node', 'python3', 'git', 'docker'].map((tool) => installCommandFor(tool, 'win32', 'default')),
      ...Object.values(KNOWN_APPS).map((app) => app.install.win32).filter((c): c is string => !!c?.startsWith('winget')),
    ]
    expect(cmds.length).toBeGreaterThanOrEqual(5)
    for (const cmd of cmds) for (const flag of NON_INTERACTIVE) expect(cmd, cmd!).toContain(flag)
    // winget < 1.4 不认它,整条命令会报「参数无法识别」
    for (const cmd of cmds) expect(cmd).not.toContain('--disable-interactivity')
  })

  it('需要 root 的 Linux 命令都显式带 sudo(界面据此改成复制到终端)', () => {
    for (const tool of ['node', 'python3', 'git', 'docker']) for (const mirror of ['default', 'china'] as const) {
      expect(installCommandFor(tool, 'linux', mirror)).toMatch(/\bsudo\b/)
    }
  })

  it('按命令找出它依赖的程序:不在就不给安装按钮', () => {
    expect(requiredProgram(installCommandFor('git', 'win32', 'default')!)).toBe('winget')
    expect(requiredProgram(installCommandFor('git', 'darwin', 'default')!)).toBe('brew')
    expect(requiredProgram(installCommandFor('git', 'linux', 'default')!)).toBe('apt-get')
    expect(requiredProgram(installCommandFor('docker', 'linux', 'china')!)).toBe('curl')
  })

  it('下载页:大陆镜像开着时 Windows 的 Git 走 npmmirror;未知工具没有下载页', () => {
    expect(downloadUrlFor('git', 'win32', 'china')).toContain('npmmirror.com')
    expect(downloadUrlFor('git', 'win32', 'default')).toBe('https://git-scm.com/downloads')
    expect(downloadUrlFor('tangu', 'win32', 'default')).toBeNull()
    expect(installCommandFor('tangu', 'win32', 'default')).toBeNull()
  })
})
