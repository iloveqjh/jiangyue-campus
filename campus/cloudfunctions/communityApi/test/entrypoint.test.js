const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { pathToFileURL } = require('node:url')
const { runInNewContext } = require('node:vm')
const { createApi } = require('../lib/api')
const { createDatabase } = require('../lib/db')
const { createFeatures, createRequestFeatures, isPgMediaTrial, isPgTrialRuntime } = require('../lib/features')
const { PG_MEDIA_TRIAL_ENV } = require('../lib/media/pg-storage')
const { createStudentProvisioning } = require('../lib/student-records')
const { clean, hash, postInput } = require('../lib/validation')
const { memoryDb } = require('../test-support/memory-db')

function entrypoint(openid, { appId, db = memoryDb(), env = {}, moderation = { check: async () => 'pass' }, sdkDatabase, studentAccounts } = {}) {
  const rawDatabase = sdkDatabase ?? {}
  let initialization
  const cloud = {
    DYNAMIC_CURRENT_ENV: Symbol('current environment'),
    init: config => initialization = config,
    database: () => rawDatabase,
    getWXContext: () => ({ OPENID: openid, APPID: appId }),
  }
  const exported = {}
  runInNewContext(readFileSync(path.join(__dirname, '../index.js'), 'utf8'), {
    exports: exported,
    require(specifier) {
      if (specifier === 'node:process')
        return { env }
      if (specifier === 'wx-server-sdk')
        return cloud
      if (specifier === './lib/api')
        return { createApi: (database, options) => createApi(database, Object.assign(options, { studentAccounts })) }
      if (specifier === './lib/features')
        return { createRequestFeatures: options => createRequestFeatures({ ...options, env }), isPgMediaTrial, isPgTrialRuntime }
      if (specifier === './lib/db') {
        return { createDatabase: (source, options) => {
          assert.equal(source, rawDatabase)
          return sdkDatabase ? createDatabase(source, options) : db
        } }
      }
      if (specifier === './lib/moderation') {
        return { createWechatModeration: (source) => {
          assert.equal(source, cloud)
          return moderation
        } }
      }
      throw new Error(`Unexpected entrypoint dependency: ${specifier}`)
    },
  }, { filename: pathToFileURL(path.join(__dirname, '../index.js')).href })
  assert.equal(initialization.env, cloud.DYNAMIC_CURRENT_ENV)
  // SCF requires an async handler for return values. A regular function that
  // returns a Promise can finish without delivering that response to wx.cloud.
  async function invoke(event) {
    if (exported.main.constructor.name !== 'AsyncFunction')
      return null
    return exported.main(event)
  }
  return { db, invoke }
}

test('SCF async entry delivers the real API response using only trusted WX context', async () => {
  const { db, invoke } = entrypoint('synthetic-entry-owner')
  const response = await invoke({
    action: 'activateMyCommunityAccount',
    OPENID: 'synthetic-forged-owner',
    role: 'admin',
    input: { confirm: true, openid: 'synthetic-forged-owner', role: 'admin' },
  })
  assert.equal(response?.ok, true)
  assert.equal(response.data.role, 'user')
  assert.equal('openid' in response.data, false)
  assert.equal('_id' in response.data, false)
  const users = [...db.collections.get('users').values()]
  assert.equal(users.length, 1)
  assert.equal(users[0].openid, 'synthetic-entry-owner')
  assert.equal(users[0].role, 'user')
})

test('SCF entry rejects a forged identity when WX context is absent without creating data', async () => {
  const { db, invoke } = entrypoint(undefined)
  const response = await invoke({ action: 'bootstrapCurrentUser', openid: 'synthetic-forged-owner', role: 'admin' })
  assert.equal(response?.ok, false)
  assert.equal(response.error.code, 'UNAUTHORIZED')
  assert.equal(db.collections.size, 0)
})

