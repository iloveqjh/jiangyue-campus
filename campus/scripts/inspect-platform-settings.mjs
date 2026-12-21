import { Buffer } from 'node:buffer'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const { assertPolicy } = require('../cloudfunctions/communityApi/lib/media/common')
const { MAX_IMS_IMAGE_BYTES, validImsSettings } = require('../cloudfunctions/communityApi/lib/media/ims-client')
const { readImsRelaySettings, validImsRelaySettings } = require('../cloudfunctions/communityApi/lib/media/ims-relay')
const { MAX_WECHAT_IMAGE_BYTES } = require('../cloudfunctions/communityApi/lib/media/wechat-review')
const { mediaModes } = require('../cloudfunctions/communityApi/lib/platform/scheduled')
const { strictJson } = require('../cloudfunctions/communityApi/lib/platform/wechat-push')
const { createRegistry } = require('../cloudfunctions/communityApi/lib/subscriptions/registry')

const positive = value => Number.isSafeInteger(Number(value)) && Number(value) > 0
const positiveJsonInteger = value => Number.isSafeInteger(value) && value > 0
const secret = value => typeof value === 'string' && Buffer.byteLength(value) >= 32
const appId = value => /^wx[\da-f]{16}$/i.test(value || '')

// Structural checks only. Do not instantiate SDKs, read process credentials,
// query accounts, enable features, or treat operator booleans as cloud proof.
export function inspectPlatformSettings(input, expectedEnvironment) {
  if (!/^[\w-]{6,128}$/.test(expectedEnvironment || '') || !input || typeof input !== 'object'
    || (input.environmentVariables && input.environmentVariableNames)) {
    throw new Error('SETTINGS_INPUT_INVALID')
  }
  const env = input.environmentVariables || input.environmentVariableNames
  if (!env || typeof env !== 'object' || Array.isArray(env)
    || Object.values(env).some(value => typeof value !== 'string')) {
    throw new Error('SETTINGS_INPUT_INVALID')
  }
  const checks = []
  function check(name, enabled, inspect, flags = []) {
    const issues = []
    for (const flag of flags) {
      if (env[flag] !== undefined && !['0', '1'].includes(env[flag]))
        issues.push('INVALID_ACTIVATION_FLAG')
    }
    if (enabled) {
      try {
        inspect(code => issues.push(code))
      }
      catch { issues.push('INVALID_STRUCTURED_CONFIGURATION') }
    }
    checks.push({ name, status: issues.length ? 'invalid' : enabled ? 'configured-needs-platform-validation' : 'disabled', issues: [...new Set(issues)] })
  }
  const feed = env.COMMUNITY_FEED_V2_ENABLED === '1'
  const lifecycle = env.COMMUNITY_POST_LIFECYCLE_ENABLED === '1'
  check('feed-and-lifecycle', feed || lifecycle, (issue) => {
    if (!secret(env.COMMUNITY_FEED_V2_KEY))
      issue('FEED_KEY_REQUIRED')
    if (lifecycle && !positive(env.COMMUNITY_POST_TRASH_RETENTION_MS))
      issue('TRASH_RETENTION_REQUIRED')
    if (env.COMMUNITY_FEED_PIN_LIMIT && (!positive(env.COMMUNITY_FEED_PIN_LIMIT) || Number(env.COMMUNITY_FEED_PIN_LIMIT) > 10))
      issue('PIN_LIMIT_INVALID')
  }, ['COMMUNITY_FEED_V2_ENABLED', 'COMMUNITY_POST_LIFECYCLE_ENABLED'])
  const caps = strictJson(env.COMMUNITY_MEDIA_CAPABILITIES_JSON || '{}', 16384)
  const media = ['upload', 'review', 'access', 'cleanup', 'erasureCleanup', 'thumbnailRuntimeVerified'].some(key => caps[key] === true)
  check('media', media, (issue) => {
    const policy = strictJson(env.COMMUNITY_MEDIA_POLICY_JSON || '{}', 16384)
    assertPolicy(policy)
    if (env.COMMUNITY_MEDIA_ENV_ID !== expectedEnvironment)
      issue('MEDIA_ENVIRONMENT_MISMATCH')
    if (policy.maxImages > 10 || !positiveJsonInteger(policy.maxDecodeBytes) || policy.maxDecodeBytes < 1048576
      || policy.maxBytes > policy.maxDecodeBytes || Math.ceil(policy.maxBytes / (256 * 1024)) > 80) {
      issue('MEDIA_RUNTIME_BOUNDS_INVALID')
    }
    const bucket = env.COMMUNITY_MEDIA_COS_BUCKET || ''
    if (!/^[a-z\d][a-z\d-]{1,60}-\d+$/.test(bucket) || !/^ap-[a-z]+(?:-\d)?$/.test(env.COMMUNITY_MEDIA_COS_REGION || '')
      || env.COMMUNITY_MEDIA_FILE_ID_PREFIX !== `cloud://${expectedEnvironment}.${bucket}/`) {
      issue('MEDIA_STORAGE_BINDING_INVALID')
    }
    if (caps.privateNamespaceConfirmed !== true || caps.versionedStorageVerified !== true)
      issue('MEDIA_STORAGE_CONFIRMATIONS_MISSING')
    if (caps.access === true && (!secret(env.COMMUNITY_MEDIA_ACCESS_KEY) || !positiveJsonInteger(policy.dailyReadBytes)))
      issue('MEDIA_ACCESS_SETTINGS_INVALID')
    if (caps.thumbnailRuntimeVerified === true && caps.access !== true)
      issue('MEDIA_THUMBNAIL_REQUIRES_ACCESS')
    if (caps.upload === true || caps.review === true) {
      const provider = env.COMMUNITY_MEDIA_REVIEW_PROVIDER || 'wechat'
      const providerVerified = provider === 'ims' ? caps.imsTransportVerified === true : caps.reviewTransportVerified === true
      if (caps.review !== true || !providerVerified || caps.lifecycleVerified !== true)
        issue('MEDIA_REVIEW_CONFIRMATIONS_MISSING')
      if (provider === 'wechat') {
        if (!positiveJsonInteger(policy.dailyWechatReviews ?? policy.dailyUploads)
          || (policy.environmentDailyWechatReviews !== undefined && !positiveJsonInteger(policy.environmentDailyWechatReviews))) {
          issue('MEDIA_WECHAT_REVIEW_BUDGET_INVALID')
        }
        if (!appId(env.COMMUNITY_WECHAT_APP_ID) || !env.COMMUNITY_WECHAT_APP_SECRET?.trim()
          || !/^[\w-]{3,128}$/.test(env.COMMUNITY_WECHAT_PUSH_TOKEN || '')
          || !/^[\w+/]{43}$/.test(env.COMMUNITY_WECHAT_PUSH_AES_KEY || '')) {
          issue('MEDIA_REVIEW_CREDENTIALS_MISSING')
        }
        if (!/^[\w.-]+\.(?:tcb\.qcloud\.la|myqcloud\.com)$/.test(env.COMMUNITY_MEDIA_REVIEW_URL_HOST || '')
          || !positive(env.COMMUNITY_MEDIA_REVIEW_URL_SECONDS) || Number(env.COMMUNITY_MEDIA_REVIEW_URL_SECONDS) < 300
          || Number(env.COMMUNITY_MEDIA_REVIEW_URL_SECONDS) > 1800) {
          issue('MEDIA_REVIEW_URL_SETTINGS_INVALID')
        }
      }
      else if (provider === 'ims') {
        const relay = readImsRelaySettings(env)
        if (relay) {
          if (!validImsRelaySettings(relay))
            issue('MEDIA_IMS_RELAY_SETTINGS_INVALID')
        }
        else if (!validImsSettings(env.COMMUNITY_MEDIA_IMS_REGION, env.COMMUNITY_MEDIA_IMS_BIZ_TYPE)) {
          issue('MEDIA_IMS_SETTINGS_INVALID')
        }
      }
      else {
        issue('MEDIA_REVIEW_PROVIDER_INVALID')
      }
      if (policy.maxBytes > (provider === 'ims' ? MAX_IMS_IMAGE_BYTES : MAX_WECHAT_IMAGE_BYTES))
        issue('MEDIA_REVIEW_BYTE_LIMIT_EXCEEDED')
    }
    if (!positive(env.COMMUNITY_MEDIA_FUNCTION_MS) || !positive(env.COMMUNITY_MEDIA_LATE_WRITE_GRACE_MS))
      issue('MEDIA_WRITE_TIMING_REVIEW_REQUIRED')
    if (caps.erasureCleanup === true && caps.cleanup !== true)
      issue('MEDIA_ERASURE_REQUIRES_CLEANUP')
    if (caps.cleanup === true && env.COMMUNITY_WORKER_ENABLED !== '1')
      issue('MEDIA_CLEANUP_WORKER_DISABLED')
  })
  const subscriptions = env.COMMUNITY_SUBSCRIPTIONS_ENABLED === '1'
  const dispatch = env.COMMUNITY_SUBSCRIPTION_DISPATCH_ENABLED === '1'
  check('subscriptions', subscriptions || dispatch, (issue) => {
    if (!subscriptions || env.COMMUNITY_SUBSCRIPTION_ENV_ID !== expectedEnvironment)
      issue('SUBSCRIPTION_ENVIRONMENT_OR_ENABLE_INVALID')
    if (!appId(env.COMMUNITY_WECHAT_APP_ID) || !env.COMMUNITY_WECHAT_APP_SECRET?.trim())
      issue('SUBSCRIPTION_CREDENTIALS_MISSING')
    if (!['formal', 'trial', 'developer'].includes(env.COMMUNITY_SUBSCRIPTION_MINIPROGRAM_STATE))
      issue('SUBSCRIPTION_STAGE_INVALID')
    const templateText = env.COMMUNITY_SUBSCRIPTION_TEMPLATES_JSON || '[]'
    if (templateText.length > 16384)
      throw new Error('INVALID')
    const templates = JSON.parse(templateText)
    if (!Array.isArray(templates) || templates.length > 20)
      throw new Error('INVALID')
    const registry = createRegistry({ enabled: true, env: expectedEnvironment, appid: env.COMMUNITY_WECHAT_APP_ID, templates })
    if (!['post_comment', 'task_update'].some(kind => registry.hasTemplateFor(kind)))
      issue('SUBSCRIPTION_TEMPLATE_MAPPING_MISSING')
    if (dispatch && env.COMMUNITY_WORKER_ENABLED !== '1')
      issue('SUBSCRIPTION_WORKER_DISABLED')
  }, ['COMMUNITY_SUBSCRIPTIONS_ENABLED', 'COMMUNITY_SUBSCRIPTION_DISPATCH_ENABLED'])
  check('internal-worker', env.COMMUNITY_WORKER_ENABLED === '1', (issue) => {
    if (env.COMMUNITY_WORKER_INTERNAL_ONLY_CONFIRMED !== '1' || !secret(env.COMMUNITY_WORKER_SECRET)
      || env.COMMUNITY_INTERNAL_ENV_ID !== expectedEnvironment
      || ![env.COMMUNITY_WORKER_FUNCTION_NAME, env.COMMUNITY_WORKER_TRIGGER_NAME].every(value => /^[\w-]{1,128}$/.test(value || ''))) {
      issue('WORKER_BINDING_OR_CREDENTIALS_INVALID')
    }
    if (!mediaModes.includes(env.COMMUNITY_MEDIA_CLEANUP_MODE))
      issue('CLEANUP_MODE_INVALID')
    if (['erasure-dry-run', 'erasure-apply'].includes(env.COMMUNITY_MEDIA_CLEANUP_MODE) && caps.erasureCleanup !== true)
      issue('MEDIA_ERASURE_CAPABILITY_MISSING')
    if (!['0', '1'].includes(env.COMMUNITY_MEDIA_CLEANUP_STOP))
      issue('CLEANUP_STOP_INVALID')
  }, ['COMMUNITY_WORKER_ENABLED', 'COMMUNITY_WORKER_INTERNAL_ONLY_CONFIRMED'])
  const moderationTransport = env.COMMUNITY_WECHAT_MODERATION_TRANSPORT || 'https'
  const moderationConfigured = feed || lifecycle || moderationTransport !== 'https'
    || !!env.COMMUNITY_WECHAT_APP_ID || !!env.COMMUNITY_WECHAT_APP_SECRET
  check('text-moderation', moderationConfigured, (issue) => {
    if (moderationTransport !== 'https')
      issue('MODERATION_TRANSPORT_INVALID')
    if (!appId(env.COMMUNITY_WECHAT_APP_ID))
      issue('MODERATION_APP_ID_REQUIRED')
    if (moderationTransport === 'https' && !env.COMMUNITY_WECHAT_APP_SECRET?.trim())
      issue('MODERATION_APP_SECRET_REQUIRED')
  })
  return { mode: 'offline-structural-review', approval: 'not-approved', checks, requiredPlatformChecks: ['environment-isolation-and-deployment-approval', 'collection-index-and-direct-client-deny', 'runtime-role-private-versioned-storage', 'WeChat-eligibility-and-media-review-provider-readiness', 'internal-only-trigger-and-runtime-identity', 'budget-billing-and-cloud-alarms', 'two-account-device-acceptance'] }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [file, environment, ...extra] = process.argv.slice(2)
    if (!file || !environment || extra.length)
      throw new Error('INVALID')
    const handle = openSync(file, 'r')
    let bytes
    try {
      const info = fstatSync(handle)
      if (!info.isFile() || info.size <= 0 || info.size > 131072)
        throw new Error('INVALID')
      const buffer = Buffer.alloc(131073)
      let size = 0
      while (size < buffer.length) {
        const count = readSync(handle, buffer, size, buffer.length - size, null)
        if (!count)
          break
        size += count
      }
      if (size > 131072)
        throw new Error('INVALID')
      bytes = buffer.subarray(0, size)
    }
    finally { closeSync(handle) }
    const input = strictJson(bytes.toString('utf8').replace(/^\uFEFF/, ''), 131072)
    const result = inspectPlatformSettings(input, environment)
    console.log(JSON.stringify(result, null, 2))
    if (result.checks.some(row => row.status === 'invalid'))
      process.exitCode = 1
  }
  catch {
    console.error('SETTINGS_INPUT_INVALID: provide a bounded local settings JSON and explicit target environment; no values were printed.')
    process.exitCode = 1
  }
}
