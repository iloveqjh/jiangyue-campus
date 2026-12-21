const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const process = require('node:process')
const { test } = require('node:test')
const { createDatabase } = require('../lib/db')
const { createFeatures, isPgMediaTrial, isPgTrialRuntime } = require('../lib/features')
const { PG_MEDIA_TRIAL_ENV } = require('../lib/media/pg-storage')
const { memoryDb } = require('../test-support/memory-db')
const { policy } = require('./media-runtime-fixture')

test('PG trial assembly refuses to point any other runtime environment at the trial media store', () => {
  const requested = { COMMUNITY_MEDIA_STORAGE_MODE: 'pg-trial', COMMUNITY_MEDIA_ENV_ID: PG_MEDIA_TRIAL_ENV }
  assert.equal(isPgMediaTrial({ ...requested, TCB_ENV: PG_MEDIA_TRIAL_ENV }), true)
  assert.equal(isPgMediaTrial({ ...requested, SCF_NAMESPACE: PG_MEDIA_TRIAL_ENV }), true)
  for (const env of [requested, { ...requested, TCB_ENV: 'another-environment', SCF_NAMESPACE: PG_MEDIA_TRIAL_ENV }]) {
    assert.equal(isPgMediaTrial(env), false)
    assert.throws(() => createFeatures({ db: memoryDb(), env }), /PG_MEDIA_TRIAL_ENV_MISMATCH/)
  }
})

test('the PG trial runtime recognizes only the exact PG missing-record envelope with wrong media settings', async () => {
  const env = { SCF_NAMESPACE: PG_MEDIA_TRIAL_ENV, COMMUNITY_MEDIA_STORAGE_MODE: 'pg-trial', COMMUNITY_MEDIA_ENV_ID: 'wrong-synthetic-media-env' }
  assert.equal(isPgTrialRuntime(env), true)
  assert.equal(isPgMediaTrial(env), false)
  assert.throws(() => createFeatures({ db: memoryDb(), env }), /PG_MEDIA_TRIAL_ENV_MISMATCH/)

  const missing = { errCode: -501001, errMsg: 'document.get:fail -501001 resource system error. Document not found' }
  let failure = missing
  const raw = {
    collection: () => ({ doc: () => ({ get: async () => { throw failure } }) }),
    runTransaction: callback => callback(raw),
  }
  const trial = createDatabase(raw, { pgDocument: isPgTrialRuntime(env) })
  assert.equal(await trial.get('requests', 'synthetic-empty'), undefined)
  assert.equal(await trial.transaction(tx => tx.get('requests', 'synthetic-empty')), undefined)

  const other = createDatabase(raw, { pgDocument: isPgTrialRuntime({ ...env, TCB_ENV: 'other-synthetic-runtime' }) })
  await assert.rejects(other.get('requests', 'synthetic-empty'), error => error === missing)
  for (const unrelated of [
    { ...missing, errCode: -502005 },
    { ...missing, errMsg: `${missing.errMsg} (transport failure)` },
    { ...missing, errMsg: 'document.get:fail -501001 resource system error' },
  ]) {
    failure = unrelated
    await assert.rejects(trial.transaction(tx => tx.get('requests', 'synthetic-empty')), error => error === unrelated)
  }
})

test('production capability refuses a byte policy larger than its real WeChat reviewer can accept', () => {
  const names = ['TENCENTCLOUD_SECRETID', 'TENCENTCLOUD_SECRETKEY', 'TENCENTCLOUD_SESSIONTOKEN']
  const previous = names.map(name => process.env[name])
  names.forEach(name => process.env[name] = 'synthetic-role-credential')
  try {
    const env = {
      COMMUNITY_MEDIA_ENV_ID: 'isolated',
      COMMUNITY_MEDIA_COS_BUCKET: 'synthetic-123',
      COMMUNITY_MEDIA_COS_REGION: 'ap-shanghai',
      COMMUNITY_MEDIA_FILE_ID_PREFIX: 'cloud://isolated.synthetic-123/',
      COMMUNITY_MEDIA_REVIEW_URL_HOST: 'synthetic-123.cos.ap-shanghai.myqcloud.com',
      COMMUNITY_WECHAT_APP_ID: 'wx0000000000000001',
      COMMUNITY_WECHAT_APP_SECRET: 'synthetic-secret',
      COMMUNITY_WECHAT_PUSH_TOKEN: 'synthetic-token',
      COMMUNITY_WECHAT_PUSH_AES_KEY: Buffer.alloc(32, 7).toString('base64').slice(0, -1),
      COMMUNITY_MEDIA_CAPABILITIES_JSON: JSON.stringify({ upload: true, review: true, privateNamespaceConfirmed: true, reviewTransportVerified: true, versionedStorageVerified: true, lifecycleVerified: true }),
    }
    const noIO = () => {
      throw new Error('No external I/O allowed')
    }
    const cloud = { uploadFile: noIO, downloadFile: noIO }
    const configured = maxBytes => createFeatures({ db: memoryDb(), cloud, env: { ...env, COMMUNITY_MEDIA_POLICY_JSON: JSON.stringify({ ...policy, maxBytes }) } }).media.clientPolicy()
    assert.equal(configured(10_000_000).upload, true)
    assert.equal(configured(10 * 1024 * 1024).upload, false)
  }
  finally {
    names.forEach((name, index) => previous[index] === undefined ? delete process.env[name] : process.env[name] = previous[index])
  }
})

