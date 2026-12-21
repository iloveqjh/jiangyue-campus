/* eslint-disable test/no-import-node-test -- Offline temporary aggregate files only; no cloud SDK, monitoring, billing or network calls. */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { planMediaOperations } from '../scripts/plan-media-operations.mjs'

const script = fileURLToPath(new URL('../scripts/plan-media-operations.mjs', import.meta.url))
const minimal = () => ({ schemaVersion: 1, environmentId: 'synthetic-env', environmentRegion: 'ap-shanghai', billMonth: '2026-11', synthetic: true })
const metricNames = ['storageGbMonths', 'cdnEgressGb', 'originEgressGb', 'cdnRequests', 'transforms', 'reviews', 'storageRequests', 'functionGbSeconds', 'functionCalls', 'dbReads', 'dbWrites', 'backupGbMonths']

function fixture(t) {
  const base = mkdtempSync(path.join(tmpdir(), 'nanyue-operations-plan-'))
  t.after(() => {
    const resolved = realpathSync(base)
    assert.equal(path.dirname(resolved), realpathSync(tmpdir()))
    assert.ok(path.basename(resolved).startsWith('nanyue-operations-plan-'))
    rmSync(resolved, { recursive: true, force: true })
  })
  let sequence = 0
  return (value, name = `synthetic-${sequence++}.json`) => {
    const file = path.join(base, name)
    writeFileSync(file, Buffer.isBuffer(value) || typeof value === 'string' ? value : JSON.stringify(value))
    return file
  }
}

test('missing budget, measurements and rates stay null and never become free/normal/cloud-ready', () => {
  const input = minimal()
  const before = structuredClone(input)
  const report = planMediaOperations(input)
  assert.deepEqual(input, before)
  assert.equal(report.cost.budget, null)
  assert.equal(report.cost.warningPercent, null)
  assert.equal(report.cost.budgetUsedPercent, null)
  assert.equal(report.cost.estimatedTotal, null)
  assert.equal(report.cost.lineItems, null)
  assert.equal(report.cost.missingUsage.length, 12)
  assert.equal(report.cost.missingRates.length, 12)
  assert.equal(report.cost.metrics.storageGbMonths.usage, null)
  assert.equal(report.alarmPlan.threshold, null)
  assert.equal(report.alarmPlan.createdByThisTool, false)
  assert.equal(report.alarmPlan.clsRequested, false)
  assert.equal(report.approval, 'not-approved')
  assert.equal(report.cloudChangesApplied, false)
  assert.equal(report.accountingBoundaries.resourcePointsAsCurrency, false)
  assert.equal(report.accountingBoundaries.cdnCacheOrMonitoringAssumedFree, false)
})

test('official read-only plan keeps CloudBase cycles, COS monitoring region/account dimensions and product bills separate', () => {
  const report = planMediaOperations(minimal())
  assert.ok(report.queries.every(query => query.readOnly && query.execution === 'not-performed'))
  assert.equal(report.queries.some(query => /Create|Modify|Enable|Delete|Purchase/i.test(query.action)), false)
  const usage = report.queries.find(query => query.action === 'usage')
  assert.equal(Object.hasOwn(usage.parameters, 'startDate'), false)
  const cos = report.queries.find(query => query.action === 'GetMonitorData')
  assert.equal(cos.region, 'ap-guangzhou')
  assert.equal(report.environmentRegion, 'ap-shanghai')
  assert.equal(cos.parameters.Namespace, 'QCE/COS')
  assert.match(cos.requires.join(' '), /Tencent Cloud account APPID.*not the WeChat AppID/)
  assert.deepEqual(report.queries.find(query => query.action === 'DescribeBillSummaryByProduct').parameters, { BeginTime: '2026-11', EndTime: '2026-11' })
  assert.match(report.queries.find(query => query.action === 'DescribeBudget').pagination, /Current\/Pages/)
  assert.match(report.notices.join(' '), /paid excess requires separate activation/)
  assert.equal(report.sources.cosMonitoring, 'https://cloud.tencent.com/document/product/436/31903')
})

