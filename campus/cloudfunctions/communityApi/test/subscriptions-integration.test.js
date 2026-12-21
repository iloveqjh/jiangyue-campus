const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { createHmac } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { createRequire } = require('node:module')
const test = require('node:test')
const { runInNewContext } = require('node:vm')
const { createApi } = require('../lib/api')
const { userKey } = require('../lib/auth')
const { createRequestFeatures } = require('../lib/features')
const { PG_MEDIA_TRIAL_ENV } = require('../lib/media/pg-storage')
const { createSubscriptionIntegration, readSubscriptionConfig } = require('../lib/subscriptions/integration')
const { createRegistry } = require('../lib/subscriptions/registry')
const { createSubscriptionWorkerHandler } = require('../lib/subscriptions/trigger')
const { createWechatRawClient, createWechatSubscriptionSender, readWechatJson } = require('../lib/subscriptions/wechat-client')
const { memoryDb } = require('../test-support/memory-db')

const appId = 'synthetic-app'
const environment = 'synthetic-env'
const commentTemplate = { enabled: true, env: environment, appid: appId, eventKind: 'post_comment', templateId: 'synthetic-comment-template', mode: 'once', version: 'v1', pathPolicy: 'postDetail', fieldSchema: [{ key: 'thing1', source: 'commentLabel', maxLength: 20 }] }
const taskTemplate = { ...commentTemplate, eventKind: 'task_update', templateId: 'synthetic-task-template', fieldSchema: [{ key: 'phrase1', source: 'taskStatus', maxLength: 5, values: { confirming: '等待确认', in_progress: '正在协助', completed: '已完成', cancelled: '已取消', open: '等待协助', awaiting_completion: '等待验收' } }] }
const taskRoleTemplates = ['owner', 'participant'].map(taskRole => ({
  ...taskTemplate,
  taskRole,
  templateId: `synthetic-task-${taskRole}`,
  fieldSchema: [
    { key: 'character_string1', source: 'taskReference', maxLength: 32 },
    { ...taskTemplate.fieldSchema[0], key: 'phrase3' },
  ],
}))
function ok(result) {
  assert.equal(result.ok, true, JSON.stringify(result))
  return result.data
}

async function fixture(category = 'dynamic', { templates = [commentTemplate, taskTemplate], application = appId, scopeEnvironment = environment, automatic = false, enabled = true, dispatchEnabled = true, sendReply = () => ({ kind: 'accepted', code: 0 }) } = {}) {
  const db = memoryDb()
  let time = 1_800_000_000_000
  const sent = []
  const integration = createSubscriptionIntegration(db, {
    enabled,
    dispatchEnabled,
    environment: scopeEnvironment,
    appId: application,
    templates,
    now: () => time,
    send: async (message) => {
      sent.push(message)
      return sendReply(message)
    },
    listDue: async (status, until, limit) => [...(db.collections.get('subscription_outbox')?.values() || [])]
      .filter(row => row.status === status && row.nextAttemptAt <= until)
      .slice(0, limit)
      .map(row => row._id),
  })
  const api = createApi(db, { now: () => time, moderation: { check: async () => 'pass' }, ...(automatic && { subscriptions: integration }) })
  const call = (who, action, input = {}) => api({ action, input }, who)
  const users = {}
  for (const who of ['owner', 'writer', 'other']) {
    ok(await call(who, 'activateMyCommunityAccount', { confirm: true }))
    users[who] = await db.get('users', userKey(who))
  }
  const post = ok(await call('owner', 'createPost', { category, content: '合成业务帖子', clientRequestId: 'post' }))
  async function consent(who = 'owner', eventKind = 'post_comment', postId = post.id) {
    const scope = { eventKind, postId }
    const { challenge } = await integration.actions.prepareSubscription(scope, users[who])
    assert.ok(challenge)
    assert.equal((await integration.actions.recordSubscription({ ...scope, nonce: challenge.nonce, outcome: 'accept' }, users[who])).status, 'recorded')
  }
  async function comment(audience = 'public', postId = post.id, clientRequestId = 'comment') {
    time++
    const created = ok(await call('writer', audience === 'private' ? 'createPrivateComment' : 'createComment', { postId, content: '合成回应', audience, clientRequestId }))
    const notice = [...db.collections.get('notifications').values()].find(row => row.commentId === created.id)
    return { created, notice }
  }
  const metadata = { recipientAccountKey: users.owner._id, actorAccountKey: users.writer._id, postAuthorAccountKey: users.owner._id }
  return { db, call, users, post, sent, integration, consent, comment, metadata, advance: () => time++ }
}

test('subscription status API scopes revocation rights to the account that consented', async () => {
  const f = await fixture('dynamic', { automatic: true })
  const scope = { postId: f.post.id, eventKind: 'post_comment' }
  await f.consent()
  assert.deepEqual(ok(await f.call('owner', 'getSubscriptionStatus', scope)), { status: 'available', canRevoke: true })
  assert.deepEqual(ok(await f.call('other', 'getSubscriptionStatus', scope)), { status: 'available', canRevoke: false })
  assert.equal(f.sent.length, 0)
})

test('D real integration: defaults and malformed optional configuration keep prior business independent', async () => {
  const db = new Proxy({}, { get() {
    throw new Error('disabled feature must not access storage')
  } })
  const integration = createSubscriptionIntegration(db)
  assert.equal(integration.isEnabled(), false)
  assert.deepEqual(await integration.actions.prepareSubscription({}, {}), { status: 'unavailable' })
  assert.deepEqual(await integration.actions.getSubscriptionStatus({}, {}), { status: 'unavailable' })
  assert.equal(await integration.enqueueNotification({}, {}), false)
  assert.deepEqual(await integration.drain(), {})
  const config = readSubscriptionConfig({ COMMUNITY_SUBSCRIPTIONS_ENABLED: '1', COMMUNITY_SUBSCRIPTION_TEMPLATES_JSON: '{' })
  assert.equal(config.enabled, false)
  assert.deepEqual(config.templates, [])
})

test('D real integration: a real API comment notification resolves server identities and sends one minimal payload', async () => {
  const f = await fixture('dynamic', { automatic: true })
  await f.consent()
  const { notice } = await f.comment()
  assert.deepEqual(notice.subscriptionComment, { pending: true, recipientAccountKey: f.users.owner._id, actorAccountKey: f.users.writer._id })
  assert.equal(await f.db.count('subscription_outbox', {}), 0)
  assert.deepEqual(await f.integration.drain(), { accepted: 1 })
  assert.deepEqual(await f.integration.drain(), {})
  assert.equal(f.sent.length, 1)
  assert.equal(f.sent[0].touser, f.users.owner.openid)
  assert.deepEqual(f.sent[0].data, { thing1: { value: '有新的评论' } })
  assert.doesNotMatch(JSON.stringify(f.sent), /合成回应|合成业务帖子|AccountKey|secret/)
})

