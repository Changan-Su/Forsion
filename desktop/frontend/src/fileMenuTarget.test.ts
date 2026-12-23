import { describe, expect, it } from 'vitest'
import { fileMenuTarget } from './fileMenuTarget'
import { FILE_VIEW_PARAM } from './viewFileMatch'

describe('file tab subject', () => {
  it('uses the clicked document including Office plugins, independent of its title', () => {
    for (const [type, key] of Object.entries({ ...FILE_VIEW_PARAM, 'amadeus-editor': 'notePath', 'amadeus-media': 'path' })) {
      expect(fileMenuTarget(type, { [key]: 'Docs/Example.docx', name: 'other' })).toEqual({ kind: 'vault', path: 'Docs/Example.docx' })
    }
    for (const path of ['/tmp/report.pdf', 'D:\\example.docx', '\\\\server\\share\\file']) {
      expect(fileMenuTarget('amadeus-plugin-file', { filePath: path })).toEqual({ kind: 'host', path })
      expect(fileMenuTarget('wsfile', { path })?.kind).toBe('host')
    }
  })
  it('rejects non-file, transient and unsafe targets', () => {
    expect(fileMenuTarget('wsfile', { path: '/a', tkey: 'remote' })).toBeUndefined()
    expect(fileMenuTarget('wsfile', { name: 'a', path: 'remote/a' })).toBeUndefined()
    expect(fileMenuTarget('chat', { path: '/tmp' })).toBeUndefined()
    expect(fileMenuTarget('amadeus-editor', { notePath: '../a' })).toBeUndefined()
  })
})