test('empty IMS relay settings preserve direct review and an invalid requested relay disables review and upload', (t) => {
  for (const name of ['TENCENTCLOUD_SECRETID', 'TENCENTCLOUD_SECRETKEY', 'TENCENTCLOUD_SESSIONTOKEN']) {
    const previous = process.env[name]
    t.after(() => previous === undefined ? delete process.env[name] : process.env[name] = previous)
    process.env[name] = 'synthetic-role-credential'
  }
  const env = {
    COMMUNITY_MEDIA_ENV_ID: 'isolated',
    COMMUNITY_MEDIA_COS_BUCKET: 'synthetic-123',
    COMMUNITY_MEDIA_COS_REGION: 'ap-shanghai',
    COMMUNITY_MEDIA_FILE_ID_PREFIX: 'cloud://isolated.synthetic-123/',
    COMMUNITY_MEDIA_REVIEW_PROVIDER: 'ims',
    COMMUNITY_MEDIA_IMS_REGION: 'ap-shanghai',
    COMMUNITY_MEDIA_IMS_BIZ_TYPE: 'synthetic-ims',
    COMMUNITY_MEDIA_CAPABILITIES_JSON: JSON.stringify({ upload: true, review: true, privateNamespaceConfirmed: true, imsTransportVerified: true, versionedStorageVerified: true, lifecycleVerified: true }),
    COMMUNITY_MEDIA_POLICY_JSON: JSON.stringify({ ...policy, environmentDailyUploads: 10 }),
  }
  const noIO = t.mock.fn(() => assert.fail('No cloud I/O allowed'))
  const cloud = { callFunction: noIO, uploadFile: noIO, downloadFile: noIO }
  const capabilities = overrides => createFeatures({ db: memoryDb(), cloud, env: { ...env, ...overrides } }).media.capabilities
  assert.equal(capabilities({ COMMUNITY_MEDIA_POLICY_JSON: JSON.stringify(policy) }).upload, false)
  assert.equal(capabilities({ COMMUNITY_MEDIA_POLICY_JSON: JSON.stringify({ ...policy, environmentDailyImsReviews: 2 }) }).upload, true)
  const blank = { COMMUNITY_MEDIA_IMS_RELAY_FUNCTION: '', COMMUNITY_MEDIA_IMS_RELAY_SECRET: '' }
  const relay = {
    COMMUNITY_MEDIA_IMS_RELAY_FUNCTION: 'synthetic-relay',
    COMMUNITY_MEDIA_IMS_RELAY_SECRET: 'ab'.repeat(32),
    COMMUNITY_MEDIA_REVIEW_URL_HOST: 'synthetic-123.cos.ap-shanghai.myqcloud.com',
  }
  for (const input of [{}, blank, { ...relay, COMMUNITY_MEDIA_IMS_BIZ_TYPE: '' }]) {
    const result = capabilities(input)
    assert.equal(result.review, true)
    assert.equal(result.upload, true)
  }
  for (const input of [
    { ...relay, COMMUNITY_MEDIA_IMS_RELAY_FUNCTION: undefined },
    { ...relay, COMMUNITY_MEDIA_IMS_RELAY_SECRET: '' },
    { ...relay, COMMUNITY_MEDIA_IMS_RELAY_FUNCTION: ' ' },
    { ...relay, COMMUNITY_MEDIA_IMS_RELAY_SECRET: 'invalid' },
    { ...relay, COMMUNITY_MEDIA_REVIEW_URL_HOST: 'different-123.cos.ap-shanghai.myqcloud.com' },
  ]) {
    const result = capabilities(input)
    assert.equal(result.review, false)
    assert.equal(result.upload, false)
  }
  assert.equal(noIO.mock.callCount(), 0)
})