test('subscription configuration uses the current cloud environment independently of the WeChat AppID', () => {
  const flags = { COMMUNITY_SUBSCRIPTIONS_ENABLED: '1', COMMUNITY_SUBSCRIPTION_DISPATCH_ENABLED: '1', COMMUNITY_WECHAT_APP_ID: appId }
  for (const [runtime, configured, expected, enabled] of [
    [{ TCB_ENV: environment }, environment, environment, true],
    [{ SCF_NAMESPACE: environment }, undefined, environment, true],
    [{ TCB_ENV: environment, SCF_NAMESPACE: 'another-namespace' }, undefined, environment, true],
    [{ TCB_ENV: environment }, 'other-environment', 'other-environment', false],
    [{ SCF_NAMESPACE: environment }, 'other-environment', 'other-environment', false],
    [{}, environment, environment, false],
  ]) {
    const config = readSubscriptionConfig({ ...flags, ...runtime, COMMUNITY_SUBSCRIPTION_ENV_ID: configured })
    assert.equal(config.environment, expected)
    assert.equal(config.appId, appId)
    assert.equal(config.enabled, enabled)
    assert.equal(config.dispatchEnabled, enabled)
  }
})

test('the public request path with a foreign subscription environment still commits the comment and inbox together', async () => {
  const f = await fixture()
  const env = {
    TCB_ENV: PG_MEDIA_TRIAL_ENV,
    COMMUNITY_SUBSCRIPTIONS_ENABLED: '1',
    COMMUNITY_SUBSCRIPTION_ENV_ID: environment,
    COMMUNITY_SUBSCRIPTION_TEMPLATES_JSON: JSON.stringify([{ ...commentTemplate, appid: 'wx0000000000000000' }]),
    COMMUNITY_WECHAT_APP_ID: 'wx0000000000000000',
    COMMUNITY_WECHAT_APP_SECRET: 'synthetic-app-key-for-tests-only',
  }
  const moderation = { check: async () => 'pass' }
  const api = createApi(f.db, { ...createRequestFeatures({ db: f.db, env, moderation }), now: () => 1_800_000_000_001 })
  const call = (who, action, input = {}) => api({ action, input }, who)
  const scope = { eventKind: 'post_comment', postId: f.post.id }
  assert.deepEqual(ok(await call('owner', 'prepareSubscription', scope)), { status: 'unavailable' })
  const comment = ok(await call('writer', 'createComment', { postId: f.post.id, content: '合成回应', clientRequestId: 'comment' }))
  const inbox = ok(await call('owner', 'listNotifications'))
  assert.equal(inbox.items.length, 1)
  assert.equal(inbox.items[0].commentId, comment.id)
  const notice = await f.db.get('notifications', inbox.items[0].id)
  assert.equal(notice.subscriptionComment, undefined)
  assert.equal(await f.db.count('subscription_outbox', {}), 0)
})

async function checkAuthenticatedPgWorker(t, scopeEnvironment) {
  const sameEnvironment = scopeEnvironment === PG_MEDIA_TRIAL_ENV
  const application = 'wx0000000000000000'
  const templates = [{ ...commentTemplate, env: scopeEnvironment, appid: application }]
  const f = await fixture('dynamic', { application, scopeEnvironment, automatic: true, templates })
  await f.consent()
  const { notice } = await f.comment()
  assert.equal(notice.subscriptionComment.pending, true)

  let now = 1_800_000_000_010
  t.mock.method(Date, 'now', () => now)
  const warnings = t.mock.method(console, 'warn', () => {})
  const fetch = t.mock.method(globalThis, 'fetch', async (url, request) => {
    const endpoint = new URL(url)
    assert.equal(endpoint.origin, 'https://api.weixin.qq.com')
    if (endpoint.pathname === '/cgi-bin/stable_token')
      return Response.json({ access_token: 'synthetic-worker-token', expires_in: 7200 })
    assert.equal(endpoint.pathname, '/cgi-bin/message/subscribe/send')
    const message = JSON.parse(request.body)
    assert.equal(message.touser, f.users.owner.openid)
    assert.equal(message.template_id, templates[0].templateId)
    return Response.json({ errcode: 0 })
  })
  const rawDb = {
    command: { lte: value => value },
    collection(name) {
      assert.equal(name, 'subscription_outbox')
      return {
        where({ status, nextAttemptAt }) {
          const query = {
            orderBy: () => query,
            limit: limit => ({ get: async () => ({
              data: [...f.db.collections.get(name).values()]
                .filter(row => row.status === status && row.nextAttemptAt <= nextAttemptAt)
                .slice(0, limit),
            }) }),
          }
          return query
        },
      }
    },
  }

  const job = [PG_MEDIA_TRIAL_ENV, 'synthetic-worker', 'synthetic-timer']
  const secret = 'synthetic-worker-trigger-key-for-tests-only'
  const context = { namespace: job[0], function_name: job[1], request_id: 'synthetic-runtime' }
  const authorization = createHmac('sha256', secret).update(JSON.stringify(job)).digest('hex')
  const tick = () => ({ Type: 'Timer', TriggerName: job[2], Time: new Date(now).toISOString(), Message: JSON.stringify({ authorization }) })
  let mediaStarts = 0
  const env = {
    TCB_ENV: job[0],
    COMMUNITY_WORKER_ENABLED: '1',
    COMMUNITY_WORKER_INTERNAL_ONLY_CONFIRMED: '1',
    COMMUNITY_INTERNAL_ENV_ID: job[0],
    COMMUNITY_WORKER_FUNCTION_NAME: job[1],
    COMMUNITY_WORKER_TRIGGER_NAME: job[2],
    COMMUNITY_WORKER_SECRET: secret,
    COMMUNITY_MEDIA_CLEANUP_MODE: 'apply',
    COMMUNITY_MEDIA_CLEANUP_STOP: '0',
    COMMUNITY_MEDIA_STORAGE_MODE: 'pg-trial',
    COMMUNITY_MEDIA_ENV_ID: 'wrong-synthetic-media-env',
    get COMMUNITY_MEDIA_CAPABILITIES_JSON() {
      mediaStarts++
      return '{"upload":true,"access":true,"review":true}'
    },
    COMMUNITY_SUBSCRIPTIONS_ENABLED: '1',
    COMMUNITY_SUBSCRIPTION_DISPATCH_ENABLED: '1',
    COMMUNITY_SUBSCRIPTION_TEMPLATES_JSON: JSON.stringify(templates),
    COMMUNITY_SUBSCRIPTION_ENV_ID: scopeEnvironment,
    COMMUNITY_WECHAT_APP_ID: application,
    COMMUNITY_WECHAT_APP_SECRET: 'synthetic-app-key-for-tests-only',
  }

  let wxContext = { OPENID: 'synthetic-client' }
  const cloud = { init() {}, database: () => rawDb, getWXContext: () => wxContext }
  const entry = require.resolve('../worker')
  const requireFromWorker = createRequire(entry)
  const exported = {}
  runInNewContext(readFileSync(entry, 'utf8'), {
    console,
    exports: exported,
    require(name) {
      if (name === 'node:process')
        return { env }
      if (name === 'wx-server-sdk')
        return cloud
      if (name === './lib/db') {
        return { createDatabase: (source, { pgDocument }) => {
          assert.equal(source, rawDb)
          assert.equal(pgDocument, true)
          return f.db
        } }
      }
      return requireFromWorker(name)
    },
  }, { filename: entry })

  await assert.rejects(async () => exported.main(tick(), context), { code: 'FORBIDDEN' })
  wxContext = {}
  await assert.rejects(async () => exported.main({ ...tick(), Message: '{}' }, context), { code: 'FORBIDDEN' })
  assert.equal(mediaStarts, 0)
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(await f.db.count('subscription_outbox', {}), 0)

  const result = await exported.main(tick(), context)
  assert.equal(result.status, 'completed')
  assert.equal(result.mediaReport.mode, 'apply')
  assert.equal(result.mediaReport.status, 'retry')
  assert.equal(mediaStarts, 1)
  assert.equal(warnings.mock.calls[0].arguments[1].subscriptionCounts.accepted, sameEnvironment ? 1 : undefined)
  assert.deepEqual((await f.db.get('notifications', notice._id)).subscriptionComment, sameEnvironment ? undefined : notice.subscriptionComment)
  const outboxRows = await f.db.scan('subscription_outbox')
  assert.deepEqual(outboxRows.map(row => [row.status, row.attempts]), sameEnvironment ? [['accepted', 1]] : [])
  assert.ok([...f.db.collections.keys()].every(name => !name.startsWith('media_')))

  assert.equal((await exported.main(tick(), context)).status, 'duplicate')
  now += 60_000
  assert.equal((await exported.main(tick(), context)).mediaReport.status, 'retry')
  assert.equal(mediaStarts, 2)
  assert.deepEqual(fetch.mock.calls.map(call => new URL(call.arguments[0]).pathname), sameEnvironment
    ? ['/cgi-bin/stable_token', '/cgi-bin/message/subscribe/send']
    : [])
}