test('supplied physical aggregates can estimate without inventing a budget or treating credits as money', () => {
  const usage = Object.fromEntries(metricNames.map(name => [name, 1]))
  const unitRates = Object.fromEntries(metricNames.map(name => [name, 2]))
  const report = planMediaOperations({ ...minimal(), billingModel: 'resource-points', currency: 'CNY', usage, unitRates })
  assert.equal(report.cost.estimatedTotal, 24)
  assert.equal(report.cost.budget, null)
  assert.equal(report.cost.budgetUsedPercent, null)
  assert.equal(report.cost.ratesValidatedAgainstBill, false)
  assert.equal(report.accountingBoundaries.resourcePointCycle, null)
  assert.equal(report.accountingBoundaries.separateCosBillVerified, false)
  assert.equal(report.accountingBoundaries.resourcePointsAsCurrency, false)
  assert.equal(planMediaOperations({ ...minimal(), currency: 'CNY', usage: { dbReads: 0 }, unitRates: { dbReads: 0 } }).cost.estimatedTotal, null)
  const configured = planMediaOperations({ ...minimal(), currency: 'CNY', usage, unitRates, budget: 100, warningPercent: 80 })
  assert.equal(configured.cost.budgetUsedPercent, 24)
  assert.equal(configured.cost.budgetStatus, 'supplied-not-approved')
  assert.equal(configured.alarmPlan.threshold, null)
})

test('invalid and overflow quantities, private fields and unit/period ambiguity are rejected', () => {
  for (const patch of [{ schemaVersion: 2 }, { environmentRegion: 'invented-region' }, { billMonth: '2026-13' }, { budget: 0 }, { budget: '100' }, { warningPercent: 100 }, { currency: 'secret-value' }, { synthetic: 'true' }, { billingModel: 'credits-as-CNY' }, { AppSecret: 'synthetic-only' }, { usage: { resourcePoints: 100 } }, { usage: { dbReads: -1 } }, { unitRates: { dbReads: '0' } }, { unitRates: { dbReads: Number.NaN } }])
    assert.throws(() => planMediaOperations({ ...minimal(), ...patch }))
  const usage = Object.fromEntries(metricNames.map(name => [name, Number.MAX_VALUE]))
  const unitRates = Object.fromEntries(metricNames.map(name => [name, 2]))
  assert.throws(() => planMediaOperations({ ...minimal(), currency: 'CNY', usage, unitRates }))
})

test('CLI creates only stdout from a local unbudgeted input and leaves input bytes unchanged', (t) => {
  const save = fixture(t)
  const file = save(minimal())
  const before = readFileSync(file)
  const result = spawnSync(process.execPath, [script, file], { encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stderr, '')
  assert.equal(JSON.parse(result.stdout).cost.estimatedTotal, null)
  assert.deepEqual(readFileSync(file), before)
})

test('CLI refuses duplicate keys, invalid UTF-8, excess bytes/args and private error details', (t) => {
  const save = fixture(t)
  const marker = 'synthetic-private-marker-do-not-print'
  const duplicate = JSON.stringify(minimal()).replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":2')
  const files = [save({ ...minimal(), AppSecret: marker }, `${marker}.json`), save(duplicate), save(Buffer.from([0xFF, 0xFE])), save(' '.repeat(131073)), path.join(path.dirname(save(minimal())), `${marker}-missing.json`)]
  for (const file of files) {
    const result = spawnSync(process.execPath, [script, file], { encoding: 'utf8' })
    assert.equal(result.status, 1)
    assert.equal(result.stdout, '')
    assert.equal(result.stderr.includes(marker), false)
    assert.equal(result.stderr.includes(file), false)
  }
  assert.equal(spawnSync(process.execPath, [script, save(minimal()), 'extra'], { encoding: 'utf8' }).status, 1)
})
