/* eslint test/no-import-node-test: off -- This CLI is verified with the existing Node test runner. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { reportMediaCost } from '../scripts/report-media-cost.mjs'

const script = fileURLToPath(new URL('../scripts/report-media-cost.mjs', import.meta.url))
const examplePath = fileURLToPath(new URL('../cloudbase/media-cost-input.example.json', import.meta.url))
const example = JSON.parse(readFileSync(examplePath, 'utf8'))
const input = () => structuredClone(example)
const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' })

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'nanyue-cost-report-'))
  t.after(() => {
    const absolute = realpathSync(root)
    assert.equal(path.dirname(absolute), realpathSync(tmpdir()))
    assert.ok(path.basename(absolute).startsWith('nanyue-cost-report-'))
    rmSync(absolute, { recursive: true, force: true })
  })
  return (value, name = 'synthetic.json') => {
    const file = path.join(root, name)
    writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
    return file
  }
}

test('cost CLI reports only explicitly synthetic local aggregates and does not modify its input', () => {
  const before = readFileSync(examplePath)
  const result = run(examplePath)
  assert.equal(result.status, 0)
  assert.equal(result.stderr, '')
  const report = JSON.parse(result.stdout)
  assert.equal(report.synthetic, true)
  assert.equal(report.reportKind, 'offline-estimate')
  assert.equal(report.estimatedTotal, 0)
  assert.equal(report.status, 'normal')
  assert.deepEqual(report.imageBytes, { count: 3, p50: 2048, p95: 4096 })
  assert.match(report.notice, /Not a bill.*configured cloud alarm/)
  assert.deepEqual(readFileSync(examplePath), before)
  assert.equal(result.stdout.includes(examplePath), false)
})

test('configured warning threshold distinguishes normal, near and over budget without claiming a bill', () => {
  const values = input()
  values.synthetic = false
  values.unitRates.dbReads = 1
  for (const [usage, status] of [[79, 'normal'], [80, 'near-budget'], [100, 'near-budget'], [101, 'over-budget']]) {
    values.usage.dbReads = usage
    const result = reportMediaCost(values)
    assert.equal(result.status, status)
    assert.equal(result.estimatedTotal, usage)
    assert.equal(result.budgetUsedPercent, usage)
    assert.equal(result.lineItems.dbReads, usage)
  }
  values.warningPercent = 50
  values.usage.dbReads = 50
  assert.equal(reportMediaCost(values).status, 'near-budget')
})

test('all usage and rates must be explicit and finite, and extra fields are refused', () => {
  for (const section of ['usage', 'unitRates']) {
    for (const key of Object.keys(example[section])) {
      const missing = input()
      delete missing[section][key]
      assert.throws(() => reportMediaCost(missing))
      for (const bad of [null, -1, '0', Number.POSITIVE_INFINITY, Number.NaN]) {
        const malformed = input()
        malformed[section][key] = bad
        assert.throws(() => reportMediaCost(malformed))
      }
    }
    const extra = input()
    extra[section].secret = 'synthetic-private'
    assert.throws(() => reportMediaCost(extra))
  }
})

test('invalid budget, period, threshold, marker and samples never manufacture a normal estimate', () => {
  for (const patch of [{ budget: 0 }, { budget: -1 }, { budget: '100' }, { warningPercent: 0 }, { warningPercent: 100 }, { warningPercent: undefined }, { currency: 'secret-value' }, { period: '2026-13' }, { synthetic: 'true' }, { samples: [] }, { samples: [0] }, { samples: [1.5] }, { samples: Array.from({ length: 10001 }).fill(1) }])
    assert.throws(() => reportMediaCost({ ...input(), ...patch }))
  const overflow = input()
  overflow.usage.dbReads = Number.MAX_VALUE
  overflow.unitRates.dbReads = 2
  assert.throws(() => reportMediaCost(overflow))
  const withoutSamples = input()
  delete withoutSamples.samples
  assert.equal(Object.hasOwn(reportMediaCost(withoutSamples), 'imageBytes'), false)
})

test('CLI errors never print extra private fields, malformed bodies or sensitive paths', (t) => {
  const save = fixture(t)
  const marker = 'synthetic-private-marker-do-not-print'
  const values = input()
  values.AppSecret = marker
  const cases = [
    save(values, `${marker}.json`),
    save(`{"usage":"${marker}"`, 'malformed.json'),
    path.join(path.dirname(save(input())), `${marker}-missing.json`),
  ]
  for (const file of cases) {
    const result = run(file)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.equal(result.stderr.includes(marker), false)
    assert.equal(result.stderr.includes(file), false)
    assert.equal(result.stderr.includes('AppSecret'), false)
    assert.match(result.stderr, /No input values printed/)
  }
})

test('CLI rejects duplicate JSON keys, oversized input and additional arguments', (t) => {
  const save = fixture(t)
  const duplicate = JSON.stringify(input()).replace('"budget":100', '"budget":100,"budget":1')
  for (const file of [save(duplicate, 'duplicate.json'), save(' '.repeat(131073), 'oversized.json')]) {
    const result = run(file)
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
  }
  assert.equal(run(examplePath, 'unexpected').status, 1)
  assert.equal(run().status, 1)
})