test('the authenticated worker entry sends one authorized comment reminder with invalid PG media configuration', async (t) => {
  await checkAuthenticatedPgWorker(t, PG_MEDIA_TRIAL_ENV)
})

test('the authenticated worker entry leaves foreign-environment subscriptions pending and media isolation intact', async (t) => {
  await checkAuthenticatedPgWorker(t, environment)
})

test('D explicit enqueue can still roll back with the caller transaction', async () => {
  const f = await fixture()
  await f.consent()
  f.advance()
  const postId = f.post.id
  const comment = { _id: 'atomic-comment', postId, authorUserId: f.users.writer.publicUserId, visibility: 'active', audience: 'public', content: '合成原子正文' }
  const notice = { _id: 'atomic-notice', postId, commentId: comment._id, type: 'post_comment', recipientUserId: f.users.owner.publicUserId, actor: { publicUserId: f.users.writer.publicUserId }, createdAt: 1_800_000_000_001, deleted: false }
  await assert.rejects(f.db.transaction(async (tx) => {
    await tx.set('comments', comment._id, comment)
    await tx.set('notifications', notice._id, notice)
    assert.equal(await f.integration.enqueueNotification(tx, notice, f.metadata), true)
    throw new Error('synthetic business rollback')
  }), /synthetic business rollback/)
  assert.equal(await f.db.get('comments', comment._id), undefined)
  assert.equal(await f.db.get('notifications', notice._id), undefined)
  assert.deepEqual(await f.integration.drain(), {})
  assert.equal(f.sent.length, 0)
  assert.equal([...f.db.collections.get('subscription_intents').values()][0].status, 'ready')
})

test('an outbox write fault leaves the posted comment, inbox notice and ready consent, then retries without a duplicate', async (t) => {
  const f = await fixture('dynamic', { automatic: true })
  await f.consent()
  const write = f.db.set
  let shouldFail = true
  let failedWrites = 0
  t.mock.method(f.db, 'set', async (name, id, value) => {
    if (shouldFail && name === 'subscription_outbox') {
      failedWrites++
      throw new Error('Synthetic outbox write failure')
    }
    return write(name, id, value)
  })
  const { created, notice } = await f.comment()
  assert.equal(failedWrites, 0)
  assert.equal((await f.comment()).created.id, created.id)
  assert.equal(await f.db.count('comments', {}), 1)
  assert.equal(await f.db.count('notifications', {}), 1)
  assert.equal((await f.db.get('posts', f.post.id)).commentCount, 1)
  const inbox = ok(await f.call('owner', 'listNotifications'))
  assert.equal(inbox.items[0].id, notice._id)
  assert.equal(inbox.items[0].commentId, created.id)
  assert.doesNotMatch(JSON.stringify(inbox), /subscriptionComment|recipientAccountKey|actorAccountKey/)

  assert.equal((await f.integration.drain()).error, 1)
  assert.equal(failedWrites, 1)
  assert.equal((await f.db.get('notifications', notice._id)).subscriptionComment.pending, true)
  assert.equal(await f.db.count('subscription_outbox', {}), 0)
  assert.equal(await f.db.count('subscription_intents', { status: 'ready' }), 1)
  assert.equal(f.sent.length, 0)

  shouldFail = false
  for (let attempt = 0; attempt < 3 && !f.sent.length; attempt++) {
    f.advance()
    await f.integration.drain()
  }
  assert.equal(f.sent.length, 1)
  assert.notEqual((await f.db.get('notifications', notice._id)).subscriptionComment?.pending, true)
  assert.equal((await f.comment()).created.id, created.id)
  assert.deepEqual(await f.integration.drain(), {})
  assert.equal(await f.db.count('subscription_outbox', {}), 1)
  assert.equal(await f.db.count('comments', {}), 1)
  assert.equal(await f.db.count('notifications', {}), 1)
  assert.equal(f.sent.length, 1)
})

