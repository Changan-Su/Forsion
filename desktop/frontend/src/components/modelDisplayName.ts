/**
 * 模型在选择器里叫什么(12-18 模型选择器统一,方案 A):名字规则只有这一份,药丸 / ModelSelect / 资料页 / /model 菜单 / 子会话芯片都走它。
 * 云端模型的 ID 是托管路由 `pr-` + 32 位以上哈希,任何列表都不画 ID;ID 只在设置 › 模型 › 模型详情里出现(带复制按钮),
 * 以及用户自己填的自定义 ID。搜索照样匹配 ID(排查问题时粘贴完整 ID 能搜到),只是不显示。
 */
import { registerMessages } from '../i18n'
import type { ModelInfo, ModelsResponse } from '../types'
import { formatModelMultiplier } from './ModelMetadata'

registerMessages({
  'pill.unnamedModel': { zh: '未命名模型 {n}', en: 'Unnamed model {n}' },
  'model.retired': { zh: '已下架的模型', en: 'Retired model' },
  'model.unknown': { zh: '未知模型', en: 'Unknown model' },
  'model.retiredHint': { zh: '这个模型已经下架，请重新选一个。', en: 'This model has been retired. Please pick another one.' },
  'model.loading': { zh: '正在读取模型…', en: 'Loading models…' },
  'model.loadFailed': { zh: '模型列表没读到，当前的选择保持不变。', en: "Couldn't load the model list. Your current choice is kept." },
  'model.cloudFailed': { zh: '云端模型没读到，当前的选择保持不变。', en: "Couldn't load cloud models. Your current choice is kept." },
})

/**
 * 模型目录现在是什么状态(读失败 ≠ 空,12-18 评审遗留):
 *  · loading:还没到;
 *  · failed:整份没读到(引擎连不上 / 请求失败);
 *  · cloudError:读到了,但云端那份没拉到(引擎回 forsion.status = 'error'),直连的可能照样在;
 *  · ready:读到了(云端可以是空的 —— 后台真没配)。
 * 只有 ready 时「目录里查不到的 `pr-` 哈希」才能叫「已下架」;其他三种只能说「未知」。
 */
export type CatalogStatus = 'loading' | 'failed' | 'cloudError' | 'ready'

/** 从一份目录响应判状态。`failed`:调用方知道这次请求失败了(响应是 null 时用来区分「还没到」和「没读到」)。
 *  老引擎不带 forsion 字段 → 按读到了算(沿用旧行为)。 */
export function catalogStatusOf(resp: Pick<ModelsResponse, 'forsion'> | null | undefined, failed?: boolean): CatalogStatus {
  if (!resp) return failed ? 'failed' : 'loading'
  return resp.forsion?.status === 'error' ? 'cloudError' : 'ready'
}

/** 没给状态的调用方(只拿到一个模型数组)按旧规则推:有模型 = 读到了,空 = 还没到。 */
const statusFromList = (catalog: readonly unknown[] | null | undefined): CatalogStatus => catalog?.length ? 'ready' : 'loading'

/** 能起名的最小字段集(ModelInfo / 药丸选项 / 目录行都满足)。 */
export interface NameableModel { id: string; name?: string | null; source?: ModelInfo['source']; provider?: string; description?: string }

const OPAQUE_ID = /^pr-[a-f0-9]{32,}$/i
/** 云端托管路由的不透明 ID(`pr-` + 哈希):给人看没有意义。 */
export function isOpaqueModelId(id: string | null | undefined): boolean {
  return !!id && OPAQUE_ID.test(id.trim())
}

// The catalog can substitute an opaque hosted route for a missing name.
// Direct models may legitimately use their public model code as their name.
export function publicModelName(m: NameableModel): string {
  const name = m.name?.trim() || ''
  if (m.source === 'direct' && (!name || name === m.id) && m.provider && m.id.startsWith(m.provider + '/')) {
    return m.id.slice(m.provider.length + 1)
  }
  if (m.source === 'forsion' && isOpaqueModelId(name)) return ''
  return name
}

/** 列表行的说明 / 悬停提示:云端模型不给(说明原来是「服务商 · ID」);直连的「服务商 · ID」只留服务商,和分组标题同名时也省掉。 */
export function pickerDescription(m: NameableModel, group: string): string | undefined {
  if (m.source === 'forsion') return undefined
  if (m.provider && (!m.description || m.description === `${m.provider} · ${m.id}`)) {
    return m.provider === group ? undefined : m.provider
  }
  return m.description
}

