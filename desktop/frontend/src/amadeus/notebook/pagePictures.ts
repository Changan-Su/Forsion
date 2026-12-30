/** 笔记本一页的图:翻页时滑进来的邻页(只有笔迹,纸由画布画)和总览的缩略图(连纸带线)。只在内存里,关掉窗口就没了。
 *
 *  - 图跟着内容走:页在 drawingStore 里就看它的场景和纸换没换;不在就读一次文件,外面改过它再读。
 *  - 画图占主线程,所以排队一张张画,并且只在没人按着、没人滚动的空当里画。 */
import { useEffect, useReducer } from 'react'
import { create } from 'zustand'
import { parseDrawing } from '@amadeus-shared/excalidraw/format'
import { DEFAULT_BOARD, readBoard, type BoardSettings } from '@amadeus-shared/excalidraw/board'
import type { SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import { amadeus } from '../api'
import { drawingUnsaved, useDrawStore } from '../store/drawingStore'
import { onNotePathGone, usePageStore } from '../store/pageStore'
import { loadXuanPages } from '../blocks/excalidraw/xuanRuntime'

export type PictureKind = 'face' | 'thumb'

export interface PagePicture {
  /** null = 这一页读不出来,或这个 Xuan 画不了页。 */
  url: string | null
  settings: BoardSettings
  /** 照什么画的:内存里的场景对象,或 null = 盘上的文件。 */
  scene: SceneLike | null
  /** 照盘上的文件画的话,那时文件是第几版。 */
  rev: number
}

const LIMIT: Record<PictureKind, number> = { face: 8, thumb: 240 }
const pictures: Record<PictureKind, Map<string, PagePicture>> = { face: new Map(), thumb: new Map() }
/** 盘上的文件被外面改过几次(路径 → 次数)。 */
const useRevs = create<{ of: Record<string, number> }>(() => ({ of: {} }))
const revOf = (path: string): number => useRevs.getState().of[path] ?? 0
const bump = (path: string): void => useRevs.setState((s) => ({ of: { ...s.of, [path]: (s.of[path] ?? 0) + 1 } }))

function keep(kind: PictureKind, path: string, picture: PagePicture): void {
  const map = pictures[kind]
  const old = map.get(path)?.url
  map.delete(path)
  map.set(path, picture)
  // 晚一点再收:画布手里可能还拿着旧的那张
  if (old && old !== picture.url) setTimeout(() => URL.revokeObjectURL(old), 2000)
  for (const [key, p] of map) {
    if (map.size <= LIMIT[kind]) break
    map.delete(key)
    if (p.url) URL.revokeObjectURL(p.url)
  }
}

/** 手停下来多久才算空当。正写着的那一页一停笔就会重画缩略图,等久一点,别卡在两笔之间。 */
const QUIET: Record<PictureKind, number> = { face: 260, thumb: 900 }
let touched = 0
/** 按着的手指 / 笔 / 鼠标键。丢了抬起事件的(切走窗口)靠 blur 和没按键的移动清掉,不然图永远不画。 */
const held = new Set<number>()
if (typeof window !== 'undefined') {
  const note = (): void => { touched = performance.now() }
  window.addEventListener('pointerdown', (e) => { held.add(e.pointerId); note() }, true)
  for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, (e) => { held.delete(e.pointerId); note() }, true)
  window.addEventListener('pointermove', (e) => { if (!e.buttons) held.delete(e.pointerId) }, { capture: true, passive: true })
  for (const type of ['wheel', 'keydown'] as const) window.addEventListener(type, note, { capture: true, passive: true })
  window.addEventListener('blur', () => held.clear())
}
const quiet = async (kind: PictureKind): Promise<void> => {
  for (;;) {
    const left = held.size ? 100 : touched + QUIET[kind] - performance.now()
    if (left <= 0 || !touched) return
    await new Promise((resolve) => setTimeout(resolve, left))
  }
}

/** 两种图各排各的:整页图不用排在等着长空当的缩略图后面。 */
const line: Record<PictureKind, Promise<unknown>> = { face: Promise.resolve(), thumb: Promise.resolve() }
const inLine = (kind: PictureKind, job: () => Promise<void>): void => { line[kind] = line[kind].then(job, job).catch(() => {}) }

