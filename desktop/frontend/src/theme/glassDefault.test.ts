import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { glassDefaultFor, resolveGlass } from './glassDefault'

describe('glass default (global 毛玻璃 switch)', () => {
  it('keeps whatever the user stored, on every platform', () => {
    for (const p of ['darwin', 'win32', 'linux', undefined]) {
      expect(resolveGlass('on', p)).toBe(true)
      expect(resolveGlass('off', p)).toBe(false)
    }
  })
  it('defaults off only on Windows desktop', () => {
    expect(resolveGlass(null, 'win32')).toBe(false)
    expect(resolveGlass(null, 'darwin')).toBe(true)
    expect(resolveGlass(null, 'linux')).toBe(true)
    expect(resolveGlass(null, undefined)).toBe(true)
    expect(glassDefaultFor('win32')).toBe(false)
  })
  it('treats an unrecognised stored value as unset, not as off', () => {
    expect(resolveGlass('', 'darwin')).toBe(true)
    expect(resolveGlass('garbage', 'darwin')).toBe(true)
    expect(resolveGlass('garbage', 'win32')).toBe(false)
  })
  it('every first-frame script (desktop / web / mobile index.html) follows the same rule', () => {
    for (const rel of ['../../index.html', '../../../../web/index.html', '../../../../mobile/index.html']) {
      const html = readFileSync(resolve(__dirname, rel), 'utf8')
      expect(html).toMatch(/glassRaw === 'off' \? 'off' : glassRaw === 'on' \? 'on' : \(glassWin \? 'off' : 'on'\)/)
      expect(html).toMatch(/window\.tangu\.platform === 'win32'/)
      expect(html).not.toMatch(/getItem\('forsion_glass'\) === 'off' \? 'off' : 'on'/)
    }
  })
})
