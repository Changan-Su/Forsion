/** Read the painted card in screen DIP. A Windows Mini may occupy only part of its native client area. */
async function miniWindows({ BrowserWindow }) {
  const windows = BrowserWindow.getAllWindows().filter(w => !w.isDestroyed() && w.webContents.getURL().includes('window=mini'))
  return Promise.all(windows.map(async w => {
    const contents = w.webContents
    const client = process.platform === 'win32' ? w.getContentBounds() : w.getBounds()
    let bounds = client
    if (process.platform === 'win32') {
      const card = await contents.executeJavaScript("document.querySelector('.mini-card-shell')?.getBoundingClientRect().toJSON()")
      if (!card) return null
      const dip = value => Math.round(value * contents.getZoomFactor())
      bounds = { x: client.x + dip(card.x), y: client.y + dip(card.y), width: dip(card.width), height: dip(card.height) }
    }
    return { id: w.id, pid: contents.getOSProcessId(), visible: w.isVisible(), pinned: w.isAlwaysOnTop(), title: w.getTitle(), ...bounds }
  }))
}

async function readMiniWindows(app) {
  const until = Date.now() + 10000
  do {
    const rows = await app.evaluate(miniWindows)
    if (rows.every(Boolean)) return rows
    await new Promise(resolve => setTimeout(resolve, 50))
  } while (Date.now() < until)
  throw new Error('Mini window did not paint a card')
}

module.exports = { readMiniWindows }
