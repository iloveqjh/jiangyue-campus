const { mediaError } = require('./common')

const billable = [
  'storageGbMonths',
  'cdnEgressGb',
  'originEgressGb',
  'cdnRequests',
  'transforms',
  'reviews',
  'storageRequests',
  'functionGbSeconds',
  'functionCalls',
  'dbReads',
  'dbWrites',
  'backupGbMonths',
]

function validAmount(value) {
  return Number.isFinite(value) && value >= 0
}

function projectMediaCost(usage, unitRates, budget) {
  if (!validAmount(budget))
    mediaError('MEDIA_BUDGET_INVALID')
  const lineItems = {}
  let total = 0
  for (const metric of billable) {
    const quantity = usage?.[metric]
    const rate = unitRates?.[metric]
    if (!validAmount(quantity) || !validAmount(rate) || !validAmount(quantity * rate))
      mediaError('MEDIA_BUDGET_INVALID')
    lineItems[metric] = quantity * rate
    total += lineItems[metric]
  }
  if (!validAmount(total))
    mediaError('MEDIA_BUDGET_INVALID')
  return { lineItems, total, overBudget: total > budget }
}

function summarizeImageBytes(samples) {
  if (!samples.length || !samples.every(value => Number.isSafeInteger(value) && value > 0))
    mediaError('MEDIA_SAMPLE_INVALID')
  const sorted = [...samples].sort((left, right) => left - right)
  return { count: sorted.length, p50: sorted[Math.ceil(sorted.length * 0.5) - 1], p95: sorted[Math.ceil(sorted.length * 0.95) - 1] }
}

module.exports = { projectMediaCost, summarizeImageBytes }