type Translate = (key: string, vars?: Record<string, string | number>) => string

/** 起名函数:没名字的云端模型按**筛选前的目录顺序**编「未命名模型 n」(搜索后编号不变);目录外的按出现顺序往后排。 */
export function modelNamer(catalog: readonly NameableModel[], t: Translate): (m: NameableModel) => string {
  let unnamed: Map<string, number> | undefined
  return (m) => {
    const name = publicModelName(m)
    if (name) return name
    if (!unnamed) {
      unnamed = new Map()
      for (const option of catalog) if (!publicModelName(option) && !unnamed.has(option.id)) unnamed.set(option.id, unnamed.size + 1)
    }
    if (!unnamed.has(m.id)) unnamed.set(m.id, unnamed.size + 1)
    return t('pill.unnamedModel', { n: unnamed.get(m.id)! })
  }
}

/** 一个模型 ID 在目录里查不到时给人看的名字:`pr-` 哈希在目录读到了(ready)时 = 已下架,没读到 / 云端没拉到时 = 未知;
 *  其他(直连 / 自定义 ID)原样。 */
export function missingModelName(id: string, t: Translate, status: CatalogStatus = 'ready'): string {
  if (!isOpaqueModelId(id)) return id
  return t(status === 'ready' ? 'model.retired' : 'model.unknown')
}

/** 目录里查不到的这个值算不算「已下架」:只有 `pr-` 哈希、且目录确实读到了才算。 */
export function isRetiredModelId(id: string, catalog: readonly NameableModel[] | null | undefined, status: CatalogStatus = statusFromList(catalog)): boolean {
  return !!id && status === 'ready' && isOpaqueModelId(id) && !catalog?.some((x) => x.id === id)
}

/** 按 ID 起名:目录里有就走 modelNamer 规则,查不到走 missingModelName。
 *  目录还没到 / 没读到 / 云端没拉到时查不到不等于下架:`pr-` 哈希写「未知模型」,不报「已下架」(读失败 ≠ 空)。
 *  `status` 不给时按旧规则推(有模型 = 读到了)。 */
export function modelNameById(id: string, catalog: readonly NameableModel[] | null | undefined, t: Translate, namer = modelNamer(catalog || [], t), status: CatalogStatus = statusFromList(catalog)): string {
  if (!id) return ''
  const m = catalog?.find((x) => x.id === id)
  if (m) return namer(m)
  return missingModelName(id, t, status)
}

/** `/model` 斜杠菜单一行的说明:「来源 · 分组」(和列表里的分组标题同一套叫法),不写 ID。 */
export function modelSourceLine(m: Pick<ModelInfo, 'source' | 'provider' | 'groupName'>, t: Translate): string {
  const source = t(m.source === 'forsion' ? 'model.group.forsion' : 'model.group.direct')
  const group = (m.source === 'forsion' ? m.groupName : m.provider)?.trim()
  return group ? `${source} · ${group}` : source
}

/** `/model` 斜杠菜单的行:名字(当前的前面加 ●)、说明「来源 · 分组」、倍率(靠右)。搜索照样匹配 ID,只是不显示。 */
export function modelSlashRows(models: readonly ModelInfo[], filter: string, currentId: string | null | undefined, t: Translate, opts: { hidden?: readonly string[]; limit?: number } = {}): Array<{ id: string; cmd: string; desc: string; badge?: string }> {
  const nameOf = modelNamer(models, t)
  const q = filter.trim().toLowerCase()
  // 「模型选择」偏好里隐藏的不列(当前那个照列);粘贴完整 ID 仍能搜到
  const hidden = new Set(opts.hidden || [])
  return models
    .filter((m) => !hidden.has(m.id) || m.id === currentId || m.id.toLowerCase() === q)
    .filter((m) => !q || m.id.toLowerCase().includes(q) || nameOf(m).toLowerCase().includes(q) || (m.name || '').toLowerCase().includes(q))
    .slice(0, opts.limit ?? 12)
    .map((m) => {
      const multiplier = m.source === 'forsion' ? formatModelMultiplier(m.multiplier) : undefined
      return { id: m.id, cmd: m.id === currentId ? `● ${nameOf(m)}` : nameOf(m), desc: modelSourceLine(m, t), ...(multiplier ? { badge: multiplier } : {}) }
    })
}
