/**
 * 设置套接字的 TOS(网络优先级提示)失败时不抛。桌面主进程和引擎共用:各自在入口最前面把它装到 net.Socket 上
 * (desktop/electron/socketTos.ts、tangu-agent/src/core/socketTos.ts)。
 *
 * 内置 fetch(undici)每发一个 HTTP/1.1 请求都调一次 socket.setTypeOfService,外面没有 try/catch。macOS 上对端
 * 刚断开时它同步抛 EINVAL,变成未捕获异常:桌面主进程弹出错误框、框不关就一直停着,引擎进程直接退出。
 * 拦住之后,这次请求按正常的连接错误 reject。复现:tangu-agent/scripts/socket-tos.repro.mjs。
 * 上游修复:nodejs/undici#5547,7.x 是 #6076(undici 7.30.2,Node 24.22.3)。Electron 从 43.8.13 / 44.11.4 / 45.3.3 起
 * 带上;桌面和引擎的最低运行时都到这之后,这三个文件可以删。
 *
 * 只认 setTypeOfService 的 EINVAL,参数错误和别的错误码照抛。不挂 uncaughtException:那会把别的错误一起吞掉。
 */
/** 桌面用的 @types/node 20 里没有这个方法,所以自己声明形状。 */
export interface TosSocket { setTypeOfService?: (tos: number) => unknown }

const GUARDED = Symbol.for('forsion.socketTosGuard')

/** 原地替换 proto 上的 setTypeOfService。返回是否装上;运行时没有这个方法(Node 22)或已经装过就是 false。 */
export function guardSocketTos(proto: TosSocket): boolean {
  const original = proto.setTypeOfService
  if (typeof original !== 'function' || GUARDED in original) return false
  const guarded = function (this: TosSocket, tos: number): unknown {
    try {
      return original.call(this, tos)
    } catch (err) {
      const e = err as { code?: unknown; syscall?: unknown } | null
      if (e?.code === 'EINVAL' && e.syscall === 'setTypeOfService') return this
      throw err
    }
  }
  proto.setTypeOfService = Object.assign(guarded, { [GUARDED]: true })
  return true
}