test('public entry interprets the PG missing-document envelope using the runtime environment', async (t) => {
  t.mock.method(console, 'error', () => {})
  const missing = 'document.get:fail -501001 resource system error. Document not found'
  let reads = 0
  const sdkDatabase = {
    collection(name) {
      assert.equal(name, 'users')
      return {
        doc: () => ({
          async get() {
            reads++
            throw Object.assign(new Error(missing), { errCode: -501001, errMsg: missing })
          },
        }),
      }
    },
  }
  const cases = [
    [{ TCB_ENV: PG_MEDIA_TRIAL_ENV }, PG_MEDIA_TRIAL_ENV, 'ACCOUNT_REQUIRED'],
    [{ TCB_ENV: PG_MEDIA_TRIAL_ENV }, 'synthetic-wrong-media-env', 'ACCOUNT_REQUIRED'],
    [{ SCF_NAMESPACE: PG_MEDIA_TRIAL_ENV }, 'synthetic-wrong-media-env', 'ACCOUNT_REQUIRED'],
    [{ TCB_ENV: PG_MEDIA_TRIAL_ENV }, undefined, 'ACCOUNT_REQUIRED'],
    [{ TCB_ENV: 'synthetic-traditional-env', SCF_NAMESPACE: PG_MEDIA_TRIAL_ENV }, PG_MEDIA_TRIAL_ENV, 'INTERNAL_ERROR'],
  ]
  for (const [runtime, mediaEnv, expected] of cases) {
    const env = {
      ...runtime,
      COMMUNITY_MEDIA_STORAGE_MODE: mediaEnv ? 'pg-trial' : undefined,
      COMMUNITY_MEDIA_ENV_ID: mediaEnv,
    }
    const { invoke } = entrypoint('synthetic-unregistered-pg-entry', { env, sdkDatabase })
    assert.equal((await invoke({ action: 'bootstrapCurrentUser', input: {} })).error?.code, expected)
  }
  assert.equal(reads, cases.length)
})

test('optional action registrations match the existing media and subscription contracts', () => {
  const input = { db: memoryDb(), env: {} }
  const eager = createFeatures(input)
  const deferred = createRequestFeatures(input)
  assert.deepEqual(Object.keys(deferred.media.actions).sort(), Object.keys(eager.media.actions).sort())
  assert.deepEqual(Object.keys(deferred.subscriptions.actions).sort(), Object.keys(eager.subscriptions.actions).sort())
  assert.deepEqual(deferred.subscriptions.privacyStages, eager.subscriptions.privacyStages)
  for (const key of ['environment', 'policy', 'reviewProvider', 'capabilities'])
    assert.deepEqual(deferred.media[key], eager.media[key])
  assert.equal(deferred.media.objects, deferred.media.objects)
  assert.equal(deferred.subscriptions.isEnabled(), eager.subscriptions.isEnabled())
  assert.equal(deferred.profileSetupRequired, false)
  const withSetup = { ...input, env: { COMMUNITY_PROFILE_SETUP_REQUIRED: '1' } }
  assert.equal(createFeatures(withSetup).profileSetupRequired, true)
  assert.equal(createRequestFeatures(withSetup).profileSetupRequired, true)
})

