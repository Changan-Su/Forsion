// Test-only Windows experiment. Keeps the actual Mini renderer and resize IPC.
const { miniResizeShape } = require('../../electron/miniResizeShape.ts')

async function attachFixedMiniSurface(app) {
  return app.evaluate(async ({ BrowserWindow, screen }, shapeSource) => {
    const windows = BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().includes('window=mini'))
    if (windows.length !== 1 || process.platform !== 'win32') throw Error('Expected one isolated Windows Mini')
    const win = windows[0]
    const nativeBounds = win.getContentBounds.bind(win)
    const setNativeBounds = win.setContentBounds.bind(win)
    const setNativeShape = win.setShape.bind(win)
    const start = nativeBounds()
    const workArea = screen.getDisplayMatching(start).workArea
    const envelope = {
      ...start,
      width: Math.min(640, workArea.x + workArea.width - start.x),
      height: Math.min(900, workArea.y + workArea.height - start.y),
    }
    if (envelope.width < start.width || envelope.height < start.height) throw Error('Mini does not fit its test envelope')
    const equal = (a, b) => ['x', 'y', 'width', 'height'].every(k => a[k] === b[k])
    const resizeCard = async (bounds) => win.webContents.executeJavaScript(`(${(size => {
      const card = document.querySelector('.mini-card-shell')
      if (!card) throw Error('Mini card was detached')
      const root = document.documentElement
      root.style.setProperty('background', getComputedStyle(card).backgroundColor, 'important')
      card.style.width = 'calc(' + size.width + 'px / var(--uiz, 1))'
      card.style.height = 'calc(' + size.height + 'px / var(--uiz, 1))'
      return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
        const { width, height } = card.getBoundingClientRect()
        resolve({ width, height })
      })))
    }).toString()})(${JSON.stringify(bounds)})`)
    const initial = await win.webContents.executeJavaScript(`(() => {
      const card = document.querySelector('.mini-card-shell')
      const nodes = [
        [document.documentElement, 'background'], [card, 'width'], [card, 'height'],
      ]
      return {
        radius: parseFloat(getComputedStyle(card).borderTopLeftRadius) * (card.getBoundingClientRect().width / card.offsetWidth),
        styles: nodes.map(([node, name]) => [node.style.getPropertyValue(name), node.style.getPropertyPriority(name)]),
      }
    })()`)
    const shape = new Function('return (' + shapeSource + ')')()
    let wanted = start
    let presented = start
    let draining
    let fault
    let moves = 0
    const paintAndClip = async (bounds) => {
      const painted = await resizeCard(bounds)
      if (Math.abs(painted.width - bounds.width) > 1 || Math.abs(painted.height - bounds.height) > 1)
        throw Error('Mini renderer did not converge on the logical size')
      setNativeShape(shape(bounds.width, bounds.height, initial.radius))
      presented = bounds
      moves++
    }
    const restoreWindow = async (bounds) => {
      if (win.isDestroyed()) return
      win.getContentBounds = nativeBounds
      win.setContentBounds = setNativeBounds
      win.setShape = setNativeShape
      setNativeBounds(bounds)
      setNativeShape(shape(bounds.width, bounds.height, initial.radius))
      await win.webContents.executeJavaScript(`(${(styles => {
        const card = document.querySelector('.mini-card-shell')
        const nodes = [
          [document.documentElement, 'background'], [card, 'width'], [card, 'height'],
        ]
        nodes.forEach(([node, name], index) => {
          if (node) node.style.setProperty(name, ...styles[index])
        })
      }).toString()})(${JSON.stringify(initial.styles)})`)
    }
    let fixed
    try {
      await paintAndClip(start)
      // A native resize can discard the region. Install it after the single
      // priming resize as well, then keep the renderer surface fixed.
      win.setShape = () => {}
      setNativeBounds(envelope)
      setNativeShape(shape(start.width, start.height, initial.radius))
      fixed = nativeBounds()
      if (!equal(fixed, envelope)) throw Error('Native Mini work area did not allow the test envelope')
    } catch (error) {
      await restoreWindow(start)
      throw error
    }
    win.getContentBounds = () => ({ ...wanted })
    win.setContentBounds = (next) => {
      if (next.x !== start.x || next.y !== start.y || next.width > fixed.width || next.height > fixed.height)
        throw Error('The fixed-surface experiment only supports a free southeast gesture')
      wanted = { ...next }
      if (!draining) draining = Promise.resolve().then(async () => {
        while (!equal(presented, wanted)) await paintAndClip(wanted)
      }).catch(error => { fault = String(error) }).finally(() => { draining = undefined })
    }
    globalThis.__miniFixedSurface = {
      async snapshot() {
        await draining
        if (fault) throw Error(fault)
        return { outer: nativeBounds(), logical: presented, moves, hwnd: win.getNativeWindowHandle().readBigUInt64LE().toString() }
      },
      async restore() {
        await draining
        try { await restoreWindow(wanted) }
        finally { delete globalThis.__miniFixedSurface }
      },
    }
    return globalThis.__miniFixedSurface.snapshot()
  }, miniResizeShape.toString())
}

module.exports = {
  attachFixedMiniSurface,
  fixedMiniSnapshot: app => app.evaluate(() => globalThis.__miniFixedSurface.snapshot()),
  restoreFixedMiniSurface: app => app.evaluate(() => globalThis.__miniFixedSurface?.restore()),
}
