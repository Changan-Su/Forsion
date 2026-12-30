/** 这份 Forsion 不参加按账号的同步(主进程 hostRole.ts 判的,现在只有组织的 Unit)。真正的关口在主进程和引擎;
 *  界面看它只为了不摆出点了没用的同步入口。老宿主、网页、手机没有这个字段 = 照常。 */
export const accountSyncDisabled = (): boolean => typeof window !== 'undefined' && window.tangu?.accountSync === false
