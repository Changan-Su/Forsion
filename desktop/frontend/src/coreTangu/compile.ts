// Only compile a hint from an earlier, real load. Never run it or report
// failures until the normal loader has selected and verified the same code.
const compile = (code: string) => new Function('require', code)
let pending: { code: string; run: ReturnType<typeof compile> } | undefined

export function prepareTanguCode(code: string): void {
  try { pending = { code, run: compile(code) } } catch { pending = undefined }
}

export function compileTanguCode(code: string): ReturnType<typeof compile> {
  const hint = pending
  pending = undefined
  return hint?.code === code ? hint.run : compile(code)
}