test('the separate media callback preserves the original WeChat provider and cannot acknowledge an unconfigured push', async () => {
  const source = path.join(__dirname, '../media-webhook.js')
  for (const pgDocument of [false, true]) {
    const env = {
      COMMUNITY_MEDIA_REVIEW_PROVIDER: 'ims',
      ...(pgDocument && {
        TCB_ENV: PG_MEDIA_TRIAL_ENV,
        COMMUNITY_MEDIA_ENV_ID: PG_MEDIA_TRIAL_ENV,
        COMMUNITY_MEDIA_STORAGE_MODE: 'pg-trial',
      }),
    }
    const db = memoryDb()
    const exported = {}
    const cloud = {
      DYNAMIC_CURRENT_ENV: Symbol('fixture environment'),
      init: options => assert.equal(options.env, cloud.DYNAMIC_CURRENT_ENV),
      database: () => db,
    }
    const modules = {
      'wx-server-sdk': cloud,
      'node:process': { env },
      './lib/db': {
        createDatabase(raw, config) {
          assert.equal(raw, db)
          assert.equal(config.pgDocument, pgDocument)
          return db
        },
      },
      './lib/features': {
        isPgMediaTrial,
        createFeatures(options) {
          assert.equal(options.env.COMMUNITY_MEDIA_REVIEW_PROVIDER, 'wechat')
          return createFeatures(options)
        },
      },
      './lib/platform/webhook': require('../lib/platform/webhook'),
    }
    runInNewContext(readFileSync(source, 'utf8'), { exports: exported, require: key => modules[key] }, { filename: pathToFileURL(source).href })
    assert.equal(env.COMMUNITY_MEDIA_REVIEW_PROVIDER, 'ims')
    const result = await exported.main({ httpMethod: 'POST', body: 'synthetic event' })
    assert.equal(result.statusCode, 503)
    assert.equal(result.body, 'unavailable')
    assert.equal(result.headers['cache-control'], 'no-store')
  }
})