/** 画一张;已有的就是照现在的内容画的则不画。 */
async function draw(kind: PictureKind, path: string, width: number): Promise<void> {
  const generation = useDrawStore.getState().gen
  const entry = useDrawStore.getState().entries[path]
  const have = pictures[kind].get(path)
  let scene: SceneLike | null = null
  let settings = DEFAULT_BOARD
  let source: Pick<PagePicture, 'scene' | 'rev'>
  if (entry?.status === 'ok' && entry.scene) {
    if (have?.scene === entry.scene && have.settings === entry.settings) return
    scene = useDrawStore.getState().seedFor(path)
    settings = entry.settings
    source = { scene: entry.scene, rev: revOf(path) }
  } else {
    if (entry?.status === 'loading') return
    if (have && have.rev === revOf(path)) return
    source = { scene: null, rev: revOf(path) }
    const text = await amadeus.readTextFile(path).catch(() => null)
    const parsed = text === null ? null : parseDrawing(text)
    if (text !== null) settings = readBoard(text)
    try { scene = parsed ? JSON.parse(parsed.sceneJson) as SceneLike : null } catch { scene = null }
  }
  const blob = scene && (await (await loadXuanPages())?.image(scene, settings, { width, lines: kind === 'thumb' }).catch(() => null))
  if (generation !== useDrawStore.getState().gen) return
  keep(kind, path, { url: blob ? URL.createObjectURL(blob) : null, settings, ...source })
}

/** 这一页的图。path 为空或 on=false 时不画(不在屏幕上);已经画过的照样给。width:图的宽,设备像素。 */
export function usePagePicture(kind: PictureKind, path: string | null, width: number, on = true): PagePicture | null {
  const [, redraw] = useReducer((n: number) => n + 1, 0)
  const entry = useDrawStore((s) => (path ? s.entries[path] : undefined))
  const rev = useRevs((s) => (path ? s.of[path] ?? 0 : 0))
  const generation = useDrawStore((s) => s.gen)
  useEffect(() => {
    if (!path || !on || width <= 0) return
    let gone = false
    inLine(kind, async () => {
      if (gone) return
      if (pictures[kind].has(path) || kind === 'face') await quiet(kind)
      if (gone) return
      await draw(kind, path, width)
      // 没画也要看一眼:上一次排的那趟可能已经照新内容画好了,只是它自己作废了,没人通知这里换图
      if (!gone) redraw()
    })
    return () => { gone = true }
  }, [kind, path, width, on, rev, generation, entry?.scene, entry?.settings, entry?.status])
  return path ? pictures[kind].get(path) ?? null : null
}

/** 整页图还没跟上这一页写了的。画布换走以后那里只剩图,换之前先等它。读的是此刻,不触发重画。 */
export function faceBehind(path: string): boolean {
  const entry = useDrawStore.getState().entries[path]
  return entry?.status === 'ok' && (drawingUnsaved(path) || pictures.face.get(path)?.scene !== entry.scene)
}

amadeus?.onExternalChange?.((p) => {
  const path = p.replace(/\\/g, '/')
  if (pictures.thumb.has(path) || pictures.face.has(path)) bump(path)
})

// 自己写的不会从 onExternalChange 回来:记成又改过一版,不然翻远了、内存里放掉以后还拿旧图
useDrawStore.subscribe((s, before) => {
  if (s.entries === before.entries) return
  for (const path of new Set([...pictures.thumb.keys(), ...pictures.face.keys()])) {
    const [now, old] = [s.entries[path], before.entries[path]]
    if (now?.scene && old?.scene && (now.scene !== old.scene || now.settings !== old.settings)) bump(path)
  }
})

onNotePathGone((from, kind, to) => {
  for (const map of Object.values(pictures)) {
    for (const [path, picture] of [...map]) {
      if (path !== from && !(kind === 'prefix' && path.startsWith(`${from}/`))) continue
      map.delete(path)
      if (to) map.set(to + path.slice(from.length), { ...picture, rev: revOf(to + path.slice(from.length)) })
      else if (picture.url) URL.revokeObjectURL(picture.url)
    }
  }
})

let vault = usePageStore.getState().vaultRoot
usePageStore.subscribe((s) => {
  if (s.vaultRoot === vault) return
  vault = s.vaultRoot
  for (const map of Object.values(pictures)) {
    for (const p of map.values()) if (p.url) URL.revokeObjectURL(p.url)
    map.clear()
  }
  useRevs.setState({ of: {} })
})
