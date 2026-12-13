// Only complete V8 locations. Never send a raw stack, file path or function name across worlds.
export function pluginFrames(stack: string | undefined): string[] {
  const frames = new Set<string>()
  for (const line of stack?.split('\n') ?? []) {
    const hit = /^\s*at (?:.*? \()?((?:forsion-host\/|forsion-(?:agent-space|plugin)\/[\w%.-]+\/)\d+\/main\.js):\d+:\d+\)?$/.exec(line)
    if (hit) frames.add(hit[1])
  }
  return [...frames]
}

export function attributeCaller(active: ReadonlyMap<string, string>, mainFrames: () => string[],
  probe?: (preload: boolean, main: boolean) => void, stack = new Error().stack): string | null {
  const live = (url: string) => active.has(url)
  const local = pluginFrames(stack).filter(live)
  const remote = !local.length || probe ? mainFrames().filter(live) : []
  probe?.(local.length > 0, remote.length > 0)
  const urls = local.length ? local : remote
  return urls.length === 1 ? active.get(urls[0]) ?? null : null
}
