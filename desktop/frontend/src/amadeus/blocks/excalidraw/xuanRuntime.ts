import React from 'react'
import * as reactDOM from 'react-dom'
import * as reactClient from 'react-dom/client'
import * as jsx from 'react/jsx-runtime'
import { mountHostReact, SelectionBar } from '@lcl/components'
import { OverlayAt, UI_ZOOM_EVENT, useNativeChromeExtras } from '@lcl/engine'
import { reducedMotion } from '@lcl/engine/spring'
import { registerMessages, translate, translateFor, useI18n } from '../../../i18n'
import { useEscape } from '../../components/Dialogs'
import type { ShellCanvasProps } from './boardShell'
import type { PluginBoardOptions, PluginBoardScene, PluginBoardHandle, PluginBoardSvg } from '../../plugins/types'
import { packagedXuanSource, resolveXuanSource } from './xuanSource'
import { loadXuanAsset } from './xuanAssets'
import type { SceneLike } from '@amadeus-shared/excalidraw/reconcile'
import type { BoardSettings } from '@amadeus-shared/excalidraw/board'
import type { BoardGraph, BoardLayoutIssue, BoardOp, BoardPlacement } from '../../../../../../tangu-agent/src/contracts/board'

/** Tangu whiteboard tools: the engine-touching core a Xuan build exposes as `renderer.agent` (Xuan src/agent/*).
 *  npm @forsion/xuan@0.1.0 has none, so callers feature-detect `agent?.version === 1`. */
export interface XuanAgentCore {
  version: 1
  /** Does not mutate `scene`; every touched element gets version+1 / a new versionNonce. errors non-empty ⇒ nothing applied. */
  edit(scene: SceneLike, req: { ops?: BoardOp[]; mermaid?: string; graph?: BoardGraph; at?: BoardPlacement & { x?: number; y?: number; frame?: string } }): Promise<{
    scene: SceneLike
    idMap: Record<string, string>
    changed: { added: string[]; updated: string[]; deleted: string[] }
    issues: BoardLayoutIssue[]
    errors: string[]
  }>
  check(scene: SceneLike, onlyIds?: string[]): BoardLayoutIssue[]
  /** PNG data URL; null = nothing to draw. */
  render(scene: SceneLike, opts?: { frame?: string; ids?: string[]; maxSize?: number; theme?: 'light' | 'dark' }): Promise<{ dataUrl: string; width: number; height: number } | null>
}

/** Notebook pages: the canvas takes a `book` prop (one page per canvas) and `image` pictures one page. A Xuan without it still
 *  opens each page as a plain whiteboard, so callers feature-detect `pages?.version === 1`. */
export interface XuanPages {
  version: 1
  /** Renderer capability: vertical notebook scrolling is available only when this flag is present. */
  vertical?: 1
  /** Always light; the caller applies the canvas's dark filter. null = no paper. lines: draw the ruled lines too. */
  image(scene: SceneLike, settings: BoardSettings, options: { width: number; lines?: boolean }): Promise<Blob | null>
}

interface Renderer {
  Canvas: React.ComponentType<ShellCanvasProps>
  mountPluginBoard(el: HTMLElement, options: PluginBoardOptions): PluginBoardHandle
  pluginBoardToSvg(scene: PluginBoardScene, options?: {theme?: 'light' | 'dark'; padding?: number}): Promise<PluginBoardSvg | null>
  agent?: XuanAgentCore
  pages?: XuanPages
}

