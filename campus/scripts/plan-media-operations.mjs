import { Buffer } from 'node:buffer'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { projectMediaCost } = require('../cloudfunctions/communityApi/lib/media/cost.js')
const { strictJson } = require('../cloudfunctions/communityApi/lib/platform/wechat-push.js')

const inputLimit = 131072
const units = {
  storageGbMonths: 'GB-month',
  cdnEgressGb: 'GB',
  originEgressGb: 'GB',
  cdnRequests: 'request',
  transforms: 'operation',
  reviews: 'review',
  storageRequests: 'request',
  functionGbSeconds: 'GB-second',
  functionCalls: 'call',
  dbReads: 'read',
  dbWrites: 'write',
  backupGbMonths: 'GB-month',
}
const fields = ['schemaVersion', 'environmentId', 'environmentRegion', 'billMonth', 'billingModel', 'budget', 'warningPercent', 'currency', 'usage', 'unitRates', 'synthetic']
const sources = {
  cloudbaseQueries: 'https://docs.cloudbase.net/ai/cloudbase-ai-toolkit/mcp-tools#queryenv',
  cloudbaseCycle: 'https://cloud.tencent.com/document/api/876/128119',
  cloudbaseCredits: 'https://cloud.tencent.com/document/api/876/132934',
  cosMonitoring: 'https://cloud.tencent.com/document/product/436/31903',
  cosMetrics: 'https://cloud.tencent.com/document/product/248/45140',
  monitoringApiAndCharges: 'https://cloud.tencent.com/document/api/248/31014',
  existingAlarmPolicies: 'https://cloud.tencent.com/document/api/248/51279',
  existingBudgets: 'https://cloud.tencent.com/document/product/555/123659',
  productBill: 'https://cloud.tencent.com/document/product/555/35761',
  cosMeasurementDelay: 'https://cloud.tencent.com/document/product/436/45032',
}

function invalid() {
  throw new Error('Invalid offline media operations input')
}

function record(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key)))
    invalid()
}

function amounts(value) {
  const input = value ?? {}
  record(input, Object.keys(units))
  if (Object.values(input).some(number => number !== null && (!Number.isFinite(number) || number < 0)))
    invalid()
  return Object.fromEntries(Object.keys(units).map(key => [key, input[key] ?? null]))
}