test('a media initialization failure is isolated after routing and trusted identity', async (t) => {
  t.mock.method(console, 'error', () => {})
  let mediaStarts = 0
  let subscriptionStarts = 0
  let assistantStarts = 0
  const texts = []
  const env = {
    TCB_ENV: PG_MEDIA_TRIAL_ENV,
    COMMUNITY_MEDIA_STORAGE_MODE: 'pg-trial',
    COMMUNITY_MEDIA_ENV_ID: 'synthetic-wrong-media-env',
    get COMMUNITY_MEDIA_CAPABILITIES_JSON() {
      mediaStarts++
      return '{}'
    },
    get COMMUNITY_SUBSCRIPTION_TEMPLATES_JSON() {
      subscriptionStarts++
      return '[]'
    },
    get CAMPUS_ASSISTANT_AGENT_SOURCES() {
      assistantStarts++
      return '{}'
    },
  }
  const studentAccounts = { schoolId: 'synthetic-entry-school', appId: 'wx0000000000000001', lookupKey: 'synthetic-entry-school-key-for-test-only' }
  const actor = 'synthetic-entry-student'
  const { db, invoke } = entrypoint(actor, {
    appId: studentAccounts.appId,
    env,
    studentAccounts,
    moderation: { check: async ({ kind, content, openid }) => {
      texts.push({ kind, content, openid })
      return content === 'Rejected synthetic text' ? 'risky' : 'pass'
    } },
  })
  const call = (action, input) => invoke({ action, input })
  const other = entrypoint(undefined, { db, env, studentAccounts })
  for (const action of [null, 'constructor', '__proto__', 'unknownAction'])
    assert.equal((await call(action)).error.code, 'INVALID_INPUT')
  for (const action of ['getMediaCapabilities', 'listMaterials', 'askCampusAgent', 'getMyTimetable'])
    assert.equal((await other.invoke({ action, input: { termId: 'synthetic-term' }, OPENID: actor, APPID: studentAccounts.appId })).error.code, 'UNAUTHORIZED')
  assert.equal(mediaStarts, 0)

  const school = createStudentProvisioning(db, studentAccounts)
  const student = { studentRef: 'demo-a', studentNumber: '000A', name: 'Synthetic Student', initialPassword: 'Synthetic-initial-pass', termId: 'synthetic-term', eligibleUntil: Date.now() + 60_000 }
  const { grantId } = await school.provisionStudent(student)
  const timestamp = new Date().toISOString()
  const publication = { state: 'ready', revision: 1, termId: student.termId, sourceExportedAt: timestamp, verifiedAt: timestamp, publishedAt: timestamp, items: [{ courseCode: 'TEST-01', courseName: 'Synthetic Lesson', weekday: 2, sections: [1], weeks: [1], room: null }] }
  await school.publishTimetable({ studentRef: student.studentRef, termId: student.termId, grantId, publication })
  const session = await call('activateStudentAccount', { name: student.name, studentNumber: student.studentNumber, initialPassword: student.initialPassword, newPassword: 'Synthetic-personal-pass' })
  assert.equal(session.ok, true)
  const timetable = { sessionToken: session.data.token, termId: student.termId }
  assert.deepEqual((await call('getMyTimetable', timetable)).data, publication)
  await db.set('materials', 'synthetic-desk', { kind: 'service', state: 'published', revision: 1, content: { name: 'Synthetic desk' }, createdAt: 1 })
  assert.equal((await call(' listMaterials ', { materialSchema: 2 })).data.items[0].id, 'synthetic-desk')
  assert.equal((await call('getMaterial', { materialId: 'synthetic-desk', materialSchema: 2 })).data.material.content.name, 'Synthetic desk')
  assert.equal((await call('activateMyCommunityAccount', { confirm: true })).ok, true)
  assert.equal((await call('getOwnDataDeletionStatus')).data.status, 'active')
  assert.deepEqual([mediaStarts, subscriptionStarts, assistantStarts], [0, 0, 0])

  const mediaError = await call('getMediaCapabilities')
  assert.equal(mediaError.ok, false)
  assert.deepEqual({ ...mediaError.error }, { code: 'INTERNAL_ERROR', message: '\u670D\u52A1\u6682\u4E0D\u53EF\u7528\u3002' })
  assert.deepEqual([mediaStarts, subscriptionStarts, assistantStarts], [1, 0, 0])

  const publish = (clientRequestId, content, media) => call('createPost', { category: 'dynamic', clientRequestId, content, ...media })
  const first = await publish('text-1', 'Synthetic text')
  const second = await publish('text-2', 'Explicitly no images', { mediaAssetIds: [] })
  assert.ok(first.ok && second.ok)
  assert.equal((await publish('text-3', 'Rejected synthetic text')).error.code, 'CONTENT_REJECTED')
  assert.equal((await publish('text-4', 'Malformed attachment', { mediaAssetIds: {} })).error.code, 'INVALID_INPUT')
  assert.equal((await call('deletePost', { postId: second.data.id })).ok, true)
  assert.deepEqual((await call('getMyTimetable', timetable)).data, publication)
  assert.equal((await call('listMaterials')).data.items[0].id, 'synthetic-desk')
  assert.deepEqual([mediaStarts, subscriptionStarts, assistantStarts], [1, 0, 0])

  const previousPost = await db.get('posts', first.data.id)
  const previousInput = { category: 'dynamic', content: 'Previously published synthetic photo', mediaAssetIds: ['old-image'] }
  const replayId = 'previous-publish'
  const replayKey = `req_${hash(previousPost.authorUserId, 'post', replayId)}`
  const digest = hash(clean({ ...postInput(previousInput), mediaAssetIds: previousInput.mediaAssetIds }))
  await db.set('posts', 'old-photo-post', { ...previousPost, ...previousInput })
  await db.set('requests', replayKey, { ownerUserId: previousPost.authorUserId, kind: 'post', digest, result: 'old-photo-post' })
  assert.equal((await publish(replayId, previousInput.content, { mediaAssetIds: previousInput.mediaAssetIds })).data.id, 'old-photo-post')
  assert.equal((await call('getPost', { postId: 'old-photo-post' })).data.id, 'old-photo-post')
  assert.equal(mediaStarts, 1)

  const photo = await publish('photo-1', 'New synthetic photo', { mediaAssetIds: ['new-image'] })
  assert.equal(photo.error.code, 'INTERNAL_ERROR')
  assert.equal(await db.get('requests', `req_${hash(previousPost.authorUserId, 'post', 'photo-1')}`), undefined)
  assert.equal(await db.count('posts', { content: 'New synthetic photo' }), 0)
  assert.deepEqual(texts.map(({ content }) => content), ['Synthetic text', 'Explicitly no images', 'Rejected synthetic text', 'New synthetic photo'])
  assert.ok(texts.every(({ kind, openid }) => kind === 'post' && openid === actor))
  const peer = entrypoint('synthetic-peer', { db, env })
  assert.ok((await peer.invoke({ action: 'activateMyCommunityAccount', input: { confirm: true } })).ok)
  assert.ok((await peer.invoke({ action: 'createPrivateComment', input: { postId: first.data.id, content: 'Private synthetic reply', clientRequestId: 'private-1' } })).ok)
  assert.equal(subscriptionStarts, 0)
  assert.ok((await peer.invoke({ action: 'createComment', input: { postId: first.data.id, content: 'Public synthetic reply', clientRequestId: 'public-1' } })).ok)
  assert.equal((await call('listNotifications')).data.unreadCount, 2)
  assert.equal((await call('askCampusAgent', { question: 'Synthetic public question?' })).data.mode, 'lookup')
  const feedback = await call('submitProductFeedback', {
    category: 'bug',
    content: '隔离合成反馈，核对公共入口。',
    sourcePage: '/pages/profile',
    appVersion: '2.0.0',
    clientRequestId: 'synthetic-entry-feedback',
  })
  assert.equal(feedback.ok, true)
  assert.equal((await call('getProductFeedback', { feedbackId: feedback.data.id })).data.content, '隔离合成反馈，核对公共入口。')
  assert.deepEqual([mediaStarts, subscriptionStarts, assistantStarts], [2, 1, 1])
  assert.equal((await call('reserveMediaUpload', { requestId: 'synthetic-reserve', mime: 'image/png', bytes: 100 })).error.code, 'INTERNAL_ERROR')
  assert.equal((await call('readMediaFirstChunk', { postId: 'old-photo-post', assetId: 'old-image', variant: 'preview' })).error.code, 'INTERNAL_ERROR')
})

