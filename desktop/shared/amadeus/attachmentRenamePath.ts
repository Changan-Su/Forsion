import { pageFileName } from './compiler/names'

/** Keep the file type and directory when renaming an attachment. */
export function attachmentRenamePath(oldPath: string, newName: string): string | null {
  const path = oldPath.replace(/\\/g, '/')
  const leaf = pageFileName(path)
  const ext = /\.[\w-]+$/.exec(leaf)?.[0]
  if (!ext || ext.length === leaf.length || /^\.(?:md|db)$/i.test(ext)) return null
  let name = newName.trim()
  if (name.toLowerCase().endsWith(ext.toLowerCase())) name = name.slice(0, -ext.length).trimEnd()
  if (!name || name.startsWith('.') || /[\\/:*?"<>|[\]#%\u0000-\u001f]/.test(name)) return null
  return path.slice(0, path.length - leaf.length) + name + ext
}