test('a full backlog page advances past a failed comment and allows the next authorized event to send', async (t) => {
  const f = await fixture('dynamic', { automatic: true })
  const otherPost = ok(await f.call('owner', 'createPost', { category: 'dynamic', content: '另一个合成帖子', clientRequestId: 'another-post' }))
  await f.consent()
  await f.consent('owner', 'post_comment', otherPost.id)
  const first = await f.comment()
  const second = await f.comment('public', otherPost.id, 'another-comment')
  const [blocked, later] = [first, second].sort((a, b) => a.notice._id < b.notice._id ? -1 : 1)
  const write = f.db.set
  t.mock.method(f.db, 'set', async (name, id, value) => {
    if (name === 'subscription_outbox' && value.eventId === blocked.notice._id)
      throw new Error('Synthetic one-event outbox fault')
    return write(name, id, value)
  })
  assert.deepEqual(await f.integration.drain({ limit: 1 }), { error: 1 })
  assert.equal(await f.db.count('requests', { kind: 'subscription-comment-backlog', after: blocked.notice._id }), 1)
  assert.deepEqual(await f.integration.drain({ limit: 1 }), { accepted: 1 })
  assert.equal(await f.db.count('comments', {}), 2)
  assert.equal(await f.db.count('notifications', {}), 2)
  assert.equal(await f.db.count('subscription_outbox', { eventId: later.notice._id }), 1)
  assert.equal((await f.db.get('notifications', blocked.notice._id)).subscriptionComment.pending, true)
  assert.equal(f.sent.length, 1)
})

test('concurrent worker drains send a single message for the same pending comment', async () => {
  const f = await fixture('dynamic', { automatic: true })
  await f.consent()
  await f.comment()
  const results = await Promise.all([f.integration.drain(), f.integration.drain()])
  assert.equal(results.reduce((total, count) => total + (count.accepted || 0), 0), 1)
  assert.equal(f.sent.length, 1)
  assert.equal(await f.db.count('subscription_outbox', {}), 1)
})

test('a lost promotion acknowledgement does not requeue or send the comment again', async (t) => {
  const f = await fixture('dynamic', { automatic: true })
  await f.consent()
  const { notice } = await f.comment()
  const runTransaction = f.db.transaction
  let lost = false
  t.mock.method(f.db, 'transaction', async (callback) => {
    let promoted = false
    const result = await runTransaction(tx => callback({
      ...tx,
      set(name, id, value) {
        if (name === 'subscription_outbox' && value.eventId === notice._id && value.status === 'queued')
          promoted = true
        return tx.set(name, id, value)
      },
    }))
    if (promoted && !lost) {
      lost = true
      throw new Error('Synthetic acknowledgement lost after commit')
    }
    return result
  })
  assert.deepEqual(await f.integration.drain(), { accepted: 1, error: 1 })
  assert.equal(lost, true)
  assert.notEqual((await f.db.get('notifications', notice._id)).subscriptionComment?.pending, true)
  assert.deepEqual(await f.integration.drain(), {})
  assert.equal(await f.db.count('subscription_outbox', { eventId: notice._id }), 1)
  assert.equal(f.sent.length, 1)
})

test('a pending comment scan failure does not stop an already queued reminder', async (t) => {
  const f = await fixture()
  await f.consent()
  const { notice } = await f.comment()
  assert.equal(await f.db.transaction(tx => f.integration.enqueueNotification(tx, notice, f.metadata)), true)
  const scan = f.db.scan
  t.mock.method(f.db, 'scan', async (name, options) => {
    if (name === 'notifications' && options?.filter?.['subscriptionComment.pending'] === true)
      throw new Error('Synthetic comment backlog scan unavailable')
    return scan(name, options)
  })
  assert.deepEqual(await f.integration.drain(), { accepted: 1, error: 1 })
  assert.equal(f.sent.length, 1)
})

test('task-only subscription configuration does not mark or scan pending comments', async (t) => {
  const f = await fixture('dynamic', { automatic: true, templates: taskRoleTemplates })
  const { notice } = await f.comment()
  assert.equal(notice.subscriptionComment, undefined)
  const priorMarker = { pending: true, recipientAccountKey: f.metadata.recipientAccountKey, actorAccountKey: f.metadata.actorAccountKey }
  await f.db.set('notifications', notice._id, { ...notice, subscriptionComment: priorMarker })
  const scan = t.mock.method(f.db, 'scan')
  assert.deepEqual(await f.integration.drain(), {})
  assert.equal(scan.mock.callCount(), 0)
  assert.deepEqual((await f.db.get('notifications', notice._id)).subscriptionComment, priorMarker)
  assert.equal(f.sent.length, 0)
})

test('an authorization granted after the comment does not send the pending event', async () => {
  const f = await fixture('dynamic', { automatic: true })
  const { notice } = await f.comment()
  f.advance()
  await f.consent()
  assert.deepEqual(await f.integration.drain(), {})
  assert.equal(await f.db.count('subscription_intents', { status: 'ready' }), 1)
  assert.equal(await f.db.count('subscription_outbox', {}), 0)
  assert.notEqual((await f.db.get('notifications', notice._id)).subscriptionComment?.pending, true)
  assert.equal(f.sent.length, 0)
})

for (const change of ['revoke consent', 'delete notice', 'hide post']) {
  test(`a pending comment does not send after ${change}`, async () => {
    const f = await fixture('dynamic', { automatic: true })
    await f.consent()
    const { notice } = await f.comment()
    if (change === 'revoke consent') {
      const scope = { eventKind: 'post_comment', postId: f.post.id }
      assert.deepEqual(ok(await f.call('owner', 'revokeSubscription', scope)), { status: 'revoked' })
    }
    else if (change === 'delete notice') {
      ok(await f.call('owner', 'deleteNotifications', { ids: [notice._id] }))
      assert.equal(await f.db.get('notifications', notice._id), undefined)
    }
    else {
      const post = await f.db.get('posts', f.post.id)
      await f.db.set('posts', post._id, { ...post, visibility: 'hidden' })
    }
    assert.deepEqual(await f.integration.drain(), {})
    assert.equal(await f.db.count('comments', {}), 1)
    assert.equal(await f.db.count('subscription_outbox', {}), 0)
    assert.notEqual((await f.db.get('notifications', notice._id))?.subscriptionComment?.pending, true)
    assert.equal(f.sent.length, 0)
  })
}

test('private comments write the inbox notice without a pending push even with active consent', async () => {
  const f = await fixture('dynamic', { automatic: true })
  await f.consent()
  const { notice } = await f.comment('private')
  assert.equal(notice.privateComment, true)
  assert.equal(notice.subscriptionComment, undefined)
  assert.equal(await f.db.count('private_comments', {}), 1)
  assert.deepEqual(await f.integration.drain(), {})
  assert.equal(await f.db.count('subscription_outbox', {}), 0)
  assert.equal(f.sent.length, 0)
})

test('a previously published post without an author account field still sends to the authorized owner', async () => {
  const f = await fixture('dynamic', { automatic: true })
  const { authorAccountKey: _removed, ...legacyPost } = await f.db.get('posts', f.post.id)
  await f.db.set('posts', f.post.id, legacyPost)
  await f.consent()
  await f.comment()
  assert.deepEqual(await f.integration.drain(), { accepted: 1 })
  assert.equal(f.sent.length, 1)
  assert.equal(f.sent[0].touser, f.users.owner.openid)
})

