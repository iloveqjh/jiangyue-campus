const process = require('node:process')
const cloud = require('wx-server-sdk')
const { createDatabase } = require('./lib/db')
const { createMediaFeatures, createSubscriptions, isPgTrialRuntime } = require('./lib/features')
const { createScheduledRun } = require('./lib/platform/scheduled')
const { createInternalWorker } = require('./lib/platform/worker')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const db = createDatabase(cloud.database(), { pgDocument: isPgTrialRuntime(process.env) })
const trusted = new WeakSet()

// Deploy as a separate Event function, handler worker.main, with client invoke
// denied and no public gateway. Merely copying this file does not enable it.
let worker
function initializeWorker() {
  const options = { db, cloud, env: process.env }
  let media
  let subscriptions
  return createInternalWorker({
    db,
    getWXContext: () => cloud.getWXContext(),
    config: {
      enabled: process.env.COMMUNITY_WORKER_ENABLED === '1',
      internalOnlyConfirmed: process.env.COMMUNITY_WORKER_INTERNAL_ONLY_CONFIRMED === '1',
      environment: process.env.COMMUNITY_INTERNAL_ENV_ID,
      functionName: process.env.COMMUNITY_WORKER_FUNCTION_NAME,
      triggerName: process.env.COMMUNITY_WORKER_TRIGGER_NAME,
      secret: process.env.COMMUNITY_WORKER_SECRET,
    },
    run: createScheduledRun({
      get media() {
        return media ??= createMediaFeatures({
          ...options,
          verifyTrigger: value => trusted.has(value),
          stopRequested: async () => process.env.COMMUNITY_MEDIA_CLEANUP_STOP !== '0',
        }).media
      },
      get subscriptions() {
        return subscriptions ??= createSubscriptions(options)
      },
      trusted,
      mode: process.env.COMMUNITY_MEDIA_CLEANUP_MODE,
      cleanupBatchSize: process.env.COMMUNITY_MEDIA_CLEANUP_BATCH_SIZE,
      report: (result) => {
        if ([result.media, result.subscriptions].some(status => ['retry', 'attention'].includes(status)))
          console.warn('communityWorker', result)
      },
    }),
  })
}

exports.main = (event, context) => {
  worker ??= initializeWorker()
  return worker(event, context)
}
