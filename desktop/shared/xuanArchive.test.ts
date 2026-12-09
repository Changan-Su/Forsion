import { describe, expect, it } from 'vitest'
import { validateXuanArchive } from './xuanArchive'

describe('Xuan npm asset inventory', () => {
  const names = ['renderer.js', 'renderer.css', 'excalidraw.js', 'excalidraw.css', 'fonts/test/test.woff2']
  function archive() {
    const files = new Map(names.map(name => ['assets/' + name, Uint8Array.of(1)]))
    files.set('assets/version.json', new TextEncoder().encode(JSON.stringify({ version: '0.2.0', files: Object.fromEntries(names.map(name => [name, 1])) })))
    return files
  }
  it('checks the header and every required file before staging', () => {
    const files = archive()
    expect(() => validateXuanArchive(files, '0.2.0')).not.toThrow()
    expect(() => validateXuanArchive(files, '0.1.0')).toThrow()
    files.delete('assets/renderer.js')
    expect(() => validateXuanArchive(files, '0.2.0')).toThrow('renderer.js')
  })
})
