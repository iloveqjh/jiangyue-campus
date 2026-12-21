/* eslint-disable test/no-import-node-test -- Local Node runner; no cloud or device I/O. */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { inspectPlatformSettings } from '../scripts/inspect-platform-settings.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const template = JSON.parse(readFileSync(new URL('../cloudbase/platform-runtime.example.json', import.meta.url), 'utf8'))
const { wechatPilotPolicyFields } = template
const settings = env => ({ environmentVariables: { ...template.environmentVariableNames, ...env } })
const require = createRequire(import.meta.url)
const { policy } = require('../cloudfunctions/communityApi/test/media-runtime-fixture')

test('template lists every explicitly read COMMUNITY setting without storing role credentials or enabling features', () => {
  function walk(directory) {
    return readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(path.join(directory, entry.name)) : entry.name.endsWith('.js') ? [path.join(directory, entry.name)] : [])
  }
  const names = new Set(walk(path.join(root, 'cloudfunctions/communityApi/lib')).concat(['worker.js', 'media-webhook.js', 'index.js'].map(file => path.join(root, 'cloudfunctions/communityApi', file))).flatMap(file => [...readFileSync(file, 'utf8').matchAll(/(?:process\.)?env\.(COMMUNITY_[A-Z0-9_]+)/g)].map(match => match[1])))
  for (const name of names) assert.ok(Object.hasOwn(template.environmentVariableNames, name), `missing declared setting: ${name}`)
  assert.equal(Object.keys(template.environmentVariableNames).some(key => key.startsWith('TENCENTCLOUD_')), false)
  assert.equal(template.environmentVariableNames.COMMUNITY_MEDIA_IMS_RELAY_FUNCTION, '')
  assert.equal(template.environmentVariableNames.COMMUNITY_MEDIA_IMS_RELAY_SECRET, '')
  assert.equal(template.environmentVariableNames.COMMUNITY_MEDIA_CLEANUP_BATCH_SIZE, '')
  assert.equal(template.environmentVariableNames.COMMUNITY_MEDIA_CLEANUP_MODE, 'off')
  assert.equal(template.environmentVariableNames.COMMUNITY_MEDIA_CLEANUP_STOP, '1')
  const result = inspectPlatformSettings(template, 'synthetic-env')
  assert.equal(result.approval, 'not-approved')
  assert.ok(result.checks.every(row => row.status === 'disabled'))
})

test('feed activation validates the original key and retention but never claims cloud approval', () => {
  const bad = inspectPlatformSettings(settings({ COMMUNITY_FEED_V2_ENABLED: '1', COMMUNITY_POST_LIFECYCLE_ENABLED: '1' }), 'synthetic-env')
  assert.deepEqual(bad.checks[0].issues, ['FEED_KEY_REQUIRED', 'TRASH_RETENTION_REQUIRED'])
  const good = inspectPlatformSettings(settings({ COMMUNITY_FEED_V2_ENABLED: '1', COMMUNITY_POST_LIFECYCLE_ENABLED: '1', COMMUNITY_FEED_V2_KEY: 'synthetic-local-key'.repeat(3), COMMUNITY_POST_TRASH_RETENTION_MS: '86400000' }), 'synthetic-env')
  assert.equal(good.checks[0].status, 'configured-needs-platform-validation')
  assert.equal(good.approval, 'not-approved')
  assert.ok(good.requiredPlatformChecks.includes('two-account-device-acceptance'))
})

test('enabled media and dispatch fail visibly on missing budget policy, template and worker instead of passing front-end-only checks', () => {
  const result = inspectPlatformSettings(settings({ COMMUNITY_MEDIA_CAPABILITIES_JSON: '{"upload":true}', COMMUNITY_SUBSCRIPTION_DISPATCH_ENABLED: '1' }), 'synthetic-env')
  assert.equal(result.checks.find(row => row.name === 'media').status, 'invalid')
  const subscriptions = result.checks.find(row => row.name === 'subscriptions')
  assert.ok(subscriptions.issues.includes('SUBSCRIPTION_TEMPLATE_MAPPING_MISSING'))
  assert.ok(subscriptions.issues.includes('SUBSCRIPTION_WORKER_DISABLED'))
})

