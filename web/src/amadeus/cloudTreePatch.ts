export interface CloudTreeFile {
  path: string
  size: number
}

export interface CloudTreeEntry {
  path: string
  kind: string
  seq: number
  hash?: string | null
  size?: number
  updatedAt?: string | null
}

export interface CloudTreeSnapshot {
  pages: string[]
  files: CloudTreeFile[]
  folders: string[]
  seq: number
  maxFileBytes?: number
  entries?: CloudTreeEntry[]
  moved?: Array<{ prefix: string; vaultId: string; at?: string }>
}

export type CloudTreePatch =
  | { kind: 'move-file'; from: string; to: string; seq?: number; vaultSeq?: number }
  | { kind: 'add-page'; path: string }
  | { kind: 'add-file'; path: string; size: number }
  | { kind: 'add-folder'; path: string }
  | { kind: 'move-folder'; from: string; to: string }
  | { kind: 'delete-file'; path: string }
  | { kind: 'delete-folder'; path: string }

const byPath = <T extends { path: string }>(items: T[]): T[] =>
  [...items].sort((a, b) => a.path.localeCompare(b.path))

const byName = (items: string[]): string[] => [...items].sort((a, b) => a.localeCompare(b))

const isUnder = (path: string, prefix: string): boolean => path === prefix || path.startsWith(`${prefix}/`)

const movePath = (path: string, from: string, to: string): string =>
  path === from ? to : `${to}${path.slice(from.length)}`

const cloneTree = (tree: CloudTreeSnapshot): CloudTreeSnapshot => ({
  ...tree,
  pages: [...tree.pages],
  files: tree.files.map((file) => ({ ...file })),
  folders: [...tree.folders],
  ...(tree.entries ? { entries: tree.entries.map((entry) => ({ ...entry })) } : {}),
  ...(tree.moved ? { moved: tree.moved.map((move) => ({ ...move })) } : {}),
})

const hasPath = (tree: CloudTreeSnapshot, path: string): boolean =>
  tree.pages.includes(path) || tree.files.some((file) => file.path === path) ||
  tree.folders.includes(path) || tree.entries?.some((entry) => entry.path === path) === true

const parentPath = (path: string): string => {
  const slash = path.lastIndexOf('/')
  return slash < 0 ? '' : path.slice(0, slash)
}

const hasMaterializedParents = (tree: CloudTreeSnapshot, path: string): boolean => {
  let parent = parentPath(path)
  while (parent) {
    if (!tree.folders.includes(parent)) return false
    parent = parentPath(parent)
  }
  return true
}

function moveFile(tree: CloudTreeSnapshot, from: string, to: string, seq?: number, vaultSeq?: number): CloudTreeSnapshot | null {
  if (!from || !to || from === to || hasPath(tree, to) || !hasMaterializedParents(tree, to)) return null
  const page = tree.pages.includes(from)
  const file = tree.files.find((item) => item.path === from)
  const entry = tree.entries?.find((item) => item.path === from)
  if (!page && !file && !entry) return null

  const next = cloneTree(tree)
  next.pages = byName(next.pages.map((path) => path === from ? to : path))
  next.files = byPath(next.files.map((item) => item.path === from ? { ...item, path: to } : item))
  if (next.entries) {
    next.entries = byPath(next.entries.map((item) => item.path === from
      ? { ...item, path: to, ...(seq === undefined ? {} : { seq }) }
      : item))
  }
  if (vaultSeq !== undefined) next.seq = vaultSeq
  return next
}

function moveFolder(tree: CloudTreeSnapshot, from: string, to: string): CloudTreeSnapshot | null {
  if (!from || !to || from === to || isUnder(to, from) || !hasMaterializedParents(tree, to) || !tree.folders.some((path) => isUnder(path, from))) return null
  if (tree.folders.some((path) => !isUnder(path, from) && isUnder(path, to)) ||
      tree.pages.some((path) => !isUnder(path, from) && isUnder(path, to)) ||
      tree.files.some((file) => !isUnder(file.path, from) && isUnder(file.path, to))) return null
  const next = cloneTree(tree)
  next.pages = byName(next.pages.map((path) => isUnder(path, from) ? movePath(path, from, to) : path))
  next.files = byPath(next.files.map((file) => isUnder(file.path, from)
    ? { ...file, path: movePath(file.path, from, to) }
    : file))
  next.folders = byName(next.folders.map((path) => isUnder(path, from) ? movePath(path, from, to) : path))
  if (next.entries) {
    next.entries = byPath(next.entries.map((entry) => isUnder(entry.path, from)
      ? { ...entry, path: movePath(entry.path, from, to) }
      : entry))
  }
  return next
}

function addFolder(tree: CloudTreeSnapshot, path: string): CloudTreeSnapshot | null {
  if (!path || hasPath(tree, path)) return null
  const next = cloneTree(tree)
  const parts = path.split('/').filter(Boolean)
  for (let i = 1; i <= parts.length; i++) next.folders.push(parts.slice(0, i).join('/'))
  next.folders = byName([...new Set(next.folders)])
  return next
}

function addPage(tree: CloudTreeSnapshot, path: string): CloudTreeSnapshot | null {
  if (!path || hasPath(tree, path)) return null
  if (tree.entries) return null
  const next = cloneTree(tree)
  next.pages = byName([...next.pages, path])
  return next
}

function addFile(tree: CloudTreeSnapshot, path: string, size: number): CloudTreeSnapshot | null {
  if (!path || !Number.isFinite(size) || size < 0 || hasPath(tree, path)) return null
  if (tree.entries) return null
  const next = cloneTree(tree)
  next.files = byPath([...next.files, { path, size }])
  return next
}

function deleteFile(tree: CloudTreeSnapshot, path: string): CloudTreeSnapshot | null {
  if (!path || !hasPath(tree, path)) return null
  const next = cloneTree(tree)
  next.pages = next.pages.filter((item) => item !== path)
  next.files = next.files.filter((item) => item.path !== path)
  if (next.entries) next.entries = next.entries.filter((item) => item.path !== path)
  return next
}

function deleteFolder(tree: CloudTreeSnapshot, path: string): CloudTreeSnapshot | null {
  if (!path || !tree.folders.some((item) => isUnder(item, path))) return null
  const next = cloneTree(tree)
  next.pages = next.pages.filter((item) => !isUnder(item, path))
  next.files = next.files.filter((item) => !isUnder(item.path, path))
  next.folders = next.folders.filter((item) => !isUnder(item, path))
  if (next.entries) next.entries = next.entries.filter((item) => !isUnder(item.path, path))
  return next
}

export function patchCloudTree(tree: CloudTreeSnapshot, patch: CloudTreePatch): CloudTreeSnapshot | null {
  switch (patch.kind) {
    case 'move-file': return moveFile(tree, patch.from, patch.to, patch.seq, patch.vaultSeq)
    case 'move-folder': return moveFolder(tree, patch.from, patch.to)
    case 'add-folder': return addFolder(tree, patch.path)
    case 'add-page': return addPage(tree, patch.path)
    case 'add-file': return addFile(tree, patch.path, patch.size)
    case 'delete-file': return deleteFile(tree, patch.path)
    case 'delete-folder': return deleteFolder(tree, patch.path)
  }
}
