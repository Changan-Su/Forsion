import { Fragment, useId, type CSSProperties } from 'react'
import type { UIBlock } from '../../../../tangu-agent/src/contracts/intelligentUi'
import type { UILayersColumn, UILayersLayer } from '../../../../tangu-agent/src/contracts/intelligentUiLayers'

/** 原生分层结构图(layers 块,#1423 第二步):与 HTML 卡 <fs-layers>(sketchFigures.js 的 Layers)同一份 JSON、同一套观感 ——
 *  层次只靠底色台阶(栏 → 框 → strong),不描边、不画虚线,没有按钮和动画。栏数不量宽度:.intelligent-ui 是 inline-size 容器
 *  (最宽 700),按 Layers.colsFor 的结论最多两栏,由 IntelligentUi.css 的 container query 在内容宽 ≥ 532 时排两栏。
 *  文字一律 React 文本节点;字段在 validator 里已核过(tone 只剩 strong / warn)。 */

/** 并排框之间的缝(px),与 .iui-ly-row 的 gap 一致。 */
const ROW_GAP = 6

/** 连线落点同 sketchFigures.js 的 lyLink:下一层是 row 就落到它每个框的中心(扇入;row→row 个数不同时按下一层),
 *  否则从上一层每个框的中心落下。按框的真实中心算(扣掉缝),别用 (j+.5)/k 落进缝里。 */
export function layerLinkLefts(prev: UILayersLayer, next: UILayersLayer): string[] {
  const k = 'row' in next ? next.row.length : 'row' in prev ? prev.row.length : 1
  return Array.from({ length: k }, (_, j) => `calc(${((j + 0.5) / k) * 100}% + ${(ROW_GAP * (2 * j - k + 1)) / (2 * k)}px)`)
}

function Layer({ layer }: { layer: UILayersLayer }): React.JSX.Element {
  if ('row' in layer) {
    return <div className="iui-ly-row" style={{ '--iui-ly-k': layer.row.length } as CSSProperties}>
      {layer.row.map((b, i) => <div key={i} className="iui-ly-box" data-tone={b.tone}><span className="iui-ly-label">{b.label}</span></div>)}
    </div>
  }
  return <div className="iui-ly-box" data-tone={layer.tone}>
    <span className="iui-ly-label">{layer.label}</span>
    {!!layer.items?.length && <div className="iui-ly-items">{layer.items.map((x, i) => typeof x === 'string'
      ? <span key={i} className="iui-ly-item">{x}</span>
      : <span key={i} className="iui-ly-item" data-tone={x.tone}>{x.label}</span>)}</div>}
    {layer.detail && <span className="iui-ly-detail">{layer.detail}</span>}
  </div>
}

function Column({ column }: { column: UILayersColumn }): React.JSX.Element {
  return <section className="iui-ly-col">
    <div className="iui-ly-head"><span>{column.label}</span>{column.badge && <span className="iui-ly-badge">{column.badge}</span>}</div>
    <div className="iui-ly-stack">{column.layers.map((layer, i) => <Fragment key={i}>
      {i > 0 && <div className="iui-ly-link" aria-hidden="true">{layerLinkLefts(column.layers[i - 1], layer).map((left, j) => <i key={j} style={{ left }} />)}</div>}
      <Layer layer={layer} />
    </Fragment>)}</div>
    {!!column.notes?.length && <ul className="iui-ly-notes">{column.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
  </section>
}

/** 整张图是一个 figure:块的 title 就是图的标题(OWN_TITLE,不再由外层另画 h4),caption 是图注。 */
export function NativeLayers({ block }: { block: Extract<UIBlock, { kind: 'layers' }> }): React.JSX.Element {
  const titleId = useId()
  return <figure className="iui-layers" aria-labelledby={block.title ? titleId : undefined}>
    {block.title && <h4 id={titleId} className="iui-ly-title">{block.title}</h4>}
    <div className="iui-ly-cols" data-columns={block.columns.length}>
      {block.columns.map((c, i) => <Column key={i} column={c} />)}
    </div>
    {block.caption && <figcaption className="iui-ly-caption">{block.caption}</figcaption>}
  </figure>
}
