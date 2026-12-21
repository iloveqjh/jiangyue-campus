type Surface = 'wall' | 'detail'
type Stage = 'first-grid-image' | 'clear-preview' | 'original' | 'save'
type Outcome = 'ok' | 'failed' | 'cancelled'
type Render = 'decoded' | 'retained' | 'reused'

export interface WallMediaStageTimer {
  fileReady: () => void
  finish: (outcome: Outcome, render?: Render) => void
}

export interface WallMediaVisit {
  firstGridImage: (imageIndex: number, render: 'decoded' | 'retained') => void
  start: (stage: Exclude<Stage, 'first-grid-image'>, imageIndex: number) => WallMediaStageTimer
}

interface WallMediaMeasurement {
  sample: number
  run: number
  surface: Surface
  visit: 'first' | 'repeat'
  image: number
  stage: Stage
  outcome: Outcome
  ms: number
  readyMs?: number
  render?: Render
}

const clock = () => typeof performance === 'undefined' ? Date.now() : performance.now()
const roundedDuration = (start: number, end: number) => Math.max(0, Math.round(end - start))

export function createWallMediaRecorder(write: (measurement: WallMediaMeasurement) => void, now = clock) {
  const samples = new Map<string, { sample: number, surfaces: Set<Surface> }>()
  let sampleNumber = 0
  let runNumber = 0
  return (scope: string, surface: Surface): WallMediaVisit => {
    // Scope is only an in-memory lookup key. The writer receives fixed fields
    // with session-local ordinals and no source identifiers or errors.
    let record = samples.get(scope)
    if (!record) {
      if (samples.size >= 50)
        samples.delete(samples.keys().next().value!)
      record = { sample: ++sampleNumber, surfaces: new Set() }
      samples.set(scope, record)
    }
    const sample = record.sample
    const visit = record.surfaces.has(surface) ? 'repeat' : 'first'
    record.surfaces.add(surface)
    const run = ++runNumber
    const enteredAt = now()
    let firstGridShown = false
    function start(stage: Stage, imageIndex: number, startedAt = now()): WallMediaStageTimer {
      let done = false
      let readyMs: number | undefined
      return {
        fileReady() {
          readyMs ??= roundedDuration(startedAt, now())
        },
        finish(outcome, render) {
          if (done)
            return
          done = true
          write({ sample, run, surface, visit, image: imageIndex + 1, stage, outcome, ms: roundedDuration(startedAt, now()), readyMs, render })
        },
      }
    }
    return {
      firstGridImage(imageIndex, render) {
        if (firstGridShown)
          return
        firstGridShown = true
        start('first-grid-image', imageIndex, enteredAt).finish('ok', render)
      },
      start,
    }
  }
}

const recordVisit = import.meta.env?.DEV && import.meta.env?.VITE_WALL_MEDIA_DIAGNOSTICS === '1'
  // eslint-disable-next-line no-console -- Explicitly enabled local development diagnosis.
  ? createWallMediaRecorder(measurement => console.info('[wall-media]', JSON.stringify(measurement)))
  : undefined

export function beginWallMediaVisit(scope: string, surface: Surface) {
  return recordVisit?.(scope, surface)
}
