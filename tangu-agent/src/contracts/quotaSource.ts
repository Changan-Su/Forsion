/** 两个模型是不是花同一份额度:`codex/` 开头的共用一份 ChatGPT 订阅,其他直连来源按 `来源/` 前缀算一份;
 *  没有前缀的(Forsion 托管的模型)各算各的。引擎判停、桌面标「同一份额度」都用这一条。 */
export function quotaSource(modelId: string): string {
  const cut = modelId.indexOf('/');
  return cut > 0 ? modelId.slice(0, cut) : modelId;
}
export const isChatgptPlan = (modelId: string): boolean => quotaSource(modelId) === 'codex';