for (const enabled of [false, true]) {
  test(`${enabled ? 'disabling dispatch' : 'disabling subscriptions'} keeps comment and inbox available`, async () => {
    const f = await fixture('dynamic', { automatic: true, enabled, dispatchEnabled: false })
    if (enabled)
      await f.consent()
    const { created, notice } = await f.comment()
    assert.equal(notice.subscriptionComment?.pending, enabled ? true : undefined)
    assert.deepEqual(await f.integration.drain(), {})
    assert.equal(await f.db.count('subscription_outbox', {}), 0)
    assert.equal((await f.db.get('notifications', notice._id)).commentId, created.id)
    assert.equal(ok(await f.call('owner', 'listNotifications')).items.length, 1)
    assert.equal((await f.db.get('notifications', notice._id)).subscriptionComment?.pending, enabled ? true : undefined)
    assert.equal(f.sent.length, 0)
  })
}

test('D real integration: private notices and fabricated internal account pointers never enqueue', async () => {
  const f = await fixture()
  await f.consent()
  const { notice } = await f.comment('private')
  assert.equal(await f.db.transaction(tx => f.integration.enqueueNotification(tx, notice, f.metadata)), false)
  const publicCase = await fixture()
  await publicCase.consent()
  const { notice: publicNotice } = await publicCase.comment()
  for (const key of ['recipientAccountKey', 'actorAccountKey', 'postAuthorAccountKey'])
    assert.equal(await publicCase.db.transaction(tx => publicCase.integration.enqueueNotification(tx, publicNotice, { ...publicCase.metadata, [key]: publicCase.users.other._id })), false)
  assert.deepEqual(await publicCase.integration.drain(), {})
  assert.equal(f.sent.length, 0)
})

for (const change of ['hide', 'trash', 'recipient deletion', 'actor deletion', 'post author deletion', 'comment hide', 'notice delete']) {
  test(`D real integration: ${change} before claim cancels the queued event`, async () => {
    const f = await fixture()
    await f.consent()
    const { notice, created } = await f.comment()
    assert.equal(await f.db.transaction(tx => f.integration.enqueueNotification(tx, notice, f.metadata)), true)
    if (change === 'hide' || change === 'trash') {
      const post = await f.db.get('posts', f.post.id)
      await f.db.set('posts', post._id, { ...post, visibility: change === 'hide' ? 'hidden' : 'trashed', ...(change === 'trash' && { trash: { until: 1_800_001_000_000 } }) })
    }
    else if (change.endsWith('deletion')) {
      const user = change === 'actor deletion' ? f.users.writer : f.users.owner
      await f.db.set('users', user._id, { ...user, deletion: { stage: 0 } })
    }
    else if (change === 'comment hide') {
      const row = await f.db.get('comments', created.id)
      await f.db.set('comments', row._id, { ...row, visibility: 'hidden' })
    }
    else {
      await f.db.remove('notifications', notice._id)
    }
    assert.deepEqual(await f.integration.drain(), { cancelled: 1 })
    assert.equal(f.sent.length, 0)
  })
}

test('D real integration: task subscription requires actual participation, approved action and a current event version', async () => {
  const f = await fixture('task')
  const application = ok(await f.call('writer', 'mutateTask', { postId: f.post.id, action: 'apply', expectedRevision: 0, clientRequestId: 'apply' }))
  const selected = application.applications.find(row => row.applicant.publicUserId === f.users.writer.publicUserId)
  await f.consent('writer', 'task_update')
  assert.deepEqual(await f.integration.actions.prepareSubscription({ eventKind: 'task_update', postId: f.post.id }, f.users.other), { status: 'unavailable' })
  f.advance()
  ok(await f.call('owner', 'mutateTask', { postId: f.post.id, action: 'select', applicationId: selected.id, expectedRevision: 1, expectedPostRevision: 0, clientRequestId: 'select' }))
  const state = await f.db.get('task_states', f.post.id)
  const notice = [...f.db.collections.get('notifications').values()].find(row => row.recipientUserId === f.users.writer.publicUserId)
  const metadata = { recipientAccountKey: f.users.writer._id, actorAccountKey: f.users.owner._id, postAuthorAccountKey: f.users.owner._id, taskAction: 'select', taskStatus: state.status, taskRevision: state.revision, taskRound: state.round, taskGeneration: state.generation }
  assert.equal(await f.db.transaction(tx => f.integration.enqueueNotification(tx, notice, { ...metadata, taskAction: 'share_contact' })), false)
  assert.equal(await f.db.transaction(tx => f.integration.enqueueNotification(tx, notice, metadata)), true)
  await f.db.set('task_states', state._id, { ...state, revision: state.revision + 1 })
  assert.deepEqual(await f.integration.drain(), { cancelled: 1 })
  assert.equal(f.sent.length, 0)
})

test('D role-scoped task templates use actual owner and participant consent and business transactions', async () => {
  const f = await fixture('task', { templates: taskRoleTemplates, automatic: true })
  const scope = { eventKind: 'task_update', postId: f.post.id }
  const owner = ok(await f.call('owner', 'prepareSubscription', scope)).challenge
  assert.equal(owner.templateId, taskRoleTemplates[0].templateId)
  assert.deepEqual(Object.keys(owner).sort(), ['eventKind', 'expiresAt', 'nonce', 'postId', 'templateId'])
  assert.deepEqual(ok(await f.call('other', 'prepareSubscription', scope)), { status: 'unavailable' })
  assert.deepEqual(ok(await f.call('owner', 'prepareSubscription', { ...scope, taskRole: 'participant' })), { status: 'unavailable' })
  assert.equal(ok(await f.call('owner', 'recordSubscription', { ...scope, nonce: owner.nonce, outcome: 'accept' })).status, 'recorded')

  f.advance()
  const application = ok(await f.call('writer', 'mutateTask', { postId: f.post.id, action: 'apply', expectedRevision: 0, clientRequestId: 'role-apply', note: '合成私密申请说明' }))
  const selected = application.applications.find(row => row.applicant.publicUserId === f.users.writer.publicUserId)
  const participant = ok(await f.call('writer', 'prepareSubscription', scope)).challenge
  assert.equal(participant.templateId, taskRoleTemplates[1].templateId)
  assert.deepEqual(ok(await f.call('writer', 'recordSubscription', { ...scope, nonce: owner.nonce, outcome: 'accept' })), { status: 'unavailable' })
  assert.deepEqual(ok(await f.call('owner', 'recordSubscription', { ...scope, nonce: participant.nonce, outcome: 'accept' })), { status: 'unavailable' })
  assert.equal(ok(await f.call('writer', 'recordSubscription', { ...scope, nonce: participant.nonce, outcome: 'accept' })).status, 'recorded')
  assert.deepEqual(await f.integration.drain(), { accepted: 1 })

  f.advance()
  ok(await f.call('owner', 'mutateTask', { postId: f.post.id, action: 'select', applicationId: selected.id, expectedRevision: 1, expectedPostRevision: 0, clientRequestId: 'role-select' }))
  assert.deepEqual(await f.integration.drain(), { accepted: 1 })
  assert.deepEqual(await f.integration.drain(), {})
  assert.deepEqual(f.sent.map(message => [message.touser, message.templateId, message.data]), [
    [f.users.owner.openid, taskRoleTemplates[0].templateId, { character_string1: { value: f.post.id.slice(5) }, phrase3: { value: '等待协助' } }],
    [f.users.writer.openid, taskRoleTemplates[1].templateId, { character_string1: { value: f.post.id.slice(5) }, phrase3: { value: '等待确认' } }],
  ])
  assert.doesNotMatch(JSON.stringify(f.sent), /合成业务帖子|合成私密申请说明|AccountKey|taskRole/)
})

