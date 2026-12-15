// Run during the main window's first paint, before the app modules start.
// A hidden/offscreen layer is culled by Chromium and does not exercise the filter.
(function (filter) {
  const bridge = window.tangu
  if (bridge?.platform !== 'win32' || new URLSearchParams(location.search).has('window')) return
  const startup = bridge.startupAppearance
  if (!startup || startup.softwareRendering || startup.prefersReducedMotion ||
      matchMedia('(prefers-reduced-motion: reduce)').matches || document.getElementById('lcl-droplet-goo')) return
  try {
    const motion = window.localStorage?.getItem('forsion_motion_theme')
    if (motion === 'glide' || motion === 'stretch' || window.localStorage?.getItem('forsion_motion_fade') === '1') return
  } catch { return } // Optional work only; the regular first-use path still works.

  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('aria-hidden', 'true')
  svg.style.cssText = 'position:absolute;width:0;height:0'
  svg.innerHTML = filter
  document.body.appendChild(svg)

  // A 1px clip skips much of the real surface's GPU work. Keep the full
  // rounded menu and shadows at one alpha step, outside live menu hit testing.
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.inert = true
  host.dataset.motionPrimer = ''
  host.style.cssText = 'position:fixed;bottom:1px;right:1px;width:272px;height:448px;overflow:hidden;pointer-events:none;opacity:.004;isolation:isolate;z-index:2147483646'
  const layer = host.appendChild(document.createElement('div'))
  // In development engine.css may arrive after these frames.
  layer.style.cssText = 'position:absolute;inset:0;will-change:filter,transform;transform:translateZ(0);filter:url(#lcl-droplet-goo) var(--droplet-shadow,drop-shadow(0 1px 1.5px rgb(0 0 0 / .03)) drop-shadow(0 6px 12px rgb(0 0 0 / .06)))'
  for (const [x, y, w, h] of [[26, 56, 120, 125], [29, 120, 215, 275], [41, 190, 160, 205]]) {
    const blob = layer.appendChild(document.createElement('i'))
    blob.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;border-radius:28px;background:var(--bg-card,#fbf8f5);will-change:transform,clip-path;transform:scale(.98);clip-path:inset(1px round 17px)`
  }
  // Ribbon labels use a fading mask on text, a separate raster path from the droplet.
  const label = host.appendChild(document.createElement('span'))
  label.textContent = 'M'
  label.style.cssText = 'position:absolute;left:-4px;top:-7px;width:80px;font:13px sans-serif;mask-image:linear-gradient(to right,rgb(0 0 0 / .5) calc(100% - 12px),transparent)'
  document.body.appendChild(host)
  // Electron runs animation frames before its initially hidden window actually
  // presents anything. Do not count those frames or gate window.show() on this.
  const animations = []
  const remove = () => {
    clearTimeout(timer)
    host.remove()
    for (const animation of animations) animation.cancel()
  }
  const timer = setTimeout(remove, 10000)
  function afterShow() {
    if (host.isConnected) requestAnimationFrame(() => requestAnimationFrame(remove))
  }
  try {
    if (startup.whenShown) startup.whenShown().then(afterShow, remove)
    else afterShow()
    for (const blob of layer.children) {
      if (!blob.animate) continue
      animations.push(blob.animate([
        { transform: 'translate3d(0,0,0) scale(.98)', clipPath: 'inset(1px round 17px)' },
        { transform: 'translate3d(1.5px,2px,0) scale(1)', clipPath: 'inset(0 round 17px)' },
      ], { duration: 370, fill: 'both', easing: 'ease-out' }))
    }
  } catch { remove() }
})(/* droplet-filter */)
