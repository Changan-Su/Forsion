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

  // Prepare a menu-sized surface clipped to one corner pixel. Its contents
  // cannot receive input, affect document geometry or survive the first paint.
  const host = document.createElement('div')
  host.setAttribute('aria-hidden', 'true')
  host.style.cssText = 'position:fixed;bottom:1px;right:1px;width:1px;height:1px;overflow:hidden;pointer-events:none;opacity:.01;isolation:isolate;z-index:2147483646'
  const layer = host.appendChild(document.createElement('div'))
  layer.className = 'lcl-droplet'
  // In development engine.css may arrive after these frames.
  layer.style.cssText = 'position:absolute;left:-135px;top:-222px;width:272px;height:448px;will-change:filter,transform;transform:translateZ(0);filter:url(#lcl-droplet-goo) var(--droplet-shadow,drop-shadow(0 1px 1.5px rgb(0 0 0 / .03)) drop-shadow(0 6px 12px rgb(0 0 0 / .06)))'
  for (const [x, y, w, h] of [[26, 56, 120, 125], [29, 120, 215, 275], [41, 190, 160, 205]]) {
    const blob = layer.appendChild(document.createElement('i'))
    blob.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;border-radius:28px;background:var(--bg-card,#fbf8f5);will-change:transform,clip-path;transform:scale(.98);clip-path:inset(1px round 17px)`
  }
  // Ribbon labels use a fading mask on text, a separate raster path from the droplet.
  const label = host.appendChild(document.createElement('span'))
  label.textContent = 'M'
  label.style.cssText = 'position:absolute;left:-4px;top:-7px;width:80px;font:13px sans-serif;mask-image:linear-gradient(to right,rgb(0 0 0 / .5) calc(100% - 12px),transparent)'
  document.body.appendChild(host)
  const remove = () => host.remove()
  const timer = setTimeout(remove, 1000)
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); remove() }))
})(/* droplet-filter */)
