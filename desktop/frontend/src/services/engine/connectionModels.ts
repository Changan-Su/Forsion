/**
 * 按一份**显式连接**读引擎的模型目录(GET /agent/models,与 backendService.listModels 同一条接口、同一个 app_id)。
 *
 * 只给 Unit 公开入口的宿主垫片(web/src/unitShim.ts)填访客引擎的缺省模型用:垫片自己就是本端连接配置的来源 ——
 * store 里的 cfg 由它的 initialConfig / getConfig 灌进去 —— 所以按它手上那份发,不读 homeTarget()(那时引擎宿主未必已装,
 * 读到的也只是垫片刚交出去的值)。不经 backendService:那个模块的依赖链会牵出整套界面,垫片取它就把界面提前求值了。
 */
import type { ModelsResponse } from '../../types'
import { connectionTarget, engineFetch, type EngineConnection } from './targets'

/** 同 agentRunService 的 AGENT_APP_ID(那个模块同样太重,不引)。不带 app_id 的目录与 run 的记账 app 对不上。 */
const AGENT_APP_ID = 'tangu'

export async function listModelsVia(conn: EngineConnection): Promise<ModelsResponse> {
  const r = await engineFetch(connectionTarget(conn), `/agent/models?app_id=${AGENT_APP_ID}`)
  if (!r.ok) throw new Error(`Models HTTP ${r.status}`)
  return (await r.json()) as ModelsResponse
}