async function open({ base, version }: ReturnType<typeof packagedXuanSource>): Promise<Renderer> {
  const asset = (name: string, kind: 'style' | 'script') => loadXuanAsset(new URL(name, base).href, kind)
  window.EXCALIDRAW_ASSET_PATH = base
  window.EXCALIDRAW_EXPORT_SOURCE = 'Forsion Amadeus'
  // The fork sets up its CSS before the renderer theme overrides.
  await Promise.all([asset('excalidraw.css', 'style'), asset('renderer.js', 'script')])
  await asset('renderer.css', 'style')
  const factory = (globalThis as typeof globalThis & { ForsionXuanRenderer?: { version: string; open(adapter: typeof host): Promise<Renderer> } }).ForsionXuanRenderer
  // SelectionBar / OverlayAt: optional for the renderer (feature-detected); it draws the selection bar with the host's own pieces.
  const host = { react: React, reactDOM, reactClient, jsx, mountHostReact, UI_ZOOM_EVENT, useNativeChromeExtras,
    reducedMotion, registerMessages, translate, translateFor, useI18n, useEscape, SelectionBar, OverlayAt, engineReady: () => asset('excalidraw.js', 'script') }
  if (factory?.version !== version) throw new Error('Forsion-Xuan renderer version mismatch')
  return factory.open(host)
}

async function openAvailable(): Promise<Renderer> {
  const source = await resolveXuanSource()
  try { return await open(source) } catch (error) {
    const fallback = packagedXuanSource()
    if (source.base === fallback.base) throw error
    for (const node of document.querySelectorAll<HTMLElement>('[data-xuan-asset]')) {
      if (node.dataset.xuanAsset?.startsWith(source.base)) node.remove()
    }
    console.warn('[Forsion-Xuan] Installed renderer failed, loading the packaged version', error)
    window.dispatchEvent(new CustomEvent('forsion:xuan-runtime-failed', { detail: source.version }))
    return open(fallback)
  }
}

// A single engine owns global pen hooks and the React dispatcher for the life of this window.
let instance: Promise<Renderer> | undefined
let loaded: Renderer | undefined
export function loadXuan(): Promise<Renderer> {
  return instance ??= openAvailable().then(r => (loaded = r)).catch(error => { instance = undefined; throw error })
}

const agentOf = (r: Renderer): XuanAgentCore | null => (r.agent?.version === 1 ? r.agent : null)
/** Loads the renderer (the 6 MB engine on first use) and returns its agent core; null = this Xuan build has none or failed to load. */
export function loadXuanAgent(): Promise<XuanAgentCore | null> {
  return loadXuan().then(agentOf, () => null)
}
/** Without loading anything: undefined = no renderer in this window yet; otherwise what the loaded one can do (it stays for the window's life). */
export function loadedXuanAgent(): XuanAgentCore | null | undefined {
  return loaded && agentOf(loaded)
}
/** Loads the renderer; null = this Xuan build cannot turn pages, or it failed to load. */
export function loadXuanPages(): Promise<XuanPages | null> {
  return loadXuan().then((r) => (r.pages?.version === 1 ? r.pages : null), () => null)
}
/** Whether this renderer can draw a vertically scrolling notebook. Failed and old renderers report false. */
export function xuanCanScroll(): Promise<boolean> {
  return loadXuan().then((r) => r.pages?.version === 1 && r.pages.vertical === 1, () => false)
}
let canScroll: boolean | null = null
/** The same for a component; null until the renderer has loaded. Asking loads it, so ask only where a notebook is in view. */
export function useXuanCanScroll(): boolean | null {
  const [can, setCan] = React.useState(canScroll)
  React.useEffect(() => {
    let here = true
    void xuanCanScroll().then((value) => { canScroll = value; if (here) setCan(value) })
    return () => { here = false }
  }, [])
  return can
}
/** What a PDF page is drawn from: the ink as SVG paths, and the page picture (it also loads the fonts the page's text uses).
 *  null = this Xuan build has no notebook pages, or it failed to load. */
export function loadXuanPrint(): Promise<{ svg: Renderer['pluginBoardToSvg']; image: XuanPages['image'] } | null> {
  return loadXuan().then((r) => (r.pages?.version === 1 ? { svg: r.pluginBoardToSvg, image: r.pages.image } : null), () => null)
}