// Usage: node scripts/plan-media-operations.mjs <local-json>
// Minimal input: {"schemaVersion":1,"environmentId":"synthetic-env",
// "environmentRegion":"ap-shanghai","billMonth":"2026-11","synthetic":true}
// No SDK/HTTP, polling, budgets, alarm policies or CLS resources are created.
// Physical quantities/rates are supplied by the operator, never automatically
// inferred from resource points, monitoring samples, a cache, or a product bill.
export function planMediaOperations(input) {
  record(input, fields)
  if (input.schemaVersion !== 1 || typeof input.environmentId !== 'string' || !/^[\w-]{6,128}$/.test(input.environmentId)
    || !['ap-shanghai', 'ap-guangzhou', 'ap-singapore'].includes(input.environmentRegion)
    || typeof input.billMonth !== 'string' || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(input.billMonth)
    || (input.billingModel !== undefined && !['unknown', 'quota', 'resource-points'].includes(input.billingModel))
    || (input.synthetic !== undefined && typeof input.synthetic !== 'boolean')) {
    invalid()
  }
  const budget = input.budget ?? null
  const warningPercent = input.warningPercent ?? null
  const currency = input.currency ?? null
  if ((budget !== null && (!Number.isFinite(budget) || budget <= 0))
    || (warningPercent !== null && (!Number.isFinite(warningPercent) || warningPercent <= 0 || warningPercent >= 100))
    || (currency !== null && (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)))) {
    invalid()
  }
  const usage = amounts(input.usage)
  const unitRates = amounts(input.unitRates)
  const missingUsage = Object.keys(units).filter(key => usage[key] === null)
  const missingRates = Object.keys(units).filter(key => unitRates[key] === null)
  const estimate = !missingUsage.length && !missingRates.length && currency
    ? projectMediaCost(usage, unitRates, budget ?? 0)
    : undefined
  const budgetUsedPercent = budget !== null && estimate ? estimate.total / budget * 100 : null
  if (budgetUsedPercent !== null && !Number.isFinite(budgetUsedPercent))
    invalid()
  const queries = [
    { interface: 'cloudbase.queryEnv', action: 'info', parameters: { envId: input.environmentId }, purpose: 'Confirm the actual package, billing model and region first.' },
    { interface: 'cloudbase.queryEnv', action: 'usage', parameters: { envId: input.environmentId, needUsageDetails: true }, purpose: 'Use the returned accounting cycle; resource points and original quantities are not currency.', requires: ['resource-point billing confirmed; quota plans need their applicable usage view'] },
    { interface: 'cloudbase.queryEnv', action: 'metrics', parameters: { envId: input.environmentId }, metricNames: ['FunctionInvocation', 'FunctionError', 'FunctionTimeout', 'FunctionThrottle', 'FunctionDuration', 'DbRead', 'DbWrite', 'DbSizepkg'], requires: ['choose one metric, bind its function/collection resourceID, paired startTime/endTime and supported period'], purpose: 'TCB DescribeCurveData wrapper, not monitor/GetMonitorData.' },
    { service: 'monitor', version: '2018-07-24', action: 'GetMonitorData', region: 'ap-guangzhou', parameters: { Namespace: 'QCE/COS', Period: 300 }, metricNames: ['StdStorage', 'StdObjectNumber', 'StdMultipartStorage', 'GetRequests', 'HeadRequests', 'PutRequests', 'InternetTraffic', 'CdnOriginTraffic', '5xxResponse'], requires: ['MetricName', 'Instances with appid=the Tencent Cloud account APPID (not the WeChat AppID) and bucket=the full bucket name', 'StartTime', 'EndTime'], purpose: 'Bucket monitoring only; storage metrics use last/MB, traffic and requests use sum at 300 seconds. Include versions/fragments in later bill reconciliation.' },
    { service: 'monitor', version: '2018-07-24', action: 'DescribeAlarmPolicies', parameters: { Module: 'monitor', PageNumber: 1, PageSize: 20 }, pagination: 'Read every page before concluding no applicable policy exists.', purpose: 'Inspect existing policies; do not create or modify one.' },
    { service: 'billing', version: '2018-07-09', action: 'DescribeBudget', parameters: { PageNo: 1, PageSize: 10 }, pagination: 'Follow returned Current/Pages; inspect existing budgets only.', purpose: 'A missing operator budget is not permission to create a cloud budget.' },
    { service: 'billing', version: '2018-07-09', action: 'DescribeBillSummaryByProduct', parameters: { BeginTime: input.billMonth, EndTime: input.billMonth }, requires: ['Ready=1 and attributable product/resource details'], purpose: 'Natural-month account/product bill is separate from the CloudBase resource-point cycle and is not automatically campus-only cost.' },
  ].map(query => ({ ...query, execution: 'not-performed', readOnly: true }))
  return {
    reportKind: 'offline-media-operations-plan',
    synthetic: input.synthetic === true,
    environmentId: input.environmentId,
    environmentRegion: input.environmentRegion,
    billMonth: input.billMonth,
    billingModel: input.billingModel ?? 'unknown',
    approval: 'not-approved',
    cloudChangesApplied: false,
    cost: {
      currency,
      budget,
      budgetStatus: budget === null ? 'not-configured-in-input' : 'supplied-not-approved',
      warningPercent,
      budgetUsedPercent,
      estimatedTotal: estimate?.total ?? null,
      lineItems: estimate?.lineItems ?? null,
      ratesValidatedAgainstBill: false,
      missingUsage,
      missingRates,
      metrics: Object.fromEntries(Object.keys(units).map(key => [key, { unit: units[key], usage: usage[key], unitRate: unitRates[key] }])),
    },
    accountingBoundaries: {
      resourcePointCycle: null,
      resourcePointsAsCurrency: false,
      separateCosBillVerified: false,
      missingMeasurementsAreZero: false,
      monitoringIsInvoice: false,
      cdnCacheOrMonitoringAssumedFree: false,
    },
    alarmPlan: {
      existingPolicyCoverage: 'not-verified',
      createdByThisTool: false,
      recipients: null,
      threshold: null,
      candidates: ['budget consumption', 'function errors/timeouts/throttles', 'COS error/traffic/storage growth', 'incomplete or inconsistent cleanup round'],
      prerequisites: ['confirm billing scope and units', 'supply approved budget/thresholds and recipients', 'verify existing policies and API-request allowance before any polling'],
      clsRequested: false,
    },
    queries,
    notices: [
      'This is a local plan/optional estimate, not a bill, live collection, configured alarm or authorization to enable media/cleanup.',
      'GetMonitorData has a shared monthly free-request allowance and paid excess requires separate activation; no free polling or paid activation is assumed.',
      'COS overview measurements can be delayed; no missing or pending result establishes zero usage. Confirm versioned storage, delete markers, fragments, retrieval, image processing/review, CDN and origin traffic against applicable bills.',
      'Existing worker reports are single pages. Validate a captured complete cursor-hash chain with report-media-cleanup-round.mjs before treating any report as a full observed pass; that still does not authorize deletion.',
    ],
    sources,
  }
}

function main() {
  const [file, ...extra] = process.argv.slice(2)
  if (!file || file.startsWith('-') || extra.length)
    invalid()
  const handle = openSync(file, 'r')
  let bytes
  try {
    const info = fstatSync(handle)
    if (!info.isFile() || info.size <= 0 || info.size > inputLimit)
      invalid()
    const buffer = Buffer.alloc(inputLimit + 1)
    let length = 0
    while (length <= inputLimit) {
      const count = readSync(handle, buffer, length, buffer.length - length, null)
      if (!count)
        break
      length += count
    }
    if (length > inputLimit)
      invalid()
    bytes = buffer.subarray(0, length)
  }
  finally { closeSync(handle) }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  console.log(JSON.stringify(planMediaOperations(strictJson(text, inputLimit)), null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  }
  catch {
    console.error('Offline media operations plan unavailable. Provide one bounded local aggregate JSON input. No input, path or credential values printed; no cloud changes made.')
    process.exitCode = 1
  }
}
