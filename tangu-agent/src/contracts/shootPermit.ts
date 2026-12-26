/**
 * 开拍凭证的格式。桌面主进程签(desktop/electron/shootPermit.ts),它拉起的引擎验(services/shootPermit.ts):
 * 在这样的引擎上,只有本机令牌开不了拍。
 * 钥匙每次拉起引擎换一把,只经主进程到引擎的 stdin 交(core/hostChannel.ts),不进环境变量、命令行参数和 HTTP。
 *   press = 用户在这台电脑的界面上按了按钮。绑单子、版本和报价,放请求体的 permit。
 *   relay = 登录同一账号的别的设备经 unitWeb 来的。unitWeb 只看路径,所以只绑单子,放请求头。
 *           它只说明是哪个账号来的,不说明有人按过;从另一台电脑的 Forsion 来时,那边的中转口先核过有人按(desktop/electron/unitRelay.ts)。
 * 每张只用一次,SHOOT_PERMIT_MS 后过期。写法:`<过期时间>.<16 字节编号 hex>.<shootPermitText 的 HMAC-SHA256 hex>`。
 */
export type ShootClaim = { kind: 'press'; id: string; rev: number; quoteId: string | null } | { kind: 'relay'; id: string };
export const SHOOT_PERMIT_HEADER = 'x-forsion-shoot-permit';
export const SHOOT_PERMIT_MS = 60_000;
export const shootPermitText = (c: ShootClaim, exp: number, nonce: string): string =>
  JSON.stringify(c.kind === 'press' ? ['press', c.id, c.rev, c.quoteId, exp, nonce] : ['relay', c.id, exp, nonce]);
