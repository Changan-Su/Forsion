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

interface Renderer {
  Canvas: React.ComponentType<ShellCanvasProps>
  mountPluginBoard(el: HTMLElement, options: PluginBoardOptions): PluginBoardHandle
  pluginBoardToSvg(scene: PluginBoardScene, options?: {theme?: 'light' | 'dark'; padding?: number}): Promise<PluginBoardSvg | null>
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
export function loadXuan(): Promise<Renderer> {
  return instance ??= openAvailable().catch(error => { instance = undefined; throw error })
}
