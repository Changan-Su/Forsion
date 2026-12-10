// Test-only Windows handoff cover. Original main-process IPC handlers still
// decide geometry and paint; an owned, inert window briefly covers the transfer.
const { miniResizeShape } = require('../../electron/miniResizeShape.ts')

async function attachCoverProof(app, radius) {
  return app.evaluate(async ({ BrowserWindow, ipcMain }, { radius, shapeSource }) => {
    if (process.platform !== 'win32' || globalThis.__miniCoverProof) throw Error('Expected one Windows cover proof')
    const helpers = BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().includes('window=mini'))
    if (helpers.length !== 1) throw Error('Expected one owned Mini')
    const owner = helpers[0], contents = owner.webContents
    const start = owner.getContentBounds()
    const shape = new Function('return (' + shapeSource + ')')()
    const nativeId = w => w.getNativeWindowHandle().readBigUInt64LE().toString()
    const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
    const throttled = contents.getBackgroundThrottling()
    const timing = []
    const mark = step => timing.push({ step, at: Date.now() })
    const paint = c => Promise.race([
      c.executeJavaScript('new Promise(f=>requestAnimationFrame(()=>requestAnimationFrame(f)))'),
      pause(85),
    ])
    const resizeChannel = 'window:miniResize', paintedChannel = 'window:miniFreeResizePainted'
    const [resize] = ipcMain.listeners(resizeChannel), [painted] = ipcMain.listeners(paintedChannel)
    if (!resize || !painted || ipcMain.listenerCount(resizeChannel) !== 1 || ipcMain.listenerCount(paintedChannel) !== 1)
      throw Error('Expected the existing Mini resize handlers')
    const send = contents.send.bind(contents)
    const windows = new Set(), layouts = new Map(), reports = [], errors = []
    let active = true, opening, releasing, lastPaint, queuedRelease, resetSeen = false
    let primeAck = false, primePending = false, openingQueue
    const error = reason => errors.push(String(reason))

    async function makeCover(label, rect, capture) {
      const image = await contents.capturePage(capture)
      if (!active || owner.isDestroyed()) throw Error('Cover owner closed')
      if (image.isEmpty()) throw Error('Empty Mini capture')
      const w = new BrowserWindow({
        ...rect, parent: owner, frame: false, transparent: true, show: false,
        focusable: false, skipTaskbar: true, resizable: false, hasShadow: false,
        alwaysOnTop: owner.isAlwaysOnTop(), backgroundColor: '#00000000',
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
      })
      windows.add(w)
      w.setIgnoreMouseEvents(true)
      w.setContentBounds(rect)
      w.setShape(shape(rect.width, rect.height, radius))
      const tint = label === 'prime' ? '#00ff9a' : '#009aff'
      const html = '<meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; img-src data:; style-src &#39;unsafe-inline&#39;">' +
        '<style>html,body{margin:0;overflow:hidden;background:transparent}img{display:block;width:100vw;height:100vh}' +
        'b{position:fixed;left:14px;top:72px;width:7px;height:7px;background:' + tint + '}</style>' +
        '<img src="' + image.toDataURL() + '"><b></b>'
      await w.loadURL('data:text/html;base64,' + Buffer.from(html).toString('base64'))
      await w.webContents.executeJavaScript('document.images[0].decode()')
      const report = { label, hwnd: nativeId(w), bounds: w.getContentBounds() }
      reports.push(report)
      return { w, report }
    }

    async function show(cover) {
      if (!active || cover.w.isDestroyed()) throw Error('Cover was disposed before show')
      const focused = BrowserWindow.getFocusedWindow()
      cover.w.showInactive()
      cover.report.shown = true
      await paint(cover.w.webContents)
      cover.report.preservedFocus = focused === BrowserWindow.getFocusedWindow()
      await pause(32) // Allow presentation; the independent DWM sampler still has to see the cover.
    }
    function remove(cover) {
      if (!cover || cover.w.isDestroyed()) return
      windows.delete(cover.w)
      cover.report.removed = true
      cover.w.destroy()
    }
    opening = await makeCover('prime', start, { x: 0, y: 0, width: start.width, height: start.height })
    contents.send = (channel, ...args) => {
      if (channel === 'window:miniFreeResizeLayout') {
        const layout = args[0]
        if (layout.rect) layouts.set(layout.id, layout.rect)
        else resetSeen = true
      }
      send(channel, ...args)
    }

    function onPaint(event, id) {
      const rect = event.sender === contents && layouts.get(id)
      if (!rect) return painted(event, id)
      layouts.delete(id)
      if (!primeAck) {
        mark('prime-ack')
        primeAck = true
        painted(event, id)
      } else if (opening && !primePending) {
        primePending = true
        mark('envelope-ack')
        // The backing viewport has changed and the renderer has painted within
        // it. Keep the old, complete visible frame for the short DWM handoff.
        void pause(48).then(() => {
          remove(opening); opening = undefined
          if (active) { lastPaint = rect; painted(event, id) }
        })
      } else {
        lastPaint = rect
        painted(event, id)
      }
    }

    async function release(event, args) {
      try {
        mark('release-input')
        await pause(60)
        if (!lastPaint) throw Error('No painted Mini layout at release')
        const native = owner.getContentBounds(), rect = lastPaint
        releasing = await makeCover('release', { ...rect, x: native.x + rect.x, y: native.y + rect.y }, rect)
        await show(releasing)
      } catch (reason) { error(reason) }
      if (!active) return
      mark('compact-request')
      resize(event, ...args)
      try {
        const end = Date.now() + 220
        while (!resetSeen && Date.now() < end) await pause(10)
        if (!resetSeen) throw Error('Missing compact layout reset')
        await paint(contents)
        if (releasing) releasing.report.compactRenderer = await contents.executeJavaScript('!document.querySelector(".mini-card-shell").style.width')
        await pause(45)
      } catch (reason) { error(reason) }
      remove(releasing)
      mark('cover-removed')
    }
    function onResize(event, ...args) {
      if (event.sender !== contents) return resize(event, ...args)
      if (openingQueue) { openingQueue.push([event, args]); return }
      if (args[1] === true && opening && !opening.report.shown) {
        openingQueue = [[event, args]]
        mark('press-input')
        // A temporary top window can occlude its owner before Chromium
        // presents the new viewport. Keep frame callbacks running.
        contents.setBackgroundThrottling(false)
        // Prepare the already-painted cover before starting the production
        // controller's bounded prime-paint clock.
        void show(opening).catch(error).then(() => {
          const buffered = openingQueue
          openingQueue = undefined
          mark('prime-cover-shown')
          if (active) for (const [own, request] of buffered) onResize(own, ...request)
        })
        return
      }
      if (args[0] !== null || !primeAck) return resize(event, ...args)
      if (!queuedRelease) {
        queuedRelease = true
        void release(event, args)
      }
    }
    ipcMain.removeListener(resizeChannel, resize).on(resizeChannel, onResize)
    ipcMain.removeListener(paintedChannel, painted).on(paintedChannel, onPaint)
    globalThis.__miniCoverProof = {
      snapshot: () => ({ owner: nativeId(owner), reports, errors, timing, resetSeen, queuedRelease }),
      restore: () => {
        active = false
        ipcMain.removeListener(resizeChannel, onResize).on(resizeChannel, resize)
        ipcMain.removeListener(paintedChannel, onPaint).on(paintedChannel, painted)
        contents.send = send
        if (!contents.isDestroyed()) contents.setBackgroundThrottling(throttled)
        for (const w of windows) if (!w.isDestroyed()) w.destroy()
        delete globalThis.__miniCoverProof
      },
    }
    return { start, owner: nativeId(owner) }
  }, { radius, shapeSource: miniResizeShape.toString() })
}
const readCoverProof = app => app.evaluate(() => globalThis.__miniCoverProof?.snapshot())
const restoreCoverProof = app => app.evaluate(() => globalThis.__miniCoverProof?.restore())
module.exports = { attachCoverProof, readCoverProof, restoreCoverProof }
