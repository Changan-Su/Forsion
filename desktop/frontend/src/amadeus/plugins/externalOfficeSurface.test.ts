import { describe, expect, it, vi } from 'vitest'
import { externalOfficeSurface } from './externalOfficeSurface'

describe('external Office file view io', () => {
  it('reads only the mounted path and never writes', async () => {
    const bytes = new Uint8Array([0x50, 0x4b])
    const bridge = { readExternalOffice: vi.fn(async () => bytes) }
    const s = externalOfficeSurface('C:\\docs\\Report.docx', bridge)
    expect(await s.io.readBytes('C:/docs/Report.docx')).toBe(bytes)
    expect(bridge.readExternalOffice).toHaveBeenCalledWith('C:\\docs\\Report.docx')
    await expect(s.io.readBytes('C:/docs/Other.docx')).rejects.toThrow('outside')
    await expect(s.io.readBytes('C:/docs/.Report.docx.annot.json')).rejects.toThrow('outside')
    await expect(s.io.writeBytes('C:/docs/Report.docx', bytes)).rejects.toThrow('read-only')
    await expect(s.io.writeBytes('C:/docs/.Report.docx.annot.json', bytes)).rejects.toThrow('read-only')
    expect(s.io.saveCopy).toBeUndefined()
    expect(bridge.readExternalOffice).toHaveBeenCalledTimes(1)
  })

  it('stops after the view closes and reports a missing bridge', async () => {
    const s = externalOfficeSurface('/tmp/a.xlsx', { readExternalOffice: vi.fn(async () => new Uint8Array()) })
    s.dispose()
    await expect(s.io.readBytes('/tmp/a.xlsx')).rejects.toThrow('closed')
    await expect(externalOfficeSurface('/tmp/a.xlsx', {}).io.readBytes('/tmp/a.xlsx')).rejects.toThrow('unavailable')
  })
})
