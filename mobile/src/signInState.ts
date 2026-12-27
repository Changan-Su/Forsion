/** 登录半屏在不在屏上。单独一个文件:外壳要据此收起原生顶栏和底栏(它们画在网页上面),不该为此把 Extend 的随包代码拉进来。 */
let open = false
const listeners = new Set<() => void>()

export const isSignInOpen = (): boolean => open
export function setSignInOpen(next: boolean): void {
  if (open === next) return
  open = next
  for (const l of listeners) l()
}
export function subscribeSignInOpen(cb: () => void): () => void {
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}
