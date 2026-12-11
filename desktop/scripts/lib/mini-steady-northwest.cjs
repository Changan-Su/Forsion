// Test-only negative/positive control. Keep the real HWND stationary and let
// the packaged Mini move its rounded region and renderer within that surface.
const { miniResizeShape } = require('../../electron/miniResizeShape.ts')

async function reserveSteadyNorthwest(app, radius) {
  return app.evaluate(({ BrowserWindow, nativeImage, screen }, { shapeSource, radius }) => {
    if (process.platform !== 'win32' || globalThis.__steadyNorthwest)
      throw Error('Expected one uninstrumented Windows fixture')
    const windows = BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().includes('window=mini'))
    if (windows.length !== 1) throw Error('Expected one owned Mini fixture')
    const win = windows[0], contents = win.webContents
    const getNative = win.getContentBounds.bind(win), setNative = win.setContentBounds.bind(win)
    const setClip = win.setShape.bind(win), send = contents.send.bind(contents)
    const capturePage = contents.capturePage
    const start = getNative()
    const area = screen.getDisplayMatching(start).workArea
    const right = start.x + start.width, bottom = start.y + start.height
    const left = Math.max(area.x, right - 640), top = Math.max(area.y, bottom - 900)
    const envelope = { x: left, y: top, width: right - left, height: bottom - top }
    if (left >= start.x || top >= start.y) throw Error('Northwest fixture requires both backing offsets')
    const same = (a, b) => ['x', 'y', 'width', 'height'].every(key => a[key] === b[key])
    const within = r => r.x >= envelope.x && r.y >= envelope.y &&
      r.x + r.width <= right && r.y + r.height <= bottom
    const shape = new Function('return (' + shapeSource + ')')()
    const offset = (r, origin) => ({ ...r, x: r.x - origin.x, y: r.y - origin.y })
    let backingObserved = false
    let released
    let resetHeld = false
    let updates = 0

    setNative(envelope)
    if (!same(getNative(), envelope)) {
      setNative(start)
      throw Error('Required exact steady northwest Win32 backing')
    }
    const initial = offset(start, envelope)
    setClip(shape(start.width, start.height, radius).map(row => ({ ...row, x: row.x + initial.x, y: row.y + initial.y })))
    send('window:miniFreeResizeLayout', { id: -1, rect: initial, right: 0, bottom: 0 })

    // The real controller still requests the envelope, its logical paint IPCs
    // and a compact release. Translate only that final clip and retain its
    // already-painted layout. No physical bounds writes while under test.
    // A fixed viewport does not need a visual bridge between native bounds.
    contents.capturePage = async () => nativeImage.createEmpty()
    win.getContentBounds = () => released ?? (backingObserved ? getNative() : { ...start })
    win.setContentBounds = (rect) => {
      if (!backingObserved && same(rect, envelope)) {
        backingObserved = true
      } else {
        if (released || !within(rect)) throw Error('Unexpected compact release bounds')
        released = { ...rect }
      }
    }
    win.setShape = (rects) => {
      if (released) setClip(rects.map(row => ({ ...row, x: row.x + released.x - envelope.x, y: row.y + released.y - envelope.y })))
      else if (backingObserved) setClip(rects)
    }
    contents.send = (channel, ...args) => {
      if (channel === 'window:miniFreeResizeLayout') {
        if (args[0].rect === null) {
          resetHeld = true
          const {id}=args[0]
          return send(channel,{id,rect:offset(released??start,envelope),viewport:{width:envelope.width,height:envelope.height}})
        }
        updates++
      }
      send(channel, ...args)
    }
    globalThis.__steadyNorthwest = {
      snapshot: () => ({ start, requestedBacking: envelope, actualBacking: getNative(), backingObserved, released, resetHeld, updates }),
      restore: () => {
        win.getContentBounds = getNative
        win.setContentBounds = setNative
        win.setShape = setClip
        contents.send = send
        contents.capturePage = capturePage
        delete globalThis.__steadyNorthwest
        setNative(released ?? start)
        setClip([])
        send('window:miniFreeResizeLayout', { id: -2, rect: null })
      },
    }
    return globalThis.__steadyNorthwest.snapshot()
  }, { shapeSource: miniResizeShape.toString(), radius })
}

const readSteadyNorthwest = app => app.evaluate(() => globalThis.__steadyNorthwest?.snapshot())
const restoreSteadyNorthwest = app => app.evaluate(() => globalThis.__steadyNorthwest?.restore())
module.exports = { reserveSteadyNorthwest, readSteadyNorthwest, restoreSteadyNorthwest }
