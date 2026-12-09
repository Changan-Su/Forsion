// The registry SHA-512 protects the tarball's bytes. The inventory catches incomplete publisher builds.
export function validateXuanArchive(files: ReadonlyMap<string, Uint8Array>, version: string): void {
  const catalog = JSON.parse(new TextDecoder().decode(files.get('assets/version.json')))
  if (catalog.version !== version || !catalog.files || typeof catalog.files !== 'object') throw new Error('Invalid Xuan asset inventory')
  const names = Object.keys(catalog.files)
  const required = ['excalidraw.js', 'excalidraw.css', 'renderer.js', 'renderer.css']
  if (required.some(key => !names.includes(key)) || !names.some(n => n.startsWith('fonts/') && n.endsWith('.woff2'))) {
    throw new Error('Incomplete Xuan runtime')
  }
  for (const [name, size] of Object.entries(catalog.files)) {
    if (typeof size !== 'number' || size <= 0 || files.get('assets/' + name)?.byteLength !== size) throw new Error('Missing Xuan asset: ' + name)
  }
}
