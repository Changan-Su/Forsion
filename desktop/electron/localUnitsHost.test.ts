import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import { expect, it, vi } from 'vitest'
import { writeLocalUnitMarker } from './localUnits'
import { createLocalUnitsHost } from './localUnitsHost'

const mock = vi.hoisted(() => {
  const resized = {}
  const resize = vi.fn(() => resized)
  return {
    handlers: new Map<string, (...args: unknown[]) => unknown>(), resized, resize,
    decode: vi.fn(() => ({ isEmpty: () => false, resize })),
  }
})
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { on: vi.fn(), off: vi.fn() },
  ipcMain: { handle: (name: string, fn: (...args: unknown[]) => unknown) => mock.handlers.set(name, fn) },
  nativeImage: { createFromBuffer: mock.decode },
}))

it('applies only the current marker glyph from the trusted Windows Unit main window', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'local-unit-icon-'))
  const platform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  const marker = { schema: 1 as const, id: '00000000-0000-4000-8000-000000000001', name: 'Unit', icon: '🚀', channel: 'dev' as const, createdAt: 0 }
  const win = {} as BrowserWindow
  const sender = {}
  const setTaskbarIcon = vi.fn()
  const host = createLocalUnitsHost({
    registryFile: join(dir, 'registry.json'), channel: 'dev', self: { id: marker.id, dir },
    defaultParent: dir, home: dir, guard: { strict: [], cover: [] },
    isMainSender: (event) => event.sender === sender, mainWindow: () => win, setTaskbarIcon,
    showMainWindow: () => {}, spawnInstance: () => false,
    addToDesktop: async () => ({ ok: false, code: 'unpackaged' }), log: () => {},
  })
  try {
    writeLocalUnitMarker(dir, marker)
    const apply = mock.handlers.get('localUnits:setTaskbarIcon')!
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII='
    const oversized = Buffer.from(png.split(',')[1], 'base64')
    oversized.writeUInt32BE(1025, 16)
    oversized.writeUInt32BE(1025, 20)
    expect(apply({ sender: {} }, marker.icon, png)).toBe(false)
    expect(apply({ sender }, marker.icon, 'not a PNG')).toBe(false)
    expect(apply({ sender }, marker.icon, 'data:image/png;base64,' + oversized.toString('base64'))).toBe(false)
    expect(mock.decode).not.toHaveBeenCalled()
    expect(apply({ sender }, marker.icon, png)).toBe(true)
    expect(mock.resize).toHaveBeenCalledWith({ width: 256, height: 256, quality: 'best' })
    expect(setTaskbarIcon).toHaveBeenCalledWith(win, mock.resized)
    mock.resize.mockImplementationOnce(() => {
      writeLocalUnitMarker(dir, { ...marker, icon: '' })
      return mock.resized
    })
    expect(apply({ sender }, marker.icon, png)).toBe(false)
    expect(apply({ sender }, '', png)).toBe(true)
    expect(setTaskbarIcon).toHaveBeenCalledTimes(2)
  } finally {
    host.dispose()
    Object.defineProperty(process, 'platform', { value: platform })
    await rm(dir, { recursive: true, force: true })
  }
})
