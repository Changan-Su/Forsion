// Dockview "always" mounts each panel outside .dv-groupview. LCL mirrors the
// native panel.group.id, location and visibility on its render overlay.
module.exports = function separateProfileGroups(roster) {
  const left = roster.closest('.dv-render-overlay[data-lcl-visible="true"][data-lcl-loc="left"]')
  const main = document.querySelector('.dv-render-overlay[data-lcl-visible="true"][data-lcl-loc="main"] [data-agents-space]')?.closest('.dv-render-overlay')
  return !!left?.dataset.lclGroup && !!main?.dataset.lclGroup && left.dataset.lclGroup !== main.dataset.lclGroup
}