test('invalid worker bindings and malformed flags cannot be counted as configured', () => {
  const result = inspectPlatformSettings(settings({ COMMUNITY_WORKER_ENABLED: '1', COMMUNITY_INTERNAL_ENV_ID: 'different-env', COMMUNITY_FEED_V2_ENABLED: 'true' }), 'synthetic-env')
  assert.equal(result.checks[0].status, 'invalid')
  assert.ok(result.checks.find(row => row.name === 'internal-worker').issues.includes('WORKER_BINDING_OR_CREDENTIALS_INVALID'))
})

test('worker erasure modes need explicit erasure capability while off defaults remain unchanged', () => {
  const env = {
    COMMUNITY_WORKER_ENABLED: '1',
    COMMUNITY_WORKER_INTERNAL_ONLY_CONFIRMED: '1',
    COMMUNITY_INTERNAL_ENV_ID: 'synthetic-env',
    COMMUNITY_WORKER_FUNCTION_NAME: 'synthetic-worker',
    COMMUNITY_WORKER_TRIGGER_NAME: 'synthetic-timer',
    COMMUNITY_WORKER_SECRET: 'synthetic-local-key'.repeat(3),
  }
  const inspect = input => inspectPlatformSettings(settings({ ...env, ...input }), 'synthetic-env').checks.find(row => row.name === 'internal-worker')
  for (const mode of ['erasure-dry-run', 'erasure-apply']) {
    assert.deepEqual(inspect({ COMMUNITY_MEDIA_CLEANUP_MODE: mode }).issues, ['MEDIA_ERASURE_CAPABILITY_MISSING'])
    const caps = JSON.stringify({ cleanup: true, erasureCleanup: true })
    assert.equal(inspect({ COMMUNITY_MEDIA_CLEANUP_MODE: mode, COMMUNITY_MEDIA_CAPABILITIES_JSON: caps }).status, 'configured-needs-platform-validation')
  }
  assert.equal(inspect({ COMMUNITY_MEDIA_CLEANUP_MODE: 'off' }).status, 'configured-needs-platform-validation')
})

