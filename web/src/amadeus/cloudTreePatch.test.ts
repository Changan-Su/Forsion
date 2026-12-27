import { describe, expect, it } from 'vitest'
import { patchCloudTree, type CloudTreeSnapshot } from './cloudTreePatch'

const source = (): CloudTreeSnapshot => ({
  pages: ['A.md', 'Work/Nested.md', 'Work/Readme.md'],
  files: [{ path: 'Work/image.png', size: 4 }, { path: 'Work/Sub/data.bin', size: 8 }],
  folders: ['Work', 'Work/Sub'],
  entries: [
    { path: 'A.md', kind: 'page', seq: 1 },
    { path: 'Work/Nested.md', kind: 'page', seq: 2 },
    { path: 'Work/Readme.md', kind: 'page', seq: 3 },
    { path: 'Work/image.png', kind: 'binary', seq: 4 },
    { path: 'Work/Sub/data.bin', kind: 'binary', seq: 5 },
  ],
  seq: 8,
})

describe('cloud tree path patches', () => {
  it('matches a file rename including the per-file sequence', () => {
    const next = patchCloudTree(source(), { kind: 'move-file', from: 'Work/Nested.md', to: 'Work/Renamed.md', seq: 9 })
    expect(next).toEqual({
      ...source(),
      pages: ['A.md', 'Work/Readme.md', 'Work/Renamed.md'],
      entries: [
        { path: 'A.md', kind: 'page', seq: 1 },
        { path: 'Work/image.png', kind: 'binary', seq: 4 },
        { path: 'Work/Readme.md', kind: 'page', seq: 3 },
        { path: 'Work/Renamed.md', kind: 'page', seq: 9 },
        { path: 'Work/Sub/data.bin', kind: 'binary', seq: 5 },
      ],
      files: [{ path: 'Work/image.png', size: 4 }, { path: 'Work/Sub/data.bin', size: 8 }],
    })
  })

  it('moves every nested path and preserves file metadata', () => {
    const next = patchCloudTree(source(), { kind: 'move-folder', from: 'Work', to: 'Archive' })
    expect(next?.pages).toEqual(['A.md', 'Archive/Nested.md', 'Archive/Readme.md'])
    expect(next?.files).toEqual([
      { path: 'Archive/image.png', size: 4 },
      { path: 'Archive/Sub/data.bin', size: 8 },
    ])
    expect(next?.folders).toEqual(['Archive', 'Archive/Sub'])
    expect(next?.entries?.map((entry) => entry.path)).toEqual([
      'A.md', 'Archive/image.png', 'Archive/Nested.md', 'Archive/Readme.md', 'Archive/Sub/data.bin',
    ])
  })

  it('adds a nested folder and rejects ambiguous patches', () => {
    expect(patchCloudTree(source(), { kind: 'add-folder', path: 'Work/New' })?.folders)
      .toEqual(['Work', 'Work/New', 'Work/Sub'])
    expect(patchCloudTree(source(), { kind: 'move-file', from: 'missing.md', to: 'New.md', seq: 1 })).toBeNull()
    expect(patchCloudTree(source(), { kind: 'add-page', path: 'New.md' })).toBeNull()
  })
})
