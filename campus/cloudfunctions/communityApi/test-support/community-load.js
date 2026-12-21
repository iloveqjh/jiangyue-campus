// Run from communityApi with Node 24 --expose-gc --max-old-space-size=1280
// test-support/community-load.js --out result.json [--source candidate-root] [--smoke]
const { Buffer } = require('node:buffer')
const { createHash } = require('node:crypto')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { Socket } = require('node:net')
const { dirname, join, relative, resolve } = require('node:path')
const { performance } = require('node:perf_hooks')
const process = require('node:process')
const { setImmediate: tick } = require('node:timers/promises')
const { parseArgs } = require('node:util')
const { scenario } = require('./community-load-fixture')

const { values } = parseArgs({ options: { source: { type: 'string' }, out: { type: 'string' }, smoke: { type: 'boolean' } } })
const lib = values.source ? resolve(values.source, 'cloudfunctions/communityApi/lib') : resolve(__dirname, '../lib')
const output = resolve(values.out)
if (!output.endsWith('.json') || !globalThis.gc)
  throw new Error('Use --expose-gc and --out <result.json>')

function blocked() {
  throw new Error('Network disabled during local load')
}
Socket.prototype.connect = blocked
globalThis.fetch = blocked
const sum = counts => Object.values(counts).reduce((a, b) => a + b, 0)
const rounded = value => Math.round(value * 100) / 100
const digest = path => createHash('sha256').update(readFileSync(path)).digest('hex')
function timings(samples) {
  samples.sort((a, b) => a - b)
  const percentile = p => rounded(samples[Math.ceil(p * samples.length) - 1])
  return { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), max: percentile(1) }
}

async function run(users, concurrency) {
  const { api, tasks, validate, reconcile, metrics } = scenario(lib, users)
  await tick()
  globalThis.gc()
  const identities = new Set(tasks.map(task => task.user.openid))
  const samples = []
  const errors = {}
  const actions = {}
  let active = 0
  let peak = 0
  let dispatchMs = 0
  let next = 0
  const start = performance.now()
  async function worker() {
    while (next < tasks.length) {
      const task = tasks[next++]
      const { action } = task.event
      const stats = actions[action] ??= { requests: 0, passed: 0, responseBytes: 0, samples: [] }
      stats.requests++
      peak = Math.max(peak, ++active)
      const begin = performance.now()
      if (next === concurrency)
        dispatchMs = begin - start
      try {
        const result = await api(task.event, task.user.openid)
        stats.responseBytes += Buffer.byteLength(JSON.stringify(result))
        if (!result.ok) {
          const key = `${action}.${result.error.code}`
          errors[key] = (errors[key] ?? 0) + 1
        }
        else {
          validate(task, result.data)
          stats.passed++
        }
      }
      catch (error) {
        const key = `${action}.${error.code === 'ERR_ASSERTION' ? `INVALID_RESULT.${error.message}` : `THROWN.${error.name}`}`
        errors[key] = (errors[key] ?? 0) + 1
      }
      finally {
        const elapsed = performance.now() - begin
        active--
        samples.push(elapsed)
        stats.samples.push(elapsed)
      }
    }
  }
  // No await inside the launch loop. At the burst stage every user has
  // entered the real API before any database promise can resolve to it.
  await Promise.all(Array.from({ length: concurrency }, worker))
  const elapsed = performance.now() - start
  let reconciliation = 'passed'
  try {
    reconcile()
    if (identities.size !== users || peak !== concurrency || samples.length !== users)
      throw new Error('Incomplete stage')
  }
  catch (error) {
    reconciliation = error.message
  }
  const db = metrics()
  for (const stats of Object.values(actions)) {
    stats.latencyMs = timings(stats.samples)
    delete stats.samples
  }
  const passed = samples.length - sum(errors)
  return {
    concurrency,
    peak,
    distinctUsers: identities.size,
    requests: samples.length,
    passed,
    errors,
    reconciliation,
    elapsedMs: rounded(elapsed),
    initialDispatchMs: rounded(dispatchMs),
    requestsPerSecond: rounded(users * 1000 / elapsed),
    latencyMs: timings(samples),
    maxProcessRssMiB: rounded(process.resourceUsage().maxRSS / 1024),
    actions,
    db: { callCount: sum(db.calls), returnedBytes: sum(db.bytesRead), returnedRows: sum(db.rowsRead), ...db },
  }
}

async function main() {
  const warmup = await run(100, 10)
  if (warmup.passed !== 100 || warmup.reconciliation !== 'passed')
    throw new Error(JSON.stringify(warmup))
  const libraryFiles = Object.keys(require.cache).filter(path => path.startsWith(lib)).sort()
  const sourceHashes = Object.fromEntries(libraryFiles.map(path => [relative(lib, path), digest(path)]))
  const harness = ['community-load.js', 'community-load-db.js', 'community-load-fixture.js', 'memory-db.js']
  const report = {
    started: new Date().toISOString(),
    node: process.version,
    platform: process.platform,
    sourceHashes,
    harnessHashes: Object.fromEntries(harness.map(file => [file, digest(join(__dirname, file))])),
    mode: 'local createApi, indexed in-memory database, queued transactions, simulated approvals, no upload or network',
    workload: 'One request per distinct synthetic account per fresh stage. Warmup 100 excluded. Posts have 0-4 prior drafts, half have 9 photo references. Publication uses approved synthetic asset metadata.',
    timing: 'Wall clock from entering API through JSON encoding and validation. Single event loop, no remote delay. DB bytes are UTF-8 JSON returned by the in-memory adapter; counts include transactions and document operations. RSS high-water is cumulative.',
    stages: [],
  }
  const users = values.smoke ? 100 : 5000
  const levels = values.smoke ? [10, users] : [32, 128, 512, users]
  mkdirSync(dirname(output), { recursive: true })
  for (const concurrency of levels) {
    const stage = await run(users, concurrency)
    report.stages.push(stage)
    report.finished = new Date().toISOString()
    writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`, { flag: report.stages.length === 1 ? 'wx' : 'w' })
    console.warn({ concurrency, passed: stage.passed, elapsedMs: stage.elapsedMs, latencyMs: stage.latencyMs, rssMiB: stage.maxProcessRssMiB, dbBytes: stage.db.returnedBytes, errors: stage.errors, reconciliation: stage.reconciliation })
    if (stage.passed !== users || stage.reconciliation !== 'passed')
      process.exitCode = 1
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