test('D coalesces successive task revisions into one unused authorized reminder', async () => {
  const f = await fixture('task', { templates: taskRoleTemplates, automatic: true })
  await f.consent('owner', 'task_update')
  f.advance()
  const firstRequest = { postId: f.post.id, action: 'apply', expectedRevision: 0, clientRequestId: 'coalesce-first' }
  ok(await f.call('writer', 'mutateTask', firstRequest))
  const [first] = await f.db.scan('subscription_outbox')
  const intentBefore = await f.db.get('subscription_intents', first.intentSlot)

  // The second update has the same timestamp and a later authoritative revision.
  ok(await f.call('other', 'mutateTask', { ...firstRequest, expectedRevision: 1, clientRequestId: 'coalesce-second' }))
  const rows = await f.db.scan('subscription_outbox')
  assert.equal(rows.length, 2)
  const old = rows.find(row => row._id === first._id)
  const latest = rows.find(row => row._id !== first._id)
  assert.equal(old.status, 'cancelled')
  assert.equal(old.reason, 'superseded')
  assert.equal(latest.status, 'queued')
  assert.equal(latest.occurredAt, old.occurredAt)
  assert.equal(latest.taskRevision, old.taskRevision + 1)
  assert.equal(latest.expiresAt, old.expiresAt)
  const intent = await f.db.get('subscription_intents', first.intentSlot)
  assert.equal(intent.intentId, intentBefore.intentId)
  assert.equal(intent.acceptedAt, intentBefore.acceptedAt)
  assert.equal(intent.outboxId, latest._id)
  assert.equal((await f.db.scan('notifications')).length, 2)

  ok(await f.call('writer', 'mutateTask', firstRequest))
  assert.deepEqual(await f.integration.drain(), { accepted: 1 })
  assert.equal((await f.db.get('subscription_outbox', old._id)).status, 'cancelled')
  assert.equal((await f.db.get('subscription_outbox', latest._id)).status, 'accepted')
  assert.equal((await f.db.scan('subscription_outbox')).length, 2)
  assert.equal(f.sent.length, 1)
})

test('D never coalesces over a task reminder already attempted and scheduled to retry', async () => {
  const f = await fixture('task', {
    templates: taskRoleTemplates,
    automatic: true,
    sendReply: () => ({ kind: 'not-sent', reason: 'transient', code: -1 }),
  })
  await f.consent('owner', 'task_update')
  f.advance()
  ok(await f.call('writer', 'mutateTask', { postId: f.post.id, action: 'apply', expectedRevision: 0, clientRequestId: 'retry-first' }))
  assert.deepEqual(await f.integration.drain(), { deferred: 1 })
  const [attempted] = await f.db.scan('subscription_outbox')
  assert.equal(attempted.status, 'queued')
  assert.equal(attempted.attempts, 1)
  assert.ok(Number.isSafeInteger(attempted.firstClaimedAt))
  f.advance()
  ok(await f.call('other', 'mutateTask', { postId: f.post.id, action: 'apply', expectedRevision: 1, clientRequestId: 'retry-second' }))
  assert.deepEqual(await f.db.scan('subscription_outbox'), [attempted])
  assert.equal((await f.db.get('subscription_intents', attempted.intentSlot)).outboxId, attempted._id)
  assert.equal((await f.db.scan('notifications')).length, 2)
  assert.equal(f.sent.length, 1)
})

test('D role-scoped delivery rederives the current role even if both persisted bindings agree on the wrong role', async () => {
  const f = await fixture('task', { templates: taskRoleTemplates, automatic: true })
  const application = ok(await f.call('writer', 'mutateTask', { postId: f.post.id, action: 'apply', expectedRevision: 0, clientRequestId: 'wrong-role-apply' }))
  const selected = application.applications.find(row => row.applicant.publicUserId === f.users.writer.publicUserId)
  await f.consent('writer', 'task_update')
  f.advance()
  ok(await f.call('owner', 'mutateTask', { postId: f.post.id, action: 'select', applicationId: selected.id, expectedRevision: 1, expectedPostRevision: 0, clientRequestId: 'wrong-role-select' }))
  const [row] = await f.db.scan('subscription_outbox')
  assert.equal(row.taskRole, 'participant')
  const registry = createRegistry({ enabled: true, env: environment, appid: appId, templates: taskRoleTemplates })
  const templateBinding = registry.templateFor('task_update', 'owner').binding
  const intent = await f.db.get('subscription_intents', row.intentSlot)
  await f.db.set('subscription_outbox', row._id, { ...row, taskRole: 'owner', templateBinding })
  await f.db.set('subscription_intents', intent._id, { ...intent, templateBinding })
  assert.deepEqual(await f.integration.drain(), { cancelled: 1 })
  assert.equal((await f.db.get('subscription_outbox', row._id)).reason, 'ineligible')
  assert.deepEqual(f.sent, [])
})

test('D participant cancellation preserves the previous task generation only for its matching application', async () => {
  for (const stale of [false, true]) {
    const f = await fixture('task', { templates: taskRoleTemplates, automatic: true })
    const application = ok(await f.call('writer', 'mutateTask', { postId: f.post.id, action: 'apply', expectedRevision: 0, clientRequestId: 'cancel-role-apply' }))
    const selected = application.applications.find(row => row.applicant.publicUserId === f.users.writer.publicUserId)
    ok(await f.call('owner', 'mutateTask', { postId: f.post.id, action: 'select', applicationId: selected.id, expectedRevision: 1, expectedPostRevision: 0, clientRequestId: 'cancel-role-select' }))
    await f.consent('writer', 'task_update')
    f.advance()
    ok(await f.call('owner', 'mutateTask', { postId: f.post.id, action: 'cancel', expectedRevision: 2, clientRequestId: 'cancel-role-cancel' }))
    if (stale) {
      const prior = await f.db.get('task_applications', selected.id)
      await f.db.set('task_applications', selected.id, { ...prior, generation: prior.generation + 1 })
    }
    assert.deepEqual(await f.integration.drain(), stale ? { cancelled: 1 } : { accepted: 1 })
    assert.equal(f.sent.length, stale ? 0 : 1)
    if (!stale) {
      assert.equal(f.sent[0].templateId, taskRoleTemplates[1].templateId)
      assert.deepEqual(f.sent[0].data.phrase3, { value: '已取消' })
    }
  }
})

