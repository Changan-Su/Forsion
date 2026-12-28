// Shared with the desktop first-paint path. Keep the live and startup SVG identical.
export const FILTER_ID = 'lcl-droplet-goo'
export const dropletFilter = `<filter id="${FILTER_ID}" x="-20%" y="-20%" width="140%" height="140%" color-interpolation-filters="sRGB">`
  + '<feGaussianBlur in="SourceGraphic" stdDeviation="7" result="b"/>'
  + '<feColorMatrix in="b" mode="matrix" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9"/></filter>'
