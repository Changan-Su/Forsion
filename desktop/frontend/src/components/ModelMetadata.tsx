import type { ModelInfo } from '../types'
import { visibleModelTags } from '../services/accountQuota'
import './modelCatalog.css'

export function formatModelMultiplier(value: ModelInfo['multiplier']): string | undefined {
  return value != null && Number.isFinite(value) && value >= 0 ? `${value.toFixed(2)}x` : undefined
}

export function ModelMetadata({ model }: { model: Pick<ModelInfo, 'source' | 'tags' | 'multiplier'> }) {
  if (model.source !== 'forsion') return null
  // 服务端给旧版补的「限时 Trial」标签(kind: 'trial')不显示:新版在名字下面一行标限时开放
  const multiplier = formatModelMultiplier(model.multiplier)
  const tags = visibleModelTags(model.tags)
  return <>
    {!!tags.length && <span className="model-tags">{tags.map((tag, index) => <span key={index} className="model-tag" data-color={tag.color} title={tag.text}>{tag.text}</span>)}</span>}
    {multiplier && <span className="model-multiplier">{multiplier}</span>}
  </>
}