test('D real integration: erasure removes only own consent, outbox and user quota records', async () => {
  const f = await fixture()
  await f.consent()
  const { notice } = await f.comment()
  await f.db.transaction(tx => f.integration.enqueueNotification(tx, notice, f.metadata))
  await f.integration.drain()
  const other = { _id: 'other-intent', recipientUserId: f.users.other.publicUserId }
  await f.db.set('subscription_intents', other._id, other)
  for (const name of f.integration.privacyStages) {
    for (const row of [...(f.db.collections.get(name)?.values() || [])])
      await f.db.transaction(tx => f.integration.eraseRow(tx, name, row, f.users.owner))
  }
  assert.ok(await f.db.get('subscription_intents', other._id))
  assert.equal([...f.db.collections.get('subscription_intents').values()].some(row => row.recipientUserId === f.users.owner.publicUserId), false)
  assert.equal([...f.db.collections.get('subscription_outbox').values()].some(row => row.recipientUserId === f.users.owner.publicUserId), false)
  assert.equal([...f.db.collections.get('subscription_quotas').values()].some(row => row.ownerUserId === f.users.owner.publicUserId), false)
})

test('D status: an accepted reminder can be discovered and revoked after source hiding without exposing internal fields', async () => {
  const f = await fixture()
  const scope = { postId: f.post.id, eventKind: 'post_comment' }
  await f.consent()
  const post = await f.db.get('posts', f.post.id)
  await f.db.set('posts', post._id, { ...post, visibility: 'hidden' })
  assert.deepEqual(await f.integration.actions.prepareSubscription(scope, f.users.owner), { status: 'unavailable' })
  assert.deepEqual(await f.integration.actions.getSubscriptionStatus(scope, f.users.owner), { status: 'available', canRevoke: true })
  assert.deepEqual(await f.integration.actions.getSubscriptionStatus(scope, f.users.other), { status: 'available', canRevoke: false })
  assert.deepEqual(await f.integration.actions.revokeSubscription(scope, f.users.owner), { status: 'revoked' })
  assert.deepEqual(await f.integration.actions.getSubscriptionStatus(scope, f.users.owner), { status: 'available', canRevoke: false })
  await f.db.set('users', f.users.owner._id, { ...f.users.owner, deletion: { stage: 0 } })
  await assert.rejects(f.integration.actions.getSubscriptionStatus(scope, f.users.owner), { code: 'ACCOUNT_DELETING' })
})

test('D trigger: client fields and missing verifier cannot run an internal drain', async () => {
  let calls = 0
  const integration = { drain: async () => {
    calls++
    return { accepted: 1 }
  } }
  await assert.rejects(createSubscriptionWorkerHandler({ integration })({ Type: 'Timer' }, {}), { code: 'FORBIDDEN' })
  await assert.rejects(createSubscriptionWorkerHandler({ integration, verifyTrigger: () => true, getWXContext: () => ({ OPENID: 'synthetic-client' }) })({}, {}), { code: 'FORBIDDEN' })
  const context = {}
  const handler = createSubscriptionWorkerHandler({ integration, verifyTrigger: (_event, value) => value === context })
  await assert.rejects(handler({ Type: 'Timer' }, {}), { code: 'FORBIDDEN' })
  assert.deepEqual(await handler({}, context), { accepted: 1 })
  assert.equal(calls, 1)
})

test('D HTTPS sender: only raw explicit zero is accepted, requests never auto-repeat and token values stay internal', async () => {
  const paths = []
  let reply = '{"errcode":0,"errmsg":"ok"}'
  const sender = createWechatSubscriptionSender({ appId: 'wx0000000000000000', appSecret: 'synthetic-secret', fetchResponse: async (url, input) => {
    const path = new URL(url).pathname
    paths.push(path)
    assert.equal(input.redirect, 'error')
    if (path === '/cgi-bin/stable_token')
      return Response.json({ access_token: 'synthetic-token', expires_in: 7200 })
    const payload = JSON.parse(input.body)
    assert.equal(payload.template_id, 'synthetic-template')
    assert.equal(payload.miniprogram_state, 'developer')
    return new Response(reply, { status: 200 })
  }, miniprogramState: 'developer' })
  const message = { touser: 'synthetic-recipient', templateId: 'synthetic-template', page: 'pages/community/post-detail?id=p', data: { thing1: { value: '有新的评论' } } }
  assert.deepEqual(await sender.send(message), { kind: 'accepted', code: 0 })
  for (const body of ['{}', '{"errcode":"0"}', '{"errcode":40037,"errcode":0}', 'not JSON']) {
    reply = body
    assert.deepEqual(await sender.send(message), { kind: 'unknown' })
  }
  reply = '{"errcode":43101}'
  assert.deepEqual(await sender.send(message), { kind: 'not-sent', reason: 'no-quota', code: 43101 })
  assert.equal(paths.filter(path => path === '/cgi-bin/stable_token').length, 1)
  assert.equal(paths.filter(path => path === '/cgi-bin/message/subscribe/send').length, 6)
})

test('D HTTPS sender: post timeout or lost acknowledgement remains unknown with one attempt', async () => {
  let sends = 0
  const sender = createWechatSubscriptionSender({ client: { configured: true, post: async () => {
    sends++
    throw new Error('synthetic sensitive token URL')
  } } })
  assert.deepEqual(await sender.send({}), { kind: 'unknown' })
  assert.equal(sends, 1)
  const client = createWechatRawClient({ appId: 'wx0000000000000000', appSecret: 'synthetic-secret', fetchResponse: () => assert.fail('aborted sender must not acquire credentials') })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(client.post('/cgi-bin/message/subscribe/send', {}, controller.signal), /WECHAT_TRANSPORT_UNAVAILABLE/)
})

test('shared HTTPS reader rejects duplicate and escaped keys per object while accepting separate nested keys and quoted text', async () => {
  for (const body of [
    '{"errcode":48001,"errcode":0}',
    '{"err\\u0063ode":48001,"errcode":0}',
    '{"errcode":0,"result":{"suggest":"risky","suggest":"pass"}}',
    '{"errcode":0,"detail":[{"label":20003,"la\\u0062el":100}]}',
  ]) {
    await assert.rejects(readWechatJson(new Response(body)), /WECHAT_INVALID_RESPONSE/)
  }
  const normal = { errcode: 0, result: { label: 100 }, detail: [{ errcode: 0, label: 100 }, { errcode: 0, label: 100 }], note: 'text containing "errcode": 1' }
  assert.deepEqual(await readWechatJson(Response.json(normal)), normal)
})