test('complete synthetic media structure still needs platform proof and rejects missing request budgets or reviewer-incompatible bytes', () => {
  const env = {
    COMMUNITY_MEDIA_CAPABILITIES_JSON: JSON.stringify({ upload: true, review: true, access: true, reviewTransportVerified: true, privateNamespaceConfirmed: true, versionedStorageVerified: true, lifecycleVerified: true }),
    COMMUNITY_MEDIA_POLICY_JSON: JSON.stringify(policy),
    COMMUNITY_MEDIA_ENV_ID: 'synthetic-env',
    COMMUNITY_MEDIA_COS_BUCKET: 'synthetic-123',
    COMMUNITY_MEDIA_COS_REGION: 'ap-shanghai',
    COMMUNITY_MEDIA_FILE_ID_PREFIX: 'cloud://synthetic-env.synthetic-123/',
    COMMUNITY_MEDIA_ACCESS_KEY: 'synthetic-access-key'.repeat(3),
    COMMUNITY_WECHAT_APP_ID: 'wx0000000000000001',
    COMMUNITY_WECHAT_APP_SECRET: 'synthetic-secret',
    COMMUNITY_WECHAT_PUSH_TOKEN: 'synthetic-token',
    COMMUNITY_WECHAT_PUSH_AES_KEY: Buffer.alloc(32, 7).toString('base64').slice(0, -1),
    COMMUNITY_MEDIA_REVIEW_URL_HOST: 'synthetic-123.cos.ap-shanghai.myqcloud.com',
    COMMUNITY_MEDIA_REVIEW_URL_SECONDS: '600',
    COMMUNITY_MEDIA_FUNCTION_MS: '60000',
    COMMUNITY_MEDIA_LATE_WRITE_GRACE_MS: '120000',
  }
  const inspect = input => inspectPlatformSettings(settings(input), 'synthetic-env').checks.find(row => row.name === 'media')
  assert.equal(inspect(env).status, 'configured-needs-platform-validation')
  assert.deepEqual(wechatPilotPolicyFields, { dailyWechatReviews: 50, timeZone: 'Asia/Shanghai' })
  assert.equal(inspect({ ...env, COMMUNITY_MEDIA_POLICY_JSON: JSON.stringify({ ...policy, ...wechatPilotPolicyFields }) }).status, 'configured-needs-platform-validation')
  assert.ok(inspect({ ...env, COMMUNITY_MEDIA_POLICY_JSON: JSON.stringify({ ...policy, dailyWechatReviews: '50' }) }).issues.includes('MEDIA_WECHAT_REVIEW_BUDGET_INVALID'))
  assert.ok(inspect({ ...env, COMMUNITY_MEDIA_POLICY_JSON: JSON.stringify({ ...policy, environmentDailyWechatReviews: 0 }) }).issues.includes('MEDIA_WECHAT_REVIEW_BUDGET_INVALID'))
  const thumbnail = JSON.stringify({ thumbnailRuntimeVerified: true })
  assert.ok(inspect({ ...env, COMMUNITY_MEDIA_CAPABILITIES_JSON: thumbnail }).issues.includes('MEDIA_THUMBNAIL_REQUIRES_ACCESS'))
  assert.ok(inspect({ ...env, COMMUNITY_MEDIA_POLICY_JSON: JSON.stringify({ ...policy, dailyRequests: undefined }) }).issues.includes('INVALID_STRUCTURED_CONFIGURATION'))
  assert.ok(inspect({ ...env, COMMUNITY_MEDIA_POLICY_JSON: JSON.stringify({ ...policy, maxBytes: 10 * 1024 * 1024 }) }).issues.includes('MEDIA_REVIEW_BYTE_LIMIT_EXCEEDED'))
  assert.ok(inspect({ ...env, COMMUNITY_MEDIA_ENV_ID: 'different-env' }).issues.includes('MEDIA_ENVIRONMENT_MISMATCH'))
  assert.ok(inspect({ ...env, COMMUNITY_MEDIA_POLICY_JSON: JSON.stringify({ ...policy, maxDecodeBytes: String(policy.maxDecodeBytes) }) }).issues.includes('MEDIA_RUNTIME_BOUNDS_INVALID'))
  assert.ok(inspect({ ...env, COMMUNITY_MEDIA_POLICY_JSON: JSON.stringify({ ...policy, dailyReadBytes: String(policy.dailyReadBytes) }) }).issues.includes('MEDIA_ACCESS_SETTINGS_INVALID'))
  const ims = { ...env, COMMUNITY_MEDIA_REVIEW_PROVIDER: 'ims', COMMUNITY_MEDIA_IMS_REGION: 'ap-shanghai', COMMUNITY_MEDIA_IMS_BIZ_TYPE: 'synthetic-biz', COMMUNITY_WECHAT_PUSH_TOKEN: '', COMMUNITY_WECHAT_PUSH_AES_KEY: '', COMMUNITY_MEDIA_REVIEW_URL_HOST: '' }
  assert.ok(inspect(ims).issues.includes('MEDIA_REVIEW_CONFIRMATIONS_MISSING'))
  ims.COMMUNITY_MEDIA_CAPABILITIES_JSON = JSON.stringify({ ...JSON.parse(ims.COMMUNITY_MEDIA_CAPABILITIES_JSON), imsTransportVerified: true })
  assert.equal(inspect(ims).status, 'configured-needs-platform-validation')
  const direct = settings(ims)
  delete direct.environmentVariables.COMMUNITY_MEDIA_IMS_RELAY_FUNCTION
  delete direct.environmentVariables.COMMUNITY_MEDIA_IMS_RELAY_SECRET
  assert.equal(inspectPlatformSettings(direct, 'synthetic-env').checks.find(row => row.name === 'media').status, 'configured-needs-platform-validation')
  const relay = { COMMUNITY_MEDIA_IMS_RELAY_FUNCTION: 'synthetic-relay', COMMUNITY_MEDIA_IMS_RELAY_SECRET: 'ab'.repeat(32), COMMUNITY_MEDIA_REVIEW_URL_HOST: env.COMMUNITY_MEDIA_REVIEW_URL_HOST }
  assert.equal(inspect({ ...ims, ...relay, COMMUNITY_MEDIA_IMS_BIZ_TYPE: '' }).status, 'configured-needs-platform-validation')
  for (const incomplete of [
    { ...relay, COMMUNITY_MEDIA_IMS_RELAY_FUNCTION: '' },
    { ...relay, COMMUNITY_MEDIA_IMS_RELAY_SECRET: '' },
    { ...relay, COMMUNITY_MEDIA_IMS_RELAY_SECRET: ' ' },
    { ...relay, COMMUNITY_MEDIA_IMS_RELAY_FUNCTION: 'invalid/name' },
    { ...relay, COMMUNITY_MEDIA_IMS_RELAY_SECRET: 'invalid' },
    { ...relay, COMMUNITY_MEDIA_REVIEW_URL_HOST: 'different-123.cos.ap-shanghai.myqcloud.com' },
  ]) {
    const result = inspect({ ...ims, ...incomplete })
    assert.equal(result.status, 'invalid')
    assert.deepEqual(result.issues, ['MEDIA_IMS_RELAY_SETTINGS_INVALID'])
    assert.equal(JSON.stringify(result).includes(relay.COMMUNITY_MEDIA_IMS_RELAY_SECRET), false)
  }
  assert.ok(inspect({ ...ims, COMMUNITY_MEDIA_IMS_BIZ_TYPE: '' }).issues.includes('MEDIA_IMS_SETTINGS_INVALID'))
  assert.ok(inspect({ ...ims, COMMUNITY_MEDIA_POLICY_JSON: JSON.stringify({ ...policy, maxBytes: 5_000_001 }) }).issues.includes('MEDIA_REVIEW_BYTE_LIMIT_EXCEEDED'))
  assert.ok(inspect({ ...ims, COMMUNITY_MEDIA_REVIEW_PROVIDER: 'unknown' }).issues.includes('MEDIA_REVIEW_PROVIDER_INVALID'))
  const template = { enabled: true, env: 'synthetic-env', appid: env.COMMUNITY_WECHAT_APP_ID, eventKind: 'post_comment', templateId: 'synthetic-template', version: 'v1', mode: 'once', pathPolicy: 'postDetail', fieldSchema: [{ key: 'thing1', source: 'commentLabel', maxLength: 20 }] }
  const subscriptions = { ...env, COMMUNITY_SUBSCRIPTIONS_ENABLED: '1', COMMUNITY_SUBSCRIPTION_ENV_ID: 'synthetic-env', COMMUNITY_SUBSCRIPTION_TEMPLATES_JSON: JSON.stringify([template]) }
  const checkSubscriptions = input => inspectPlatformSettings(settings(input), 'synthetic-env').checks.find(row => row.name === 'subscriptions')
  assert.equal(checkSubscriptions(subscriptions).status, 'configured-needs-platform-validation')
  assert.ok(checkSubscriptions({ ...subscriptions, COMMUNITY_SUBSCRIPTION_TEMPLATES_JSON: subscriptions.COMMUNITY_SUBSCRIPTION_TEMPLATES_JSON + ' '.repeat(17000) }).issues.includes('INVALID_STRUCTURED_CONFIGURATION'))
})

