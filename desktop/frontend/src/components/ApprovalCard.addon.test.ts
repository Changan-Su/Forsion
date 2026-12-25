// @vitest-environment happy-dom
/**
 * 审批卡写明工具来自哪个拓展(插件二次拓展第 5 期第 4 步,方案图 engine-half-ui.html 7 节 A):
 *   ① approval_request.addon 在 → 「为什么问你」上面一行「来自拓展 · 「原插件」上的「拓展」」,和「来自远程会话」同位置同句式;
 *      名字按插件表换成显示名(拓展按目录名,其次生效 id;原插件按 id),换不出来就用包名 / id 原样;叠在两个原插件上的都写;
 *   ② 没有 addon → 卡和今天一样(没有这一行);远程那行和这行都在时远程在上;
 *   ③ 清洗:事件会持久化重放,怪字段当没有(目录名缺了整个不认),控制字符去掉。
 */
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider, translateFor } from '../i18n'
import { ApprovalCard } from './ApprovalCard'
import type { ApprovalRequest } from '../types'
import { approvalAddonText, sanitizeApprovalAddon } from '../approvalReason'
import { usePluginStore } from '@amadeus/plugins/pluginStore'
import type { AmadeusPlugin } from '@amadeus/plugins/types'
import '../tangu/store/standalone'

const base: ApprovalRequest = {
  approvalId: 'a1', runId: 'r1', name: 'anki_sync', arguments: JSON.stringify({ deck: 'N2' }),
  preview: 'anki_sync {"deck":"N2"}', status: 'pending', reason: { kind: 'mode', mode: 'auto-edit' },
} as ApprovalRequest

let host: HTMLDivElement
let root: Root
async function render(req: ApprovalRequest): Promise<void> {
  await act(async () => root.render(React.createElement(LocaleProvider, { children: React.createElement(ApprovalCard, { req, onDecide: vi.fn() }) })))
}
const whys = (): string[] => [...host.querySelectorAll('.approval-why')].map((n) => n.textContent || '')
const plugin = (p: Partial<AmadeusPlugin> & { id: string; name: string }): AmadeusPlugin => ({ version: '1.0.0', ...p }) as AmadeusPlugin

beforeEach(() => {
  ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  usePluginStore.setState({ plugins: [
    plugin({ id: 'flashcards', name: '闪卡' }),
    plugin({ id: 'cardbox', name: '卡片盒' }),
    plugin({ id: 'anki-import', name: 'Anki 导入', dir: 'Anki-import', extends: [{ id: 'flashcards' }] }),
  ] } as any)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); usePluginStore.setState({ plugins: [] } as any) })

describe('ApprovalCard × 拓展的工具', () => {
  it('带 addon:在「为什么问你」上面写来路,名字换成显示名', async () => {
    await render({ ...base, addon: { package: 'Anki-import', id: 'anki-import', extends: ['flashcards'] } })
    const line = host.querySelector('[data-approval-addon]')
    expect(line?.textContent).toBe(translateFor('zh', 'approval.addon.from', { addon: 'Anki 导入', bases: '「闪卡」' }))
    expect(line?.className).toBe('approval-why')
    // 12-19 观感 A:「为什么问你」进了卡顶一行(.cr-top),来路这行在卡里、问题上面
    expect(host.querySelector('.cr-top .approval-why')?.textContent).toBeTruthy()
    expect(line!.compareDocumentPosition(host.querySelector('.approval-q')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
  it('没有 addon:没有这一行(和今天一样)', async () => {
    await render(base)
    expect(host.querySelector('[data-approval-addon]')).toBeNull()
  })
  it('换不出显示名:拓展用包名、原插件用 id;叠在两个上都写', async () => {
    await render({ ...base, addon: { package: 'Some-addon', extends: ['flashcards', 'unknown-base'] } })
    expect(host.querySelector('[data-approval-addon]')?.textContent).toBe(translateFor('zh', 'approval.addon.from', { addon: 'Some-addon', bases: '「闪卡」「unknown-base」' }))
  })
  it('目录名对上但事件带的 id 对不上(目录被别的拓展复用过):不认那个显示名;原插件按包名也认', async () => {
    usePluginStore.setState({ plugins: [
      plugin({ id: 'market-123', packageId: 'flashcards', name: '闪卡' } as never),
      plugin({ id: 'anki-export', name: 'Anki 导出', dir: 'Anki-import', extends: [{ id: 'flashcards' }] }),
    ] } as any)
    await render({ ...base, addon: { package: 'Anki-import', id: 'anki-import', extends: ['flashcards'] } })
    expect(host.querySelector('[data-approval-addon]')?.textContent).toBe(translateFor('zh', 'approval.addon.from', { addon: 'Anki-import', bases: '「闪卡」' }))
  })
  it('显示名里的改方向 / 控制字符去掉', async () => {
    usePluginStore.setState({ plugins: [plugin({ id: 'flashcards', name: '闪\u202e卡' }), plugin({ id: 'anki-import', name: 'Anki\u0007 导入', dir: 'Anki-import', extends: [{ id: 'flashcards' }] })] } as any)
    await render({ ...base, addon: { package: 'Anki-import', id: 'anki-import', extends: ['flashcards'] } })
    expect(host.querySelector('[data-approval-addon]')?.textContent).toBe(translateFor('zh', 'approval.addon.from', { addon: 'Anki 导入', bases: '「闪卡」' }))
  })
  it('远程那行和这行都在:远程在上', async () => {
    await render({ ...base, remote: { via: 'lan' }, addon: { package: 'Anki-import', extends: ['flashcards'] } } as ApprovalRequest)
    const remote = host.querySelector('[data-approval-remote]')!
    const addon = host.querySelector('[data-approval-addon]')!
    expect(remote.compareDocumentPosition(addon) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('approvalAddonText / sanitizeApprovalAddon', () => {
  const t = (k: string, v?: Record<string, unknown>) => translateFor('en', k, v as any)
  it('英文:两个原插件用 and 连;没有原插件只写拓展名', () => {
    expect(approvalAddonText({ package: 'p', extends: ['a', 'b'] }, { addon: 'Anki import', bases: ['Flashcards', 'Card Box'] }, 'en', t))
      .toBe('From an add-on · Anki import on Flashcards and Card Box')
    expect(approvalAddonText({ package: 'p', extends: [] }, { addon: 'Anki import', bases: [] }, 'en', t)).toBe('From an add-on · Anki import')
    expect(approvalAddonText(undefined, undefined, 'en', t)).toBe('')
  })
  it('清洗:目录名缺了整个不认;控制 / 隐形字符去掉;原插件只认字符串、最多 8 个', () => {
    expect(sanitizeApprovalAddon(null)).toBeUndefined()
    expect(sanitizeApprovalAddon({ id: 'x', extends: ['a'] })).toBeUndefined()
    expect(sanitizeApprovalAddon({ package: '  ' })).toBeUndefined()
    expect(sanitizeApprovalAddon({ package: 'Kit‮', id: 7, extends: ['a', 1, '', 'b\u0007'] })).toEqual({ package: 'Kit', extends: ['a', 'b'] })
    expect(sanitizeApprovalAddon({ package: 'K', extends: Array.from({ length: 12 }, (_, i) => `b${i}`) })!.extends).toHaveLength(8)
  })
})