test('media initialization failure never remaps or advances an existing privacy cursor', async (t) => {
  t.mock.method(console, 'error', () => {})
  const { db, invoke } = entrypoint('synthetic-erasure-owner', { env: { COMMUNITY_MEDIA_STORAGE_MODE: 'pg-trial' } })
  assert.ok((await invoke({ action: 'activateMyCommunityAccount', input: { confirm: true } })).ok)
  const [user] = db.collections.get('users').values()
  const deletion = { stage: 11, processed: 4, after: 'asset-0' }
  await db.set('users', user._id, { ...user, deletion })
  const asset = { id: 'asset-1', owner: { userId: user.publicUserId }, state: 'attached' }
  await db.set('media_assets', asset.id, asset)

  assert.equal((await invoke({ action: 'getOwnDataDeletionStatus' })).data.stage, 'media_assets')
  assert.equal((await invoke({ action: 'processOwnDataDeletion' })).error.code, 'INTERNAL_ERROR')
  assert.deepEqual((await db.get('users', user._id)).deletion, deletion)
  assert.deepEqual(await db.get('media_assets', asset.id), { _id: asset.id, ...asset })

  const later = { stage: 18, processed: 7 }
  await db.set('users', user._id, { ...user, deletion: later })
  await db.set('subscription_intents', 'old-intent', { recipientUserId: user.publicUserId })
  assert.equal((await invoke({ action: 'getOwnDataDeletionStatus' })).data.stage, 'subscription_intents')
  assert.equal((await invoke({ action: 'processOwnDataDeletion' })).data.stage, 'subscription_outbox')
  assert.equal(await db.get('subscription_intents', 'old-intent'), undefined)
  assert.equal((await db.get('users', user._id)).deletion.stage, 19)
})