test('platform inspector recognizes task-only role bindings and the proposed WeChat field mappings', () => {
  const binding = { enabled: true, env: 'synthetic-env', appid: 'wx0000000000000001', version: 'v1', mode: 'once', pathPolicy: 'postDetail' }
  const fieldSchema = [
    { key: 'character_string1', source: 'taskReference', maxLength: 32 },
    { key: 'phrase3', source: 'taskStatus', maxLength: 5, values: { open: '待接单', in_progress: '进行中', cancelled: '已取消' } },
  ]
  const owner = { ...binding, eventKind: 'task_update', taskRole: 'owner', templateId: 'synthetic-owner-template', fieldSchema }
  const participant = { ...binding, eventKind: 'task_update', taskRole: 'participant', templateId: 'synthetic-participant-template', fieldSchema }
  const comment = { ...binding, eventKind: 'post_comment', templateId: 'synthetic-comment-template', fieldSchema: [
    { key: 'time3', source: 'occurredAt', maxLength: 16 },
    { key: 'thing9', source: 'commentLabel', maxLength: 20 },
  ] }
  const inspect = templates => inspectPlatformSettings(settings({
    COMMUNITY_SUBSCRIPTIONS_ENABLED: '1',
    COMMUNITY_SUBSCRIPTION_ENV_ID: binding.env,
    COMMUNITY_WECHAT_APP_ID: binding.appid,
    COMMUNITY_WECHAT_APP_SECRET: 'synthetic-secret',
    COMMUNITY_SUBSCRIPTION_TEMPLATES_JSON: JSON.stringify(templates),
  }), binding.env).checks.find(row => row.name === 'subscriptions')
  assert.equal(inspect([owner, participant]).status, 'configured-needs-platform-validation')
  assert.equal(inspect([owner, participant, comment]).status, 'configured-needs-platform-validation')
  assert.ok(inspect([owner, { ...participant, templateId: owner.templateId }]).issues.includes('INVALID_STRUCTURED_CONFIGURATION'))
})

