/* eslint-disable test/no-import-node-test -- Local Node tests exercise the actual runtime with synthetic SDK calls. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { prepareQaPreview } from '../scripts/prepare-qa-preview.mjs'
import './helpers/app-loader.mjs'

const { createCloudTransport, resolveCommunityRouting } = await import('../src/repositories/community/runtime.ts')
const { createCloudCommunityRepository } = await import('../src/repositories/community/cloud.ts')
const root = fileURLToPath(new URL('../', import.meta.url))
const environment = 'synthetic-real-env'
const qaName = 'communityQaAb20261109A1B2'
const settings = { VITE_CLOUDBASE_ENV_ID: environment, VITE_COMMUNITY_QA_MODE: '1', VITE_COMMUNITY_QA_FUNCTION_NAME: qaName, VITE_COMMUNITY_QA_CACHE_SCOPE: 'synthetic-scope-A1B2C3' }

function sdk() {
  const initialized = []
  const calls = []
  const cloud = {
    init: options => initialized.push(options),
    async callFunction(input) {
      calls.push(input)
      return { result: { ok: true } }
    },
  }
  return { cloud, initialized, calls }
}

test('default runtime keeps communityApi and its original repository/cache environment', async () => {
  const routing = resolveCommunityRouting({ VITE_CLOUDBASE_ENV_ID: environment })
  assert.equal(routing.functionName, 'communityApi')
  assert.equal(routing.cloudEnvironment, environment)
  assert.equal(routing.cacheEnvironment, environment)
  assert.equal(routing.qaMode, false)
  const f = sdk()
  const transport = createCloudTransport(environment, 'mp-weixin', () => f.cloud)
  await transport('bootstrapCurrentUser', {})
  assert.equal(f.initialized[0].env, environment)
  assert.equal(f.calls[0].name, 'communityApi')
})

test('explicit QA uses the real cloud environment but a separate function and cache identity', async () => {
  const routing = resolveCommunityRouting(settings)
  assert.equal(routing.configured, true)
  assert.equal(routing.qaMode, true)
  assert.notEqual(routing.cacheEnvironment, environment)
  assert.notEqual(routing.cacheEnvironment, resolveCommunityRouting({ ...settings, VITE_COMMUNITY_QA_CACHE_SCOPE: 'synthetic-scope-D4E5F6' }).cacheEnvironment)
  const f = sdk()
  const transport = createCloudTransport(routing.cloudEnvironment, 'mp-weixin', () => f.cloud, routing)
  await transport('listFeedV2', { limit: 2 })
  await transport('getPost', { postId: 'synthetic-post' })
  assert.deepEqual(f.initialized, [{ env: environment, traceUser: true }])
  assert.equal(f.calls[0].name, qaName)
  assert.deepEqual(f.calls[1].data, { action: 'getPost', input: { postId: 'synthetic-post' } })
  assert.equal(JSON.stringify(f.calls).includes(routing.cacheEnvironment), false)
})

test('a stalled foreground read releases the page while later reads and writes keep their own result', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const slowRead = Promise.withResolvers()
  const pendingWrite = Promise.withResolvers()
  const calls = []
  const cloud = {
    init() {},
    callFunction({ data }) {
      calls.push(data)
      if (data.action === 'createPost')
        return pendingWrite.promise
      if (data.action === 'listPosts' && calls.length === 1)
        return slowRead.promise
      return Promise.resolve({ result: { ok: true, data: { marker: 'latest' } } })
    },
  }
  const transport = createCloudTransport(environment, 'mp-weixin', () => cloud, resolveCommunityRouting(settings))
  let readError
  const failedRead = transport('listPosts', {}).catch((error) => {
    readError = error
  })
  const write = transport('createPost', { requestId: 'synthetic-write' })
  t.mock.timers.tick(15_000)
  await nextTurn()
  assert.equal(readError?.code, 'NETWORK_ERROR')
  await failedRead
  assert.deepEqual(await transport('getPost', { postId: 'synthetic-post' }), { ok: true, data: { marker: 'latest' } })
  slowRead.resolve({ result: { ok: true, data: { marker: 'stale' } } })
  pendingWrite.resolve({ result: { ok: true, data: { marker: 'saved' } } })
  assert.deepEqual(await write, { ok: true, data: { marker: 'saved' } })
  assert.deepEqual(calls.map(call => call.action), ['listPosts', 'createPost', 'getPost'])
})

test('shop browsing and assistant reads can time out without timing out a review submission', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const reply = Promise.withResolvers()
  const cloud = { init() {}, callFunction: () => reply.promise }
  const transport = createCloudTransport(environment, 'mp-weixin', () => cloud, resolveCommunityRouting(settings))
  const shop = Promise.all(['getStore', 'listMine', 'listReports', 'listMyReports', 'listPending', 'listManagedStores']
    .map(op => assert.rejects(transport('shops', { op }), { code: 'NETWORK_ERROR' })))
  const assistant = assert.rejects(transport('askCampusAgent', {}), { code: 'NETWORK_ERROR' })
  const review = transport('shops', { op: 'submit' })

  t.mock.timers.tick(12_000)
  await shop
  t.mock.timers.tick(8_000)
  await assistant
  reply.resolve({ result: { ok: true } })
  assert.deepEqual(await review, { ok: true })
})

test('partial, malformed or stray QA configuration never falls back to production calls', async () => {
  for (const invalid of [
    { ...settings, VITE_COMMUNITY_QA_MODE: undefined },
    { ...settings, VITE_COMMUNITY_QA_MODE: '0' },
    { ...settings, VITE_COMMUNITY_QA_MODE: 'true' },
    { ...settings, VITE_COMMUNITY_QA_FUNCTION_NAME: undefined },
    { ...settings, VITE_COMMUNITY_QA_FUNCTION_NAME: 'communityApi' },
    { ...settings, VITE_COMMUNITY_QA_FUNCTION_NAME: 'arbitrary-function' },
    { ...settings, VITE_COMMUNITY_QA_CACHE_SCOPE: undefined },
    { ...settings, VITE_COMMUNITY_QA_CACHE_SCOPE: 'short' },
    { ...settings, VITE_CLOUDBASE_ENV_ID: 'not/an/environment' },
  ]) {
    const routing = resolveCommunityRouting(invalid)
    assert.equal(routing.configured, false)
    assert.notEqual(routing.cacheEnvironment, environment)
    const f = sdk()
    await assert.rejects(createCloudTransport(routing.cloudEnvironment, 'mp-weixin', () => f.cloud, routing)('listPosts', {}), { code: 'CLOUD_NOT_CONFIGURED' })
    assert.deepEqual(f.initialized, [])
    assert.deepEqual(f.calls, [])
  }
})

test('the actual CloudRepository reads QA interaction markers from a separate storage key', async (context) => {
  const previous = globalThis.uni
  context.after(() => {
    globalThis.uni = previous
  })
  const userId = 'synthetic-same-user-id'
  const post = { id: 'synthetic-post', likedBy: [], favoritedBy: [] }
  const qa = resolveCommunityRouting(settings)
  const productionKey = `nanyue:community:cloud-marks:v1:${environment}:${userId}`
  const qaKey = `nanyue:community:cloud-marks:v1:${qa.cacheEnvironment}:${userId}`
  const records = new Map([[productionKey, { likedBy: [post.id], favoritedBy: [] }], [qaKey, { likedBy: [], favoritedBy: [post.id] }]])
  const reads = []
  globalThis.uni = { getStorageSync(key) {
    reads.push(key)
    return structuredClone(records.get(key) ?? '')
  } }
  const transport = async () => ({ ok: true, data: { publicUserId: userId, displayName: '合成同学', profileSource: 'self_reported', role: 'user' } })
  const prodRepository = createCloudCommunityRepository(transport, environment)
  const qaRepository = createCloudCommunityRepository(transport, qa.cacheEnvironment)
  await prodRepository.initialize()
  await qaRepository.initialize()
  assert.deepEqual(reads, [productionKey, qaKey])
  assert.deepEqual(prodRepository.localInteractions.apply(post).likedBy, [userId])
  assert.deepEqual(qaRepository.localInteractions.apply(post).likedBy, [])
  assert.deepEqual(qaRepository.localInteractions.apply(post).favoritedBy, [userId])
  assert.deepEqual(records.get(productionKey), { likedBy: [post.id], favoritedBy: [] })
})

test('QA planning returns only a proposed configuration and never claims management probes are client APIs', () => {
  const plan = prepareQaPreview(environment, qaName)
  assert.equal(plan.readyForClient, false)
  assert.equal(plan.status, 'pending-business-api-confirmation')
  assert.equal(plan.proposedBuildEnvironment.VITE_CLOUDBASE_ENV_ID, environment)
  assert.notEqual(plan.repositoryCacheIdentity, environment)
  assert.equal(resolveCommunityRouting(plan.proposedBuildEnvironment).cacheEnvironment, plan.repositoryCacheIdentity)
  assert.notEqual(plan.repositoryCacheIdentity, prepareQaPreview(environment, qaName).repositoryCacheIdentity)
  assert.throws(() => prepareQaPreview(environment, 'communityApi'))
  assert.throws(() => prepareQaPreview(environment, qaName, 'short'))
})

test('planning CLI only emits a pending plan and errors do not reveal supplied names', () => {
  const script = path.join(root, 'scripts/prepare-qa-preview.mjs')
  const result = spawnSync(process.execPath, [script, environment, qaName], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0)
  assert.equal(JSON.parse(result.stdout).readyForClient, false)
  const invalid = 'synthetic/private-value'
  const failed = spawnSync(process.execPath, [script, invalid, qaName], { cwd: root, encoding: 'utf8' })
  assert.equal(failed.status, 1)
  assert.equal((failed.stdout + failed.stderr).includes(invalid), false)
})
