export const NOTE_SWITCH_STAGES = [
  'switchStart',
  'routeRead',
  'editorConstructed',
  'bodyParsed',
  'firstPaint',
  'secondRead',
] as const

export type NoteSwitchStage = typeof NOTE_SWITCH_STAGES[number]

export type NoteSwitchTimingSnapshot = {
  path: string
  order: NoteSwitchStage[]
  stages: Record<NoteSwitchStage, number | null>
  segments: Record<Exclude<NoteSwitchStage, 'switchStart'>, number | null>
}

export type NoteSwitchTiming = {
  readonly now: Clock
  commit: () => void
  mark: (stage: NoteSwitchStage, observedAt?: number) => void
}

type Clock = () => number
type Sample = { path: string; marks: Map<NoteSwitchStage, number> }

const MAX_RECENT_SAMPLES = 8
const recentSamples: Sample[] = []

const rounded = (value: number): number => Math.round(value)

function snapshotOf({ path, marks }: Sample): NoteSwitchTimingSnapshot {
  // A concurrent read may finish between parsing and confirmation that the editor mounted.
  const order = [...marks.keys()].sort((a, b) => marks.get(a)! - marks.get(b)!)
  const start = marks.get('switchStart')
  const stages = Object.fromEntries(NOTE_SWITCH_STAGES.map((stage) => [
    stage,
    start != null && marks.has(stage) ? rounded(marks.get(stage)! - start) : null,
  ])) as Record<NoteSwitchStage, number | null>
  const segments = Object.fromEntries(NOTE_SWITCH_STAGES.slice(1).map(stage => [stage, null])) as NoteSwitchTimingSnapshot['segments']
  for (let i = 1; i < order.length; i++) {
    const stage = order[i]
    if (stage !== 'switchStart') segments[stage] = rounded(marks.get(stage)! - marks.get(order[i - 1])!)
  }
  return { path, order, stages, segments }
}

/** Only committed unified pages enter the renderer's local history. Nothing is sent externally. */
export function createNoteSwitchTiming(path: string, clock: Clock = () => performance.now()): NoteSwitchTiming {
  const sample: Sample = { path, marks: new Map() }
  let committed = false

  const timing: NoteSwitchTiming = {
    now: clock,
    commit: () => {
      if (committed) return
      committed = true
      try {
        recentSamples.push(sample)
        if (recentSamples.length > MAX_RECENT_SAMPLES) recentSamples.shift()
      } catch { /* Recording is optional. */ }
    },
    mark: (stage, observedAt) => {
      try {
        if (sample.marks.has(stage)) return
        const at = observedAt ?? clock()
        if (Number.isFinite(at)) sample.marks.set(stage, at)
      } catch {
        // Instrumentation failure must not interrupt rendering or file reads.
      }
    },
  }
  timing.mark('switchStart')
  return timing
}

export const beginNoteSwitchTiming = createNoteSwitchTiming

/** Mark a phase through a failure boundary so a broken probe cannot change the switch path. */
export function markNoteSwitchTiming(timing: Pick<NoteSwitchTiming, 'mark'> | null | undefined, stage: NoteSwitchStage, observedAt?: number): void {
  try { timing?.mark(stage, observedAt) } catch { /* local timing is best effort */ }
}

export function getRecentNoteSwitchTimings(limit = MAX_RECENT_SAMPLES): NoteSwitchTimingSnapshot[] {
  try {
    const count = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : MAX_RECENT_SAMPLES
    return (count === 0 ? [] : recentSamples.slice(-count)).map(snapshotOf)
  } catch {
    return []
  }
}

export function clearRecentNoteSwitchTimings(): void {
  recentSamples.length = 0
}

if (typeof window !== 'undefined') {
  try {
    Object.assign(window, { __amadeusNoteSwitchTimings: getRecentNoteSwitchTimings })
  } catch { /* The host may reserve this property. */ }
}