test('shared HTTPS reader counts UTF-8 bytes, rejects invalid encoding and cancels oversized streams without draining them', async () => {
  const exact = `${JSON.stringify({ value: '校'.repeat(21_840) })}    `
  assert.equal(Buffer.byteLength(exact), 65_536)
  assert.equal((await readWechatJson(new Response(exact))).value.length, 21_840)
  assert.ok(exact.length < 65_536)
  await assert.rejects(readWechatJson(new Response(`${exact} `)), /WECHAT_INVALID_RESPONSE/)
  await assert.rejects(readWechatJson(new Response(Uint8Array.from([123, 34, 97, 34, 58, 34, 195, 34, 125]))), /WECHAT_INVALID_RESPONSE/)
  let pulls = 0
  let cancelled = false
  const stream = new ReadableStream({
    pull(controller) {
      pulls++
      controller.enqueue(new Uint8Array(16_384))
    },
    cancel() { cancelled = true },
  })
  await assert.rejects(readWechatJson(new Response(stream, { headers: { 'content-length': '1' } })), /WECHAT_INVALID_RESPONSE/)
  assert.equal(cancelled, true)
  assert.ok(pulls <= 6, 'stop at the byte limit instead of draining an unbounded stream')
})

test('shared HTTPS reader handles multibyte chunk boundaries and cancels an aborted pending read', async () => {
  const body = Buffer.from('{"errcode":0,"note":"校园"}')
  let offset = 0
  const stream = new ReadableStream({
    pull(controller) {
      if (offset === body.length)
        controller.close()
      else
        controller.enqueue(body.subarray(offset, ++offset))
    },
  })
  assert.deepEqual(await readWechatJson(new Response(stream)), { errcode: 0, note: '校园' })
  let cancelled = false
  const pending = new ReadableStream({
    cancel() { cancelled = true },
  })
  const controller = new AbortController()
  const reading = readWechatJson(new Response(pending), controller.signal)
  controller.abort()
  await assert.rejects(reading, /WECHAT_INVALID_RESPONSE/)
  assert.equal(cancelled, true)
})

test('D HTTPS sender rejects ambiguous nested responses and credentials without retrying or leaking provider details', async () => {
  let acquisitions = 0
  let sends = 0
  const sender = createWechatSubscriptionSender({ appId: 'wx0000000000000000', appSecret: 'synthetic-secret', fetchResponse: async (url) => {
    if (new URL(url).pathname === '/cgi-bin/stable_token') {
      acquisitions++
      return Response.json({ access_token: 'synthetic-token', expires_in: 7200 })
    }
    sends++
    return new Response('{"errcode":0,"detail":{"state":"denied","sta\\u0074e":"accepted"}}')
  } })
  assert.deepEqual(await sender.send({}), { kind: 'unknown' })
  assert.equal(acquisitions, 1)
  assert.equal(sends, 1)
  let calls = 0
  const badToken = createWechatRawClient({ appId: 'wx0000000000000000', appSecret: 'synthetic-secret', fetchResponse: async () => {
    calls++
    return new Response('{"access_to\\u006ben":"sensitive-first","access_token":"sensitive-last","expires_in":7200}')
  } })
  await assert.rejects(badToken.post('/cgi-bin/message/subscribe/send', {}), { message: 'WECHAT_TRANSPORT_UNAVAILABLE' })
  assert.equal(calls, 1)
})

test('fixed subscription metadata GET cannot access arbitrary paths, emits no request body and shares the sender token cache', async () => {
  const calls = []
  const client = createWechatRawClient({ appId: 'wx0000000000000000', appSecret: 'synthetic-secret', fetchResponse: async (url, input) => {
    const endpoint = new URL(url)
    calls.push({ path: endpoint.pathname, input })
    assert.equal(endpoint.origin, 'https://api.weixin.qq.com')
    assert.equal(input.redirect, 'error')
    if (endpoint.pathname === '/cgi-bin/stable_token')
      return Response.json({ access_token: 'synthetic-token', expires_in: 7200 })
    assert.equal(endpoint.searchParams.get('access_token'), 'synthetic-token')
    return Response.json({ errcode: 0, errmsg: 'ok', data: [] })
  } })
  for (const kind of ['https://example.invalid', '/wxaapi/newtmpl/gettemplate', 'send', '__proto__', 'toString', {}, null])
    await assert.rejects(client.getSubscriptionMetadata(kind), /WECHAT_UNAVAILABLE/)
  const cancelled = new AbortController()
  cancelled.abort()
  await assert.rejects(client.getSubscriptionMetadata('selectedTemplates', cancelled.signal), /WECHAT_TRANSPORT_UNAVAILABLE/)
  assert.equal(calls.length, 0)
  assert.equal((await client.getSubscriptionMetadata('subscriptionCategories')).ok, true)
  assert.equal((await client.getSubscriptionMetadata('selectedTemplates')).ok, true)
  const sender = createWechatSubscriptionSender({ client })
  assert.deepEqual(await sender.send({}), { kind: 'accepted', code: 0 })
  assert.deepEqual(calls.map(row => row.path), ['/cgi-bin/stable_token', '/wxaapi/newtmpl/getcategory', '/wxaapi/newtmpl/gettemplate', '/cgi-bin/message/subscribe/send'])
  for (const call of calls.slice(1, 3)) {
    assert.equal(call.input.method, 'GET')
    assert.equal(call.input.body, undefined)
  }
})

test('metadata GET rejection does not replay itself and token invalidation keeps existing sender semantics', async () => {
  const acquisitions = []
  let reads = 0
  let sends = 0
  const client = createWechatRawClient({ appId: 'wx0000000000000000', appSecret: 'synthetic-secret', fetchResponse: async (url, input) => {
    const endpoint = new URL(url)
    if (endpoint.pathname === '/cgi-bin/stable_token') {
      acquisitions.push(JSON.parse(input.body).force_refresh)
      return Response.json({ access_token: acquisitions.length === 1 ? 'synthetic-old' : 'synthetic-new', expires_in: 7200 })
    }
    if (input.method === 'GET') {
      reads++
      return Response.json({ errcode: 42001, errmsg: 'sensitive provider text' })
    }
    sends++
    assert.equal(endpoint.searchParams.get('access_token'), 'synthetic-new')
    return new Response('{invalid response')
  } })
  assert.equal((await client.getSubscriptionMetadata('selectedTemplates')).body.errcode, 42001)
  assert.equal(reads, 1)
  assert.deepEqual(acquisitions, [undefined])
  assert.deepEqual(await createWechatSubscriptionSender({ client }).send({}), { kind: 'unknown' })
  assert.deepEqual(acquisitions, [undefined, true])
  assert.equal(sends, 1)
})
