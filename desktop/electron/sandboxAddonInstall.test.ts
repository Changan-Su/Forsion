/**
 * 插件沙箱「安装到我的 Forsion」对拓展的那道闸(插件拓展第 5 期第 5 步)。钉:
 *  ① 不是拓展 → 不管(普通插件和以前一样);
 *  ② 开关关着 → 拒;开着但不带 tangu-plugins/、skills/ → 拒(去「加载」);带 agents/、minAppVersion 不够 → 拒;合规 → 行;
 *  ③ 目标:不在 → 行;装着一份普通插件 → 拒(不原地改成拓展);装着的拓展(哪怕已带工具 / 技能)→ 行(整目录替换);读不出 → 拒。
 * 开关和点名是宿主的策略,不是安全边界,和现有的装插件、开关插件接口同级。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ADDON_AGENTS_REASON, ADDON_ENGINE_MIN_APP_REASON, ADDON_ENGINE_MIN_APP_VERSION } from '../shared/amadeus/ipc'
import {
  SANDBOX_ADDON_INSTALL_NO_ENGINE, SANDBOX_ADDON_INSTALL_OFF, SANDBOX_ADDON_INSTALL_OVER_PLUGIN, SANDBOX_ADDON_INSTALL_TARGET_UNREADABLE,
  checkSandboxAddonSource, checkSandboxAddonTarget,
} from './sandboxAddonInstall'

let tmp: string
beforeEach(() => { tmp = mkdtempSync(path.join(os.tmpdir(), 'sbx-addon-install-')) })
afterEach(() => rmSync(tmp, { recursive: true, force: true }))

const APP = '9.9.9'
const on = { engineOn: true, appVersion: APP }

function pkg(name: string, manifest: Record<string, unknown>, dirs: string[] = []): string {
  const dir = path.join(tmp, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest))
  for (const d of dirs) mkdirSync(path.join(dir, d), { recursive: true })
  return dir
}
const addon = (extra: Record<string, unknown> = {}) => ({ id: 'kit', name: 'Kit', version: '1.0.0', apiVersion: 2, main: 'main.js', minAppVersion: ADDON_ENGINE_MIN_APP_VERSION, extends: { id: 'flashcards' }, ...extra })

describe('源:要装的那一份', () => {
  it('① 普通插件 → 不管(addon:false),开关开关都一样', async () => {
    const dir = pkg('plain', { id: 'plain', version: '1.0.0' }, ['tangu-plugins'])
    expect(await checkSandboxAddonSource(dir, on)).toEqual({ ok: true, addon: false })
    expect(await checkSandboxAddonSource(dir, { ...on, engineOn: false })).toEqual({ ok: true, addon: false })
  })
  it('② 开关关着:拓展一律拒(和今天一样不给装)', async () => {
    const dir = pkg('kit', addon(), ['tangu-plugins', 'skills'])
    expect(await checkSandboxAddonSource(dir, { ...on, engineOn: false })).toEqual({ ok: false, error: SANDBOX_ADDON_INSTALL_OFF })
  })
  it('② 开着但不带工具和技能 → 拒,改去「加载」', async () => {
    expect(await checkSandboxAddonSource(pkg('kit', addon(), ['spaces']), on)).toEqual({ ok: false, error: SANDBOX_ADDON_INSTALL_NO_ENGINE })
  })
  it('② 带 agents/、minAppVersion 不够 → 拒,带门禁的原因', async () => {
    expect(await checkSandboxAddonSource(pkg('a', addon(), ['tangu-plugins', 'agents']), on)).toEqual({ ok: false, error: ADDON_AGENTS_REASON })
    expect(await checkSandboxAddonSource(pkg('b', addon({ minAppVersion: '2.0.0' }), ['skills']), on)).toEqual({ ok: false, error: ADDON_ENGINE_MIN_APP_REASON })
    expect(await checkSandboxAddonSource(pkg('c', addon({ minAppVersion: undefined }), ['skills']), on)).toEqual({ ok: false, error: ADDON_ENGINE_MIN_APP_REASON })
  })
  it('② 合规(只带工具、只带技能、都带)→ 行', async () => {
    expect(await checkSandboxAddonSource(pkg('t', addon(), ['tangu-plugins']), on)).toEqual({ ok: true, addon: true })
    expect(await checkSandboxAddonSource(pkg('s', addon(), ['Skills']), on)).toEqual({ ok: true, addon: true })
    expect(await checkSandboxAddonSource(pkg('ts', addon(), ['tangu-plugins', 'skills']), on)).toEqual({ ok: true, addon: true })
  })
  it('清单读不出 → 拒', async () => {
    const dir = path.join(tmp, 'broken'); mkdirSync(dir); writeFileSync(path.join(dir, 'manifest.json'), '{ nope')
    expect(await checkSandboxAddonSource(dir, on)).toMatchObject({ ok: false })
  })
})

describe('目标:<plugins>/<id>', () => {
  it('不在 → 行;装着的拓展(已带工具 / 技能也行,整目录替换)→ 行;空目录 → 行', async () => {
    expect(await checkSandboxAddonTarget(path.join(tmp, 'nope'))).toEqual({ ok: true, addon: true })
    expect(await checkSandboxAddonTarget(pkg('old-kit', addon(), ['tangu-plugins', 'skills']))).toEqual({ ok: true, addon: true })
    const bare = path.join(tmp, 'bare'); mkdirSync(bare)
    expect(await checkSandboxAddonTarget(bare)).toEqual({ ok: true, addon: true })
  })
  it('有东西却没清单的目录、悬空软链 → 拒(不知道是什么,不当空位)', async () => {
    const lost = path.join(tmp, 'lost'); mkdirSync(lost); writeFileSync(path.join(lost, 'main.js'), 'x')
    expect(await checkSandboxAddonTarget(lost)).toEqual({ ok: false, error: SANDBOX_ADDON_INSTALL_TARGET_UNREADABLE })
    const dangling = path.join(tmp, 'dangling')
    symlinkSync(path.join(tmp, 'gone'), dangling, process.platform === 'win32' ? 'junction' : 'dir')
    expect(await checkSandboxAddonTarget(dangling)).toEqual({ ok: false, error: SANDBOX_ADDON_INSTALL_TARGET_UNREADABLE })
  })
  it('源:selfId 由调用方给(判临时目录时按要装进去的身份),没给才按目录名', async () => {
    const dir = pkg('.kit.installing-ab12', addon(), ['tangu-plugins'])
    expect(await checkSandboxAddonSource(dir, { ...on, selfId: 'kit' })).toEqual({ ok: true, addon: true })
  })
  it('装着一份普通插件 → 拒(不原地改成拓展,先卸再装)', async () => {
    expect(await checkSandboxAddonTarget(pkg('plain', { id: 'kit', version: '1.0.0' }))).toEqual({ ok: false, error: SANDBOX_ADDON_INSTALL_OVER_PLUGIN })
  })
  it('读不出(清单坏了 / 目录读不了)→ 拒,不当成「没有」', async () => {
    const dir = path.join(tmp, 'broken'); mkdirSync(dir); writeFileSync(path.join(dir, 'manifest.json'), '{ nope')
    expect(await checkSandboxAddonTarget(dir)).toEqual({ ok: false, error: SANDBOX_ADDON_INSTALL_TARGET_UNREADABLE })
    const file = path.join(tmp, 'a-file'); writeFileSync(file, 'x') // 目标是个文件:readdir ENOTDIR
    expect(await checkSandboxAddonTarget(file)).toEqual({ ok: false, error: SANDBOX_ADDON_INSTALL_TARGET_UNREADABLE })
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const locked = pkg('locked', addon())
      chmodSync(locked, 0o000)
      try { expect(await checkSandboxAddonTarget(locked)).toEqual({ ok: false, error: SANDBOX_ADDON_INSTALL_TARGET_UNREADABLE }) } finally { chmodSync(locked, 0o755) }
    }
  })
})