test('CLI reads the disabled template without mutations and reports missing files without leaking path or values', () => {
  const script = path.join(root, 'scripts/inspect-platform-settings.mjs')
  const before = readFileSync(path.join(root, 'cloudbase/platform-runtime.example.json'))
  const good = spawnSync(process.execPath, [script, 'cloudbase/platform-runtime.example.json', 'synthetic-env'], { cwd: root, encoding: 'utf8' })
  assert.equal(good.status, 0)
  assert.equal(JSON.parse(good.stdout).approval, 'not-approved')
  assert.deepEqual(readFileSync(path.join(root, 'cloudbase/platform-runtime.example.json')), before)
  const privatePath = 'synthetic-sensitive-private-name-not-present.json'
  const bad = spawnSync(process.execPath, [script, privatePath, 'synthetic-env'], { cwd: root, encoding: 'utf8' })
  assert.equal(bad.status, 1)
  assert.equal((bad.stdout + bad.stderr).includes(privatePath), false)
  const secretValue = 'synthetic-hidden-value'.repeat(3)
  const result = inspectPlatformSettings(settings({ COMMUNITY_FEED_V2_KEY: secretValue }), 'synthetic-env')
  assert.equal(JSON.stringify(result).includes(secretValue), false)
})

test('unverified raw cloud moderation cannot be counted as a configured transport', () => {
  const inspect = env => inspectPlatformSettings(settings(env), 'synthetic-env').checks.find(row => row.name === 'text-moderation')
  assert.ok(inspect({ COMMUNITY_WECHAT_MODERATION_TRANSPORT: 'cloud' }).issues.includes('MODERATION_APP_ID_REQUIRED'))
  assert.ok(inspect({ COMMUNITY_WECHAT_MODERATION_TRANSPORT: 'unknown', COMMUNITY_WECHAT_APP_ID: 'wx0000000000000001' }).issues.includes('MODERATION_TRANSPORT_INVALID'))
  const unsupported = inspect({ COMMUNITY_WECHAT_MODERATION_TRANSPORT: 'cloud', COMMUNITY_WECHAT_APP_ID: 'wx0000000000000001' })
  assert.equal(unsupported.status, 'invalid')
  assert.ok(unsupported.issues.includes('MODERATION_TRANSPORT_INVALID'))
})

test('HTTPS rollback readiness cannot pass without its own credentials, including an omitted transport', () => {
  const inspect = env => inspectPlatformSettings(settings(env), 'synthetic-env').checks.find(row => row.name === 'text-moderation')
  const bound = { COMMUNITY_WECHAT_APP_ID: 'wx0000000000000001' }
  for (const transport of ['https', '']) {
    const missing = inspect({ ...bound, COMMUNITY_WECHAT_MODERATION_TRANSPORT: transport })
    assert.equal(missing.status, 'invalid')
    assert.ok(missing.issues.includes('MODERATION_APP_SECRET_REQUIRED'))
  }
  const active = inspect({ COMMUNITY_FEED_V2_ENABLED: '1' })
  assert.ok(active.issues.includes('MODERATION_APP_ID_REQUIRED'))
  assert.ok(active.issues.includes('MODERATION_APP_SECRET_REQUIRED'))
  const good = inspect({ ...bound, COMMUNITY_WECHAT_APP_SECRET: 'synthetic-secret' })
  assert.equal(good.status, 'configured-needs-platform-validation')
  assert.deepEqual(good.issues, [])
})
