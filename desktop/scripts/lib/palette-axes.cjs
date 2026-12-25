const postcss = require('postcss')

/** Parse every selector independently. A preview selector is not evidence of a host palette. */
function paletteAxes(css, skins) {
  const keys = { skin: new Set(), bg: new Set() }
  const blocks = new Set()
  postcss.parse(css).walkRules(rule => {
    for (const selector of rule.selectors) {
      // Additional attributes or classes still participate in the cascade. Count
      // every axis they touch, but only the canonical host can satisfy coverage.
      const axes = Array.from(selector.matchAll(/\[\s*data-(skin|bg)\b/g), m => m[1])
      if (!axes.length) continue
      const host = /^:root(\.dark)?\[data-(skin|bg)=['"]?([\w-]+)['"]?\]$/.exec(selector)
      for (const node of rule.nodes) {
        if (node.type !== 'decl' || !node.prop.startsWith('--')) continue
        for (const axis of axes) keys[axis].add(node.prop)
        if (host && node.prop === (host[2] === 'skin' ? '--accent' : '--bg')) {
          blocks.add([host[3], host[2], host[1] ? 'dark' : 'light'].join('/'))
        }
      }
    }
  })
  const missing = []
  for (const id of skins) for (const axis of ['skin', 'bg']) for (const mode of ['light', 'dark']) {
    const name = [id, axis, mode].join('/')
    if (!blocks.has(name)) missing.push(name)
  }
  const overlap = [...keys.skin].filter(k => keys.bg.has(k)).sort()
  return { keys, missing, overlap }
}

module.exports = { paletteAxes }
