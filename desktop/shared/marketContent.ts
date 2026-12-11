/**
 * 内容拓展(插件拓展第 3 期 C7)主进程 ↔ 渲染层的形状。实现:electron/marketContentIpc.ts。
 */
export type ContentFailCode = 'no-vault' | 'online-vault' | 'bad-folder' | 'not-content' | 'code' | 'two_bases' | 'not_content' | 'unverified' | 'invalid'
  | 'exists' | 'outside' | 'unreadable' | 'ledger-unreadable' | 'vault-changed' | 'addons-off'
export interface ContentProblemView { path: string; reason: string }
export type ContentInstallResult =
  | { ok: true; folder: string; files: number; bytes: number; version: string | null
      /** 每个文件(相对放进去的文件夹)多大:同步的单文件上限要按它数。 */
      sizes: Array<{ path: string; bytes: number }> }
  | { ok: false; code: ContentFailCode; problems?: ContentProblemView[]; more?: number }
export interface ContentItemState {
  /** 这台在这个智库里放过的每一份(另存的新版各算一份)。 */
  records: Array<{ folder: string; version: string | null; files: number; bytes: number
    /** 那个文件夹现在在不在(用户可能把它挪走 / 删了)。 */
    present: 'present' | 'absent' | 'unknown' }>
  /** 缺省(或自定义)的那个文件夹在不在。 */
  folder: 'present' | 'absent' | 'unknown'
  /** 「不管」过的那一版。 */
  dismissed: string | null
  /** 这个条目在这个智库里的记录坏了:当不知道(不放、不删)。 */
  unclear?: true
}
export interface ContentStateAnswer {
  /** 当前打开的本机智库;null = 没有(reason 说是没打开还是在线智库)。root = realpath(放 / 退时带回来核对);
   *  configured = 宿主记着的那个路径(对同步状态用)。 */
  vault: { name: string; root: string; configured: string } | null
  reason?: 'no-vault' | 'online-vault'
  /** 安装记录读得出(false = 不知道:不放、不删)。 */
  ledger: boolean
  items: Record<string, ContentItemState>
}
export interface ContentRemovePlan {
  vault: boolean
  reason?: 'no-vault' | 'online-vault' | 'vault-changed'
  /** 记录读不出:一个文件都不动。 */
  unknown?: boolean
  records: Array<{ folder: string; version: string | null; total: number; unchanged: number; modified: number; missing: number; extra: number }>
}
export interface ContentRemoveResult { vault: boolean; reason?: 'no-vault' | 'online-vault' | 'vault-changed'; unknown?: boolean; trashed: number; kept: number; folders: string[] }
