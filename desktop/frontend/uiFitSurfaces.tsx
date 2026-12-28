import { useLayoutEffect, useRef, useState } from 'react'
import { followAnchor, OverlayAt, useEdgeNudge } from '@lcl/engine/menuAnchor'
import '@lcl/engine/engine.css'
import '@lcl/engine/singleColumn.css'
import { SettingsPanel, SettingsRow } from './src/components/SettingsPrimitives'
import { MotionThemeGrid } from './src/components/MotionThemeSection'
import { MobileSheet } from './src/components/MobileSheet'

function Menu({ anchored, onPick }: { anchored: boolean; onPick(): void }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (ref.current) return followAnchor(ref.current, document.querySelector('#anchor')!)
  }, [])
  const items = Array.from({ length: 16 }, (_, i) => <button key={i} onClick={onPick}>Option {i}</button>)
  const cls = 'ctx-menu ctx-menu-scroll'
  return anchored ? <div className={cls} ref={ref} style={{ width: 500 }}>{items}</div>
    : <OverlayAt className="ctx-menu" x={780} y={460}>{items}</OverlayAt>
}

function EdgeMenu({ onPick }: { onPick(): void }) {
  const edge = useEdgeNudge(true)
  return <div className="ctx-menu ctx-menu-scroll" ref={edge.ref} style={{ position: 'absolute', ...edge.style }}>
    {Array.from({ length: 16 }, (_, i) => <button key={i} onClick={onPick}>Option {i}</button>)}
  </div>
}

export function Surfaces() {
  const [open, setOpen] = useState('')
  const close = () => setOpen('')
  const id = 'w'.repeat(64)
  return <>
    <div id="pane" className="wb-view" style={{ width: 320, height: 600 }}>
      <div>
        <SettingsPanel title="Appearance" className="settings-motion-theme">
          <MotionThemeGrid previewOnly />
          <SettingsRow label="Project" description={id} anchor="fit" fit="wrap" control={
            <div className="settings-inline-actions">
              <button className="btn">Open project preferences</button>
              <button className="btn">Restore defaults</button>
            </div>} />
        </SettingsPanel>
      </div>
    </div>
    <div style={{ position: 'fixed', right: 10, top: 100 }}>
      <button id="edge" onClick={() => setOpen('edge')}>Edge</button>
      {open === 'edge' && <EdgeMenu onPick={close} />}
      <button id="sheet" onClick={() => setOpen('sheet')}>Sheet</button>
      <button id="point" onClick={() => setOpen('point')}>Point</button>
      <button id="anchor" onClick={() => setOpen('anchor')}>Anchor</button>
    </div>
    {open === 'sheet' && <MobileSheet title="Choose a project" onClose={close} footer={<button className="us-btn" onClick={close}>Done</button>}>
      {Array.from({ length: 16 }, (_, i) => <button className="mb-sheet-row us-row" key={i}>
        <span className="us-row-main">Project {i}<span className="us-row-sub">{id}</span></span>
      </button>)}
      <input aria-label="Filter" />
    </MobileSheet>}
    {(open === 'point' || open === 'anchor') && <Menu anchored={open === 'anchor'} onPick={close} />}
  </>
}
