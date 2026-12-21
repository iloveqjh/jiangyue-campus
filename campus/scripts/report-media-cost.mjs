import { Buffer } from 'node:buffer'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { projectMediaCost, summarizeImageBytes } = require('../cloudfunctions/communityApi/lib/media/cost.js')
const { strictJson } = require('../cloudfunctions/communityApi/lib/platform/wechat-push.js')

const metrics = ['storageGbMonths', 'cdnEgressGb', 'originEgressGb', 'cdnRequests', 'transforms', 'reviews', 'storageRequests', 'functionGbSeconds', 'functionCalls', 'dbReads', 'dbWrites', 'backupGbMonths']
const fields = ['usage', 'unitRates', 'budget', 'currency', 'period', 'warningPercent', 'samples', 'synthetic']
const inputLimit = 131072

function failure() {
  throw new Error('Invalid aggregate cost input')
}

function record(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key)))
    failure()
}

// Local aggregates only. This module never imports a cloud SDK, fetches prices,
// changes a capability, or treats missing usage/rates as zero.
export function reportMediaCost(input) {
  record(input, fields)
  for (const values of [input.usage, input.unitRates]) {
    record(values, metrics)
    if (metrics.some(key => !Object.hasOwn(values, key) || !Number.isFinite(values[key]) || values[key] < 0))
      failure()
  }
  if (!Number.isFinite(input.budget) || input.budget <= 0
    || !Number.isFinite(input.warningPercent) || input.warningPercent <= 0 || input.warningPercent >= 100
    || typeof input.currency !== 'string' || !/^[A-Z]{3}$/.test(input.currency)
    || typeof input.period !== 'string' || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(input.period)
    || (Object.hasOwn(input, 'synthetic') && typeof input.synthetic !== 'boolean')) {
    failure()
  }
  const result = projectMediaCost(input.usage, input.unitRates, input.budget)
  const budgetUsedPercent = result.total / input.budget * 100
  if (!Number.isFinite(budgetUsedPercent))
    failure()
  let imageBytes
  if (Object.hasOwn(input, 'samples')) {
    if (!Array.isArray(input.samples) || input.samples.length > 10000
      || !input.samples.length || !input.samples.every(value => Number.isSafeInteger(value) && value > 0)) {
      failure()
    }
    imageBytes = summarizeImageBytes(input.samples)
  }
  return {
    reportKind: 'offline-estimate',
    synthetic: input.synthetic === true,
    currency: input.currency,
    period: input.period,
    budget: input.budget,
    warningPercent: input.warningPercent,
    estimatedTotal: result.total,
    budgetUsedPercent,
    status: result.overBudget ? 'over-budget' : budgetUsedPercent >= input.warningPercent ? 'near-budget' : 'normal',
    lineItems: result.lineItems,
    ...(imageBytes && { imageBytes }),
    notice: 'Estimate from supplied aggregates and rates only. Not a bill, live usage collection, or a configured cloud alarm. Synthetic inputs never establish production readiness.',
  }
}

function main() {
  const args = process.argv.slice(2)
  if (args.length !== 1 || !args[0] || args[0].startsWith('-'))
    failure()
  const file = openSync(args[0], 'r')
  let text
  try {
    const info = fstatSync(file)
    if (!info.isFile() || info.size <= 0 || info.size > inputLimit)
      failure()
    const bytes = Buffer.alloc(inputLimit + 1)
    let size = 0
    while (size <= inputLimit) {
      const read = readSync(file, bytes, size, bytes.length - size, null)
      if (!read)
        break
      size += read
    }
    if (size > inputLimit)
      failure()
    text = bytes.subarray(0, size).toString('utf8')
  }
  finally { closeSync(file) }
  const report = reportMediaCost(strictJson(text, inputLimit))
  console.log(JSON.stringify(report, null, 2))
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  }
  catch {
    // Never echo a path, parser error, unknown field, credential, or input body.
    console.error('Cost estimate unavailable. Provide one local JSON file with complete aggregate usage, unit rates, a positive budget, currency, month and an explicit warning percent. No input values printed.')
    process.exitCode = 1
  }
}
