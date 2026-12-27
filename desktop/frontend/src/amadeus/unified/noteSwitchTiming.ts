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
  readonly path: string
  mark: (stage: NoteSwitchStage) => void
}

type Clock = () => number
type Sample = { path: string; marks: Partial<Record<NoteSwitchStage, number>>; order: NoteSwitchStage[] }

const MAX_RECENT_SAMPLES = 8
const recentSamples: Sample[] = []

const defaultClock: Clock = () => {
  try {
    if (typeof performance !== 'undefined' && typeof performance.now === 'function') return performance.now()
  } catch {
    // A missing or broken clock must never affect note switching.
  }
  return Date.now()
}

const rounded = (value: number): number => Math.round(value)

function snapshotOf(sample: Sample): NoteSwitchTimingSnapshot {
  const start = sample.marks.switchStart
  const stages = Object.fromEntries(NOTE_SWITCH_STAGES.map((stage) => [
    stage,
    start != null && sample.marks[stage] != null ? rounded(sample.marks[stage]! - start) : null,
  ])) as Record<NoteSwitchStage, number | null>
  const segments = Object.fromEntries(NOTE_SWITCH_STAGES.slice(1).map((stage, index) => {
    const previous = NOTE_SWITCH_STAGES[index]
    const currentAt = sample.marks[stage]
    const previousAt = sample.marks[previous]
    return [stage, currentAt != null && previousAt != null ? rounded(currentAt - previousAt) : null]
  })) as Record<Exclude<NoteSwitchStage, 'switchStart'>, number | null>
  return { path: sample.path, order: [...sample.order], stages, segments }
}

/** Create a local-only timing sample. The sample is intentionally kept in memory and never reported. */
export function createNoteSwitchTiming(path: string, clock: Clock = defaultClock): NoteSwitchTiming {
  const sample: Sample = { path, marks: {}, order: [] }
  recentSamples.push(sample)
  if (recentSamples.length > MAX_RECENT_SAMPLES) recentSamples.shift()

  const timing: NoteSwitchTiming = {
    path,
    mark: (stage) => {
      try {
        if (sample.marks[stage] != null) return
        const at = clock()
        if (!Number.isFinite(at)) return
        sample.marks[stage] = at
        sample.order.push(stage)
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
export function markNoteSwitchTiming(timing: NoteSwitchTiming | null | undefined, stage: NoteSwitchStage): void {
  try { timing?.mark(stage) } catch { /* local timing is best effort */ }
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
  Object.assign(window as unknown as Record<string, unknown>, {
    __amadeusNoteSwitchTimings: getRecentNoteSwitchTimings,
  })
}
